"""Gmail and Outlook, read-only, through OAuth 2.0 for installed apps (PKCE + loopback).

Scopes are the narrowest read-only ones each provider offers. Stint never sends, deletes,
labels or marks mail as read.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import html
import json
import logging
import re
import secrets
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlencode, urlsplit

import httpx

from app.config import Settings
from app.services.email.classify import MailMessage
from app.services.email.tokens import TokenStore, TokenStoreError

log = logging.getLogger("stint.mail")

ProviderName = Literal["gmail", "outlook"]
MAX_MESSAGES = 200
"""How many new messages one sync reads. Those it has seen before cost nothing."""
MAX_PAGES = 20
GRAPH = "https://graph.microsoft.com/v1.0"
MAX_PENDING = 32
OAUTH_TTL_S = 600.0


class MailError(RuntimeError):
    pass


class NotConfigured(MailError):
    pass


class MessageGone(MailError):
    """Deleted between being listed and being read."""


@dataclass(frozen=True)
class ProviderSpec:
    name: ProviderName
    authorize_url: str
    token_url: str
    scopes: tuple[str, ...]
    setup_hint: str


GMAIL = ProviderSpec(
    name="gmail",
    authorize_url="https://accounts.google.com/o/oauth2/v2/auth",
    token_url="https://oauth2.googleapis.com/token",
    scopes=("https://www.googleapis.com/auth/gmail.readonly",),
    setup_hint=(
        "Create an OAuth client of type Desktop app in Google Cloud Console, enable the Gmail "
        "API, then set STINT_GMAIL_CLIENT_ID and STINT_GMAIL_CLIENT_SECRET."
    ),
)
OUTLOOK = ProviderSpec(
    name="outlook",
    authorize_url="https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token_url="https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes=(
        "offline_access",
        "https://graph.microsoft.com/Mail.Read",
        "https://graph.microsoft.com/User.Read",
    ),
    setup_hint=(
        "Register an app in Microsoft Entra (Azure) with a Mobile and desktop platform and "
        "redirect URI http://localhost, allow public client flows, add the Mail.Read "
        "permission, then set STINT_OUTLOOK_CLIENT_ID."
    ),
)
SPECS: dict[ProviderName, ProviderSpec] = {"gmail": GMAIL, "outlook": OUTLOOK}


def client_credentials(provider: ProviderName, settings: Settings) -> tuple[str, str | None]:
    if provider == "gmail":
        if not settings.gmail_client_id or settings.gmail_client_secret is None:
            raise NotConfigured(f"Gmail isn't set up. {GMAIL.setup_hint}")
        return settings.gmail_client_id, settings.gmail_client_secret.get_secret_value()
    if not settings.outlook_client_id:
        raise NotConfigured(f"Outlook isn't set up. {OUTLOOK.setup_hint}")
    return settings.outlook_client_id, None


# --------------------------------------------------------------------------- OAuth


@dataclass
class PendingAuth:
    provider: ProviderName
    verifier: str
    redirect_uri: str
    created: float = field(default_factory=time.monotonic)


class PendingAuths:
    """Sign-ins that were started, by their one-time state. Requests run on several threads."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._by_state: dict[str, PendingAuth] = {}

    def add(self, attempt: PendingAuth) -> str:
        state = secrets.token_urlsafe(24)
        with self._lock:
            # Oldest first, as dicts keep the order things were added in.
            for key, old in list(self._by_state.items()):
                if attempt.created - old.created > OAUTH_TTL_S:
                    del self._by_state[key]
            while len(self._by_state) >= MAX_PENDING:
                del self._by_state[next(iter(self._by_state))]
            self._by_state[state] = attempt
        return state

    def take(self, state: str) -> PendingAuth | None:
        """The attempt, once. None when it is unknown or older than ten minutes."""
        with self._lock:
            attempt = self._by_state.pop(state, None)
        if attempt is None or time.monotonic() - attempt.created > OAUTH_TTL_S:
            return None
        return attempt


def pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(64)[:96]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=")
    return verifier, challenge.decode()


