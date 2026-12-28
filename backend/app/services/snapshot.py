"""Job listing snapshots and ghost-job signals.

A snapshot keeps the raw HTML and a Markdown extraction on disk, so interview prep still
works after a posting is taken down. Ghost signals are deterministic: how long the listing
has been seen, whether the same text keeps being reposted, and whether it has closed.
"""

from __future__ import annotations

import hashlib
import html as html_lib
import ipaddress
import json
import re
import secrets
import socket
import ssl
import time
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpcore
import httpx
import trafilatura
from lxml import html as lxml_html

from app.config import Settings
from app.errors import StintError
from app.models import JobApplication, JobSnapshot, ListingState, utcnow
from app.schemas.api import GhostRead, ListingRead
from app.services.ats import normalize
from app.services.io import atomic_write_text

USER_AGENT = "Mozilla/5.0 (compatible; Stint/0.1; local job-listing snapshot)"
MAX_BYTES = 5_000_000
MAX_REDIRECTS = 5
FETCH_TIMEOUT_S = 20.0
"""For one read. A page that keeps sending a little is stopped by the total below."""
FETCH_DEADLINE_S = 30.0
MAX_DESCRIPTION = 200_000
"""The same limit as a description you paste."""
_PRIVATE = "Stint only opens public web pages, and this address is local or on a private network."

_CLOSED_PHRASES = re.compile(
    r"no longer accepting applications|no longer available|position has been filled|"
    r"job (?:posting )?(?:has )?(?:expired|closed)|this (?:job|position|role) (?:is )?closed|"
    r"the job you are looking for (?:is no longer|doesn't exist)",
    re.IGNORECASE,
)


class SnapshotError(RuntimeError):
    pass


class ListingUnreadable(StintError):
    code = "listing_unreadable"
    status_code = 502


@dataclass(frozen=True)
class Fetched:
    url: str
    final_url: str
    status: int
    html: str


@dataclass(frozen=True)
class Extracted:
    title: str | None
    markdown: str
    date_posted: datetime | None
    valid_through: datetime | None
    company: str | None = None
    job_title: str | None = None
    """Only what the job posting data says. ``title`` falls back to the title of the page."""


type _Address = ipaddress.IPv4Address | ipaddress.IPv6Address

# DNS64 on IPv6-only networks wraps every IPv4 address in this prefix.
_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")


def _wrapped_ipv4(ip: _Address) -> list[ipaddress.IPv4Address]:
    """The IPv4 addresses that an IPv6 one leads to."""
    if isinstance(ip, ipaddress.IPv4Address):
        return []
    if ip in _NAT64:
        return [ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)]
    return [v4 for v4 in (ip.ipv4_mapped, ip.sixtofour, *(ip.teredo or ())) if v4]


def _is_public(ip: _Address) -> bool:
    if wrapped := _wrapped_ipv4(ip):
        return all(_is_public(v4) for v4 in wrapped)
    return ip.is_global and not ip.is_multicast


def _public_addresses(host: str, port: int) -> list[str]:
    """Where ``host`` leads. One private address among them refuses all of it."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as exc:
        raise SnapshotError(
            f"Couldn't find {host}. Check the link and your internet connection."
        ) from exc
    addresses = list(dict.fromkeys(str(info[4][0]) for info in infos))
    if not addresses or not all(_is_public(ipaddress.ip_address(a)) for a in addresses):
        raise SnapshotError(_PRIVATE)
    return addresses


class _Deadline:
    def __init__(self, seconds: float) -> None:
        self._end = time.monotonic() + seconds

    def left(self, timeout: float | None = None) -> float:
        """Seconds for the next step: ``timeout``, or less when the total runs out first."""
        rest = self._end - time.monotonic()
        if rest <= 0:
            raise httpcore.ReadTimeout("the page took too long")
        return rest if timeout is None else min(timeout, rest)


class _DeadlineStream(httpcore.NetworkStream):
    """A connection whose every step counts towards one total, so a server can't hold on by
    sending a byte now and then."""

    def __init__(self, stream: httpcore.NetworkStream, deadline: _Deadline) -> None:
        self._stream = stream
        self._deadline = deadline

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self._stream.read(max_bytes, self._deadline.left(timeout))

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self._stream.write(buffer, self._deadline.left(timeout))

    def close(self) -> None:
        self._stream.close()

    def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore.NetworkStream:
        secure = self._stream.start_tls(ssl_context, server_hostname, self._deadline.left(timeout))
        return _DeadlineStream(secure, self._deadline)

    def get_extra_info(self, info: str) -> Any:
        return self._stream.get_extra_info(info)


class _PublicOnly(httpcore.NetworkBackend):
    """Looks a name up once and connects to exactly the address it checked. Checking first and
    letting the HTTP client look it up again would let a name change its answer in between."""

    def __init__(self, deadline: _Deadline) -> None:
        self._deadline = deadline
        self._backend: httpcore.NetworkBackend = httpcore.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.NetworkStream:
        addresses = _public_addresses(host, port)
        for i, address in enumerate(addresses, 1):
            try:
                stream = self._backend.connect_tcp(
                    address, port, self._deadline.left(timeout), local_address, socket_options
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout):
                if i == len(addresses):
                    raise
            else:
                return _DeadlineStream(stream, self._deadline)
        raise httpcore.ConnectError("no address")  # unreachable: there is always one


class _PublicTransport(httpx.HTTPTransport):
    """HTTPS still checks the certificate against the name in the link: only the address is
    chosen here. Proxies from the environment are ignored, since they would do the lookup."""

    def __init__(self, deadline: _Deadline) -> None:
        super().__init__(trust_env=False)
        self._pool = httpcore.ConnectionPool(
            ssl_context=httpx.create_ssl_context(trust_env=False),
            network_backend=_PublicOnly(deadline),
        )


def _validate_public_url(url: str) -> None:
    """What the link itself tells. The addresses behind a name are checked on connecting."""
    try:
        parsed = urlparse(url)
        _ = parsed.port
    except ValueError as exc:
        raise SnapshotError("This isn't a valid link.") from exc
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        raise SnapshotError("The link must start with http:// or https://.")
    host = parsed.hostname.rstrip(".").lower()
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
        raise SnapshotError(_PRIVATE)
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None and not _is_public(ip):
        raise SnapshotError(_PRIVATE)


def _decode(body: bytes, encoding: str | None) -> str:
    try:
        return body.decode(encoding or "utf-8", "replace")
    except LookupError:  # the site names a character set that doesn't exist
        return body.decode("utf-8", "replace")


def fetch(url: str, *, transport: httpx.BaseTransport | None = None) -> Fetched:
    _validate_public_url(url)
    deadline = _Deadline(FETCH_DEADLINE_S)
    current = url
    try:
        with httpx.Client(
            timeout=FETCH_TIMEOUT_S,
            follow_redirects=False,
            headers={"User-Agent": USER_AGENT, "Accept": "text/html,*/*;q=0.5"},
            transport=transport or _PublicTransport(deadline),
            trust_env=False,
        ) as client:
            for _ in range(MAX_REDIRECTS + 1):
                with client.stream("GET", current) as res:
                    if res.is_redirect and (location := res.headers.get("location")):
                        current = urljoin(str(res.url), location)
                        _validate_public_url(current)
                        continue
                    chunks: list[bytes] = []
                    size = 0
                    for chunk in res.iter_bytes():
                        size += len(chunk)
                        if size > MAX_BYTES:
                            raise SnapshotError("This page is larger than 5 MB, too big to read.")
                        chunks.append(chunk)
                    body = _decode(b"".join(chunks), res.encoding)
                    return Fetched(url, str(res.url), res.status_code, body)
            raise SnapshotError("This link redirects too many times.")
    except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
        host = urlparse(current).hostname
        if isinstance(exc, httpx.TimeoutException):
            raise SnapshotError(f"{host} took too long to answer. Try again later.") from exc
        raise SnapshotError(
            f"Couldn't open {host}. Check the link and your internet connection."
        ) from exc


def _parse_dt(value: Any, *, end_of_day: bool = False) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    date_only = bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", text))
    for candidate in (text, text[:10]):
        try:
            dt = datetime.fromisoformat(candidate)
        except ValueError:
            continue
        dt = dt if dt.tzinfo else dt.replace(tzinfo=UTC)
        if end_of_day and (date_only or candidate == text[:10]):
            return dt.replace(hour=23, minute=59, second=59)
        return dt
    return None


def _walk_json(node: Any) -> Iterator[dict[str, Any]]:
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from _walk_json(value)
    elif isinstance(node, list):
        for item in node:
            yield from _walk_json(item)


def job_posting_ld(html: str) -> dict[str, Any] | None:
    """The schema.org JobPosting most job boards embed for search engines, if present."""
    try:
        tree = lxml_html.fromstring(html)
    except (ValueError, lxml_html.etree.ParserError):
        return None
    for script in tree.xpath("//script[@type]"):
        script_type = (script.get("type") or "").split(";", 1)[0].strip().lower()
        if script_type != "application/ld+json":
            continue
        try:
            data = json.loads(script.text or "")
        except json.JSONDecodeError:
            continue
        for node in _walk_json(data):
            kind = node.get("@type")
            if kind == "JobPosting" or (isinstance(kind, list) and "JobPosting" in kind):
                return node
    return None


def _markdown(html: str, url: str | None = None) -> str:
    text = trafilatura.extract(
        html,
        url=url,
        output_format="markdown",
        include_links=False,
        include_tables=True,
        include_comments=False,
        favor_recall=True,
    )
    return (text or "").strip()


def _organization(ld: dict[str, Any]) -> str | None:
    org = ld.get("hiringOrganization")
    if isinstance(org, list):
        org = org[0] if org else None
    name = org.get("name") if isinstance(org, dict) else org
    return html_lib.unescape(name).strip() or None if isinstance(name, str) else None


def extract(html: str, url: str) -> Extracted:
    ld = job_posting_ld(html) or {}
    markdown = _markdown(html, url)
    meta = trafilatura.extract_metadata(html, default_url=url)
    raw_title = ld.get("title")
    job_title = html_lib.unescape(raw_title).strip() or None if isinstance(raw_title, str) else None
    title = job_title or (meta.title if meta else None)
    if isinstance(ld.get("description"), str):
        # Some boards draw the text with JavaScript, so the page itself holds little or none
        # of it, and some HTML-escape the description they embed.
        embedded = _markdown(f"<html><body>{html_lib.unescape(ld['description'])}</body></html>")
        markdown = max(markdown, embedded, key=len)
    return Extracted(
        title=title,
        markdown=markdown,
        date_posted=_parse_dt(ld.get("datePosted")),
        valid_through=_parse_dt(ld.get("validThrough"), end_of_day=True),
        company=_organization(ld),
        job_title=job_title,
    )


# "Job Application for Backend Engineer at Acme", "Backend Engineer @ Acme | Careers"
_ROLE_AT_COMPANY = re.compile(
    r"^(?:job application for )?(?P<role>.+?) (?:at|@) (?P<company>.+?)"
    r"(?:\s+[|\u2013\u2014-]\s.*)?$",
    re.IGNORECASE,
)


def _role_and_company(html: str) -> tuple[str | None, str | None]:
    """From a page title that names both. Anything less clear is left empty, not guessed."""
    try:
        tree = lxml_html.fromstring(html)
    except (ValueError, lxml_html.etree.ParserError):
        return None, None
    for title in tree.xpath("//title/text() | //meta[@property='og:title']/@content"):
        if named := _ROLE_AT_COMPANY.match(" ".join(title.split())):
            return named["role"], named["company"]
    return None, None


def read_listing(url: str, *, transport: httpx.BaseTransport | None = None) -> ListingRead:
    """Open a job page once to fill in a new application. Nothing is saved."""
    try:
        fetched = fetch(url, transport=transport)
    except SnapshotError as exc:
        raise ListingUnreadable(str(exc)) from exc
    if fetched.status in (404, 410):
        raise ListingUnreadable("This listing is gone: the site has no page at this link.")
    if fetched.status >= 400:
        raise ListingUnreadable(
            f"{urlparse(fetched.final_url).hostname} doesn't let Stint read this page. "
            "Copy the job description from your browser and paste it instead."
        )
    found = extract(fetched.html, fetched.final_url)
    role, company = _role_and_company(fetched.html)
    role, company = found.job_title or role, found.company or company
    if not found.markdown and not role:
        raise ListingUnreadable(
            "Stint found no job description on this page. Copy it from your browser and paste "
            "it instead."
        )
    return ListingRead(
        company=company[:200] if company else None,
        role=html_lib.unescape(role).strip()[:200] if role else None,
        description=found.markdown[:MAX_DESCRIPTION] or None,
    )


def _visible_text(html: str) -> str:
    """Plain visible text with script/style/noscript stripped, for closed-phrase fallback."""
    try:
        tree = lxml_html.fromstring(html[:200_000])
    except (ValueError, lxml_html.etree.ParserError):
        return ""
    for bad in tree.xpath("//script|//style|//noscript|//template"):
        parent = bad.getparent()
        if parent is not None:
            parent.remove(bad)
    return " ".join(tree.itertext())


def listing_state(
    fetched: Fetched, extracted: Extracted, now: datetime
) -> tuple[ListingState, str | None]:
    if fetched.status in (404, 410):
        return ListingState.CLOSED, f"the listing URL now returns HTTP {fetched.status}"
    if fetched.status >= 400:
        return ListingState.UNKNOWN, f"the listing URL returned HTTP {fetched.status}"
    haystack = extracted.markdown or _visible_text(fetched.html)
    if match := _CLOSED_PHRASES.search(haystack):
        return ListingState.CLOSED, f'the page says "{match.group(0)}"'
    if extracted.valid_through and extracted.valid_through < now:
        return ListingState.CLOSED, "the posting's validThrough date has passed"
    if not extracted.markdown:
        return ListingState.UNKNOWN, "no job text could be extracted"
    return ListingState.OPEN, None


def store(
    settings: Settings, application_id: int, fetched: Fetched, extracted: Extracted, now: datetime
) -> tuple[str | None, Path, Path | None]:
    folder = settings.snapshot_dir / f"application-{application_id}"
    folder.mkdir(parents=True, exist_ok=True)
    ts = now.astimezone(UTC).strftime("%Y%m%dT%H%M%S.%fZ")
    digest = (
        hashlib.sha256(normalize(extracted.markdown).encode()).hexdigest()
        if extracted.markdown
        else None
    )
    stem = digest or hashlib.sha256(fetched.html.encode("utf-8", "replace")).hexdigest()
    stem = f"{ts}-{stem[:10]}-{secrets.token_hex(3)}"
    md_path = folder / f"{stem}.md" if extracted.markdown else None
    if md_path:
        atomic_write_text(md_path, extracted.markdown)
    html_path = folder / f"{stem}.html"
    atomic_write_text(html_path, fetched.html)
    return digest, html_path, md_path


def take_snapshot(
    settings: Settings,
    application: JobApplication,
    url: str,
    *,
    transport: httpx.BaseTransport | None = None,
    now: datetime | None = None,
) -> tuple[JobSnapshot, Extracted]:
    assert application.id is not None
    now = now or utcnow()
    fetched = fetch(url, transport=transport)
    extracted = (
        extract(fetched.html, fetched.final_url)
        if fetched.status < 400
        else Extracted(None, "", None, None)
    )
    state, reason = listing_state(fetched, extracted, now)
    digest: str | None = None
    html_path = md_path = None
    if fetched.status < 400:
        digest, html_path, md_path = store(settings, application.id, fetched, extracted, now)
    snapshot = JobSnapshot(
        job_application_id=application.id,
        url=url,
        final_url=fetched.final_url,
        http_status=fetched.status,
        fetched_at=now,
        title=extracted.title,
        content_sha256=digest,
        html_path=settings.portable(html_path) if html_path else None,
        markdown_path=settings.portable(md_path) if md_path else None,
        listing_state=state,
        closed_reason=reason,
        date_posted=extracted.date_posted,
        valid_through=extracted.valid_through,
    )
    return snapshot, extracted


# --------------------------------------------------------------------------- reposts


def _shingles(text: str, k: int = 5) -> set[str]:
    words = normalize(text).split()
    if not words:
        return set()
    if len(words) < k:
        return {" ".join(words)}
    return {" ".join(words[i : i + k]) for i in range(len(words) - k + 1)}


def jd_similarity(a: str, b: str) -> float:
    """Jaccard similarity of 5-word shingles: robust to reordered or re-dated postings."""
    sa, sb = _shingles(a), _shingles(b)
    if not sa or not sb:
        return 0.0
    return round(len(sa & sb) / len(sa | sb), 3)


REPOST_SIMILARITY = 0.8

_COMPANY_SUFFIX = re.compile(r"\b(inc|llc|ltd|gmbh|corp|co|company|the)\b\.?", re.I)
_NON_WORD = re.compile(r"[^\w\s]", re.UNICODE)


def same_company(a: str, b: str) -> bool:
    def tokens(name: str) -> list[str]:
        cleaned = _NON_WORD.sub(" ", _COMPANY_SUFFIX.sub(" ", normalize(name))).split()
        return cleaned or _NON_WORD.sub(" ", normalize(name)).split()

    ta, tb = tokens(a), tokens(b)
    return bool(ta and tb and ta == tb)


def find_reposts(
    application: JobApplication, others: Iterable[JobApplication]
) -> list[JobApplication]:
    """Earlier applications at the same company whose job text is essentially the same."""
    if not application.archived_jd_markdown:
        return []
    return [
        o
        for o in others
        if o.id != application.id
        and o.archived_jd_markdown
        and same_company(o.company, application.company)
        and jd_similarity(o.archived_jd_markdown, application.archived_jd_markdown)
        >= REPOST_SIMILARITY
    ]


def reposts_across_snapshots(snapshots: list[JobSnapshot]) -> int:
    """Times one listing was re-dated: same text, a later datePosted."""
    dated = sorted(
        (s for s in snapshots if s.date_posted and s.content_sha256),
        key=lambda s: s.fetched_at,
    )
    count = 0
    for prev, cur in zip(dated, dated[1:], strict=False):
        assert prev.date_posted and cur.date_posted
        if cur.content_sha256 == prev.content_sha256 and cur.date_posted > prev.date_posted:
            count += 1
    return count


# --------------------------------------------------------------------------- assessment

WATCH_DAYS = 30
LIKELY_DAYS = 60


def assess_ghost(
    application: JobApplication, latest: JobSnapshot | None, now: datetime | None = None
) -> GhostRead:
    now = now or utcnow()
    reasons: list[str] = []
    score = 0
    days: int | None = None
    if application.jd_first_seen_at:
        days = max(0, (now - application.jd_first_seen_at).days)
        if days >= LIKELY_DAYS:
            score += 2
            reasons.append(f"listed for {days} days")
        elif days >= WATCH_DAYS:
            score += 1
            reasons.append(f"listed for {days} days")
    if application.repost_count >= 2:
        score += 2
        reasons.append(f"reposted {application.repost_count} times")
    elif application.repost_count == 1:
        score += 1
        reasons.append("reposted once")
    if latest and latest.listing_state == ListingState.CLOSED:
        reasons.append(f"listing closed: {latest.closed_reason}")
        if application.status.value in ("Applied", "OA") and (
            application.last_email_at is None
            or now - application.last_email_at > timedelta(days=21)
        ):
            score += 1
    return GhostRead(
        level="likely" if score >= 2 else "watch" if score == 1 else "none",
        days_listed=days,
        reasons=reasons,
    )