def authorize_url(
    provider: ProviderName, settings: Settings, redirect_uri: str, pending: PendingAuths
) -> str:
    client_id, _ = client_credentials(provider, settings)
    spec = SPECS[provider]
    verifier, challenge = pkce_pair()
    state = pending.add(PendingAuth(provider, verifier, redirect_uri))
    params = {
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": redirect_uri,
        "scope": " ".join(spec.scopes),
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    if provider == "gmail":
        params |= {"access_type": "offline", "prompt": "consent"}
    return f"{spec.authorize_url}?{urlencode(params)}"


def _token_request(
    provider: ProviderName,
    settings: Settings,
    form: dict[str, str],
    transport: httpx.BaseTransport | None,
) -> dict[str, Any]:
    client_id, secret = client_credentials(provider, settings)
    form = {"client_id": client_id, **form}
    if secret:
        form["client_secret"] = secret
    if provider == "outlook":
        form["scope"] = " ".join(OUTLOOK.scopes)
    try:
        with httpx.Client(timeout=20, transport=transport) as client:
            res = client.post(SPECS[provider].token_url, data=form)
    except httpx.HTTPError as exc:
        raise MailError(f"Couldn't reach {provider}'s sign-in service: {exc}") from exc
    if res.is_error:
        detail = res.text[:200]
        if res.content:
            try:
                parsed_err = res.json()
                if isinstance(parsed_err, dict):
                    detail = str(parsed_err.get("error_description") or detail)
            except json.JSONDecodeError:
                pass
        raise MailError(f"{provider} refused the sign-in: {detail}")
    try:
        data: dict[str, Any] = res.json()
    except json.JSONDecodeError as exc:
        raise MailError(f"{provider} returned non-JSON token data.") from exc
    if not isinstance(data, dict) or not data.get("access_token"):
        raise MailError(f"{provider} returned an incomplete token response.")
    data["expires_at"] = time.time() + float(data.get("expires_in", 3600)) - 60
    return data


def exchange_code(
    pending: PendingAuth,
    code: str,
    settings: Settings,
    store: TokenStore,
    transport: httpx.BaseTransport | None = None,
    lock: contextlib.AbstractContextManager[Any] | None = None,
) -> dict[str, Any]:
    """Finish signing in and save the account. ``lock`` is held only while saving, so that a
    sync still running with the old account can't write over the new one."""
    tokens = _token_request(
        pending.provider,
        settings,
        {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": pending.redirect_uri,
            "code_verifier": pending.verifier,
        },
        transport,
    )
    if not tokens.get("refresh_token"):
        raise MailError("No refresh token was issued; disconnect and connect again.")
    record = {
        "refresh_token": tokens["refresh_token"],
        "access_token": tokens.get("access_token"),
        "expires_at": tokens["expires_at"],
        "account": None,
        "last_sync_at": None,
    }
    record["account"] = mailbox(
        pending.provider, settings, store, transport, record=record
    ).account()
    try:
        with lock or contextlib.nullcontext():
            store.save(pending.provider, record)
    except TokenStoreError as exc:
        raise MailError(str(exc)) from exc
    return record


# --------------------------------------------------------------------------- mailboxes


def _strip_html(text: str) -> str:
    text = re.sub(r"(?is)<(script|style).*?</\1>", " ", text)
    text = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</li>", "\n", text)
    return html.unescape(re.sub(r"<[^>]+>", " ", text))


@dataclass
class Mailbox:
    provider: ProviderName
    settings: Settings
    store: TokenStore
    transport: httpx.BaseTransport | None
    record: dict[str, Any]
    _client: httpx.Client | None = field(default=None, init=False, repr=False)
    skipped: int = field(default=0, init=False, repr=False)
    truncated: bool = field(default=False, init=False, repr=False)

    def _http(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(timeout=30, transport=self.transport)
        return self._client

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None

    def _access_token(self, *, force_refresh: bool = False) -> str:
        if (
            not force_refresh
            and self.record.get("access_token")
            and time.time() < float(self.record.get("expires_at", 0))
        ):
            return str(self.record["access_token"])
        # Microsoft replaces the refresh token each time and forgets the old one, so make sure
        # the new one can be kept before asking for it.
        saved = bool(self.record.get("account")) and self._stored()
        tokens = _token_request(
            self.provider,
            self.settings,
            {"grant_type": "refresh_token", "refresh_token": self.record["refresh_token"]},
            self.transport,
        )
        self.record["access_token"] = tokens["access_token"]
        self.record["expires_at"] = tokens["expires_at"]
        if tokens.get("refresh_token"):  # Microsoft rotates refresh tokens
            self.record["refresh_token"] = tokens["refresh_token"]
        if saved:
            try:
                self.store.save(self.provider, self.record)
            except TokenStoreError as exc:
                raise MailError(str(exc)) from exc
        return str(tokens["access_token"])

    def _stored(self) -> bool:
        try:
            return self.store.load(self.provider) is not None
        except TokenStoreError as exc:
            raise MailError(str(exc)) from exc

    def _get(
        self, url: str, params: dict[str, Any] | None = None, headers: dict[str, str] | None = None
    ) -> dict[str, Any]:
        def send(token: str) -> httpx.Response:
            try:
                return self._http().get(
                    url,
                    params=params,
                    headers={"Authorization": f"Bearer {token}", **(headers or {})},
                )
            except httpx.HTTPError as exc:
                raise MailError(f"Couldn't reach {self.provider}: {exc}") from exc

        res = send(self._access_token())
        if res.status_code == 401 and self.record.get("refresh_token"):
            res = send(self._access_token(force_refresh=True))
        if res.status_code == 401:
            raise MailError(f"{self.provider} access was revoked; connect it again.")
        if res.is_error:
            kind = MessageGone if res.status_code == 404 else MailError
            raise kind(f"{self.provider} returned {res.status_code}: {res.text[:200]}")
        try:
            data = res.json()
        except ValueError as exc:
            raise MailError(f"{self.provider} returned non-JSON data.") from exc
        if not isinstance(data, dict):
            raise MailError(f"{self.provider} returned something unexpected.")
        return data

    @contextlib.contextmanager
    def _expecting(self, what: str) -> Iterator[None]:
        """A field that is missing or of the wrong kind is the provider's mistake to report,
        not a crash."""
        try:
            yield
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError) as exc:
            raise MailError(f"{self.provider} returned {what} Stint can't read.") from exc

    def account(self) -> str:
        try:
            with self._expecting("an account"):
                if self.provider == "gmail":
                    profile = self._get("https://gmail.googleapis.com/gmail/v1/users/me/profile")
                    return str(profile["emailAddress"])
                me = self._get(f"{GRAPH}/me", {"$select": "mail,userPrincipalName"})
                return str(me.get("mail") or me["userPrincipalName"])
        finally:
            self.close()

    def messages(
        self, since: datetime, *, skip_ids: set[str] | None = None
    ) -> Iterator[MailMessage]:
        self.skipped = 0
        self.truncated = False
        try:
            if self.provider == "gmail":
                yield from self._gmail(since, skip_ids=skip_ids)
            else:
                yield from self._outlook(since, skip_ids=skip_ids)
        finally:
            self.close()

    # Gmail ------------------------------------------------------------------
    def _gmail(self, since: datetime, *, skip_ids: set[str] | None = None) -> Iterator[MailMessage]:
        base = "https://gmail.googleapis.com/gmail/v1/users/me/messages"
        query = (
            f"after:{int(since.timestamp())} "
            "-in:sent -in:drafts -category:promotions -category:social"
        )
        ids: list[str] = []
        page: str | None = None
        for _ in range(MAX_PAGES):
            params: dict[str, Any] = {"q": query, "maxResults": 100}
            if page:
                params["pageToken"] = page
            data = self._get(base, params)
            with self._expecting("a list of messages"):
                listed = [str(m["id"]) for m in data.get("messages") or []]
            new = [mid for mid in listed if mid not in (skip_ids or ())]
            self.skipped += len(listed) - len(new)
            ids += new
            page = data.get("nextPageToken")
            if not page or len(ids) >= MAX_MESSAGES:
                break
        if len(ids) > MAX_MESSAGES or page:
            self.truncated = True
        for mid in ids[:MAX_MESSAGES]:
            try:
                msg = self._get(f"{base}/{mid}", {"format": "full"})
            except MessageGone:
                continue
            try:
                with self._expecting("a message"):
                    message = self._gmail_message(mid, msg)
            except MailError as exc:
                log.warning("skipped one: %s", exc)  # it must not hold up the others
                continue
            yield message

    def _gmail_message(self, mid: str, msg: dict[str, Any]) -> MailMessage:
        payload = msg.get("payload") or {}
        headers = {h["name"].lower(): h["value"] for h in payload.get("headers") or []}
        return MailMessage(
            provider_message_id=mid,
            sender=headers.get("from", ""),
            reply_to=headers.get("reply-to", ""),
            subject=headers.get("subject", ""),
            body=self._gmail_text(payload) or msg.get("snippet") or "",
            received_at=datetime.fromtimestamp(int(msg["internalDate"]) / 1000, UTC),
        )

    def _gmail_text(self, part: dict[str, Any]) -> str:
        mime = part.get("mimeType", "")
        data = part.get("body", {}).get("data")
        if data and mime in ("text/plain", "text/html"):
            text = base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode(
                "utf-8", "replace"
            )
            cleaned = text if mime == "text/plain" else _strip_html(text)
            return cleaned if cleaned.strip() else ""
        parts = part.get("parts", [])
        plain = [p for p in parts if p.get("mimeType") == "text/plain"]
        for p in plain + [p for p in parts if p not in plain]:
            if text := self._gmail_text(p):
                return text
        return ""

    # Outlook ----------------------------------------------------------------
    def _outlook(
        self, since: datetime, *, skip_ids: set[str] | None = None
    ) -> Iterator[MailMessage]:
        since_utc = since.astimezone(UTC) if since.tzinfo else since.replace(tzinfo=UTC)
        url: str | None = f"{GRAPH}/me/mailFolders/inbox/messages"
        params: dict[str, Any] | None = {
            "$select": "id,subject,from,replyTo,receivedDateTime,body",
            "$filter": f"receivedDateTime ge {since_utc.strftime('%Y-%m-%dT%H:%M:%SZ')}",
            "$orderby": "receivedDateTime desc",
            "$top": 50,
        }
        read = 0
        for _ in range(MAX_PAGES):
            if not url or read >= MAX_MESSAGES:
                break
            data = self._get(url, params, {"Prefer": 'outlook.body-content-type="text"'})
            with self._expecting("a list of messages"):
                raw_items = data.get("value")
                items = [] if raw_items is None else raw_items
                if not isinstance(items, list):
                    raise TypeError("value is not a list")
            for idx, m in enumerate(items):
                if read >= MAX_MESSAGES:
                    if idx < len(items):
                        self.truncated = True
                    break
                try:
                    with self._expecting("a message"):
                        if m["id"] in (skip_ids or ()):
                            self.skipped += 1
                            continue
                        message = self._outlook_message(m)
                except MailError as exc:
                    log.warning("skipped one: %s", exc)
                    continue
                read += 1
                yield message
            url, params = data.get("@odata.nextLink"), None
            if url:
                # The access token goes along with this request, so only ever to Microsoft.
                with self._expecting("a next page"):
                    link = urlsplit(url)
                    if (link.scheme, link.netloc) != ("https", urlsplit(GRAPH).netloc):
                        raise ValueError(url)
        if url:
            self.truncated = True

    def _outlook_message(self, m: dict[str, Any]) -> MailMessage:
        sender = (m.get("from") or {}).get("emailAddress") or {}
        name = sender.get("name") or ""
        addr = sender.get("address") or ""
        reply_to = m.get("replyTo") or [{}]
        body = m.get("body") or {}
        text = body.get("content") or ""
        received = datetime.fromisoformat(m["receivedDateTime"])
        return MailMessage(
            provider_message_id=m["id"],
            sender=f"{name} <{addr}>".strip() if addr else name,
            reply_to=((reply_to[0] or {}).get("emailAddress") or {}).get("address") or "",
            subject=m.get("subject") or "",
            body=_strip_html(text) if str(body.get("contentType")).lower() == "html" else text,
            received_at=received if received.tzinfo else received.replace(tzinfo=UTC),
        )


def mailbox(
    provider: ProviderName,
    settings: Settings,
    store: TokenStore,
    transport: httpx.BaseTransport | None = None,
    *,
    record: dict[str, Any] | None = None,
) -> Mailbox:
    record = record or store.load(provider)
    if record is None:
        raise MailError(f"{provider} isn't connected.")
    return Mailbox(provider, settings, store, transport, record)


def default_since(days: int) -> datetime:
    return datetime.now(UTC) - timedelta(days=days)


def since_last_sync(record: dict[str, Any]) -> datetime:
    """A day before the last sync, however long ago that was. An account that never synced
    starts with the last month, as the button in the app does."""
    try:
        last = datetime.fromisoformat(record["last_sync_at"])
    except (KeyError, TypeError, ValueError):
        return default_since(30)
    last = last if last.tzinfo else last.replace(tzinfo=UTC)
    return max(min(last, datetime.now(UTC)) - timedelta(days=1), default_since(365))
