"""Rank a candidate's public GitHub repositories against a job description.

Read-only, public data only, no scopes. Scoring is deterministic and explained: every point
comes from a named reason (a language share, a topic, a word in the description).
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.config import Settings
from app.services.ats import mentions, term_pattern
from app.services.io import atomic_write_text
from app.services.lexicon import spellings

API = "https://api.github.com"
CACHE_TTL = timedelta(hours=6)
LANGUAGE_FETCH_LIMIT = 20

# JD vocabulary -> GitHub's language names
_LANGUAGE_ALIASES = {
    "golang": "go",
    "postgres": "plpgsql",
    "postgresql": "plpgsql",
    "bash": "shell",
    "node.js": "javascript",
    "nodejs": "javascript",
    "react.js": "javascript",
}


class GitHubError(RuntimeError):
    def __init__(self, message: str, *, status_code: int = 502) -> None:
        self.status_code = status_code
        super().__init__(message)


class GitHubBusy(GitHubError):
    """Offline, over the limit or failing: an older answer is still better than none."""


@dataclass
class Repo:
    name: str
    full_name: str
    url: str
    description: str | None
    topics: list[str]
    language: str | None
    stars: int
    pushed_at: str
    fork: bool
    archived: bool
    languages: dict[str, int] = field(default_factory=dict)


@dataclass
class RepoMatch:
    repo: Repo
    score: float
    matched: list[str]
    reasons: list[str]


def _headers(settings: Settings) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Stint (local resume tool)",
    }
    if settings.github_token is not None:
        headers["Authorization"] = f"Bearer {settings.github_token.get_secret_value()}"
    return headers


def _check(res: httpx.Response, username: str, *, authenticated: bool) -> None:
    if res.status_code == 404:
        raise GitHubError(f"GitHub has no user named {username!r}.", status_code=404)
    if res.status_code in (403, 429) and res.headers.get("x-ratelimit-remaining") == "0":
        reset = res.headers.get("x-ratelimit-reset")
        try:
            when = (
                datetime.fromtimestamp(int(reset), UTC).strftime("%H:%M UTC") if reset else "later"
            )
        except (ValueError, OSError):
            when = "later"
        if authenticated:
            raise GitHubBusy(f"GitHub's API rate limit is used up until {when}.")
        raise GitHubBusy(
            f"GitHub's rate limit for unauthenticated requests is used up until {when}. "
            "Set STINT_GITHUB_TOKEN (a token with no scopes is enough) to raise it."
        )
    if res.is_error:
        kind = GitHubBusy if res.status_code in (403, 429) or res.is_server_error else GitHubError
        raise kind(f"GitHub returned {res.status_code}: {res.text[:200]}")


def _cache_path(settings: Settings, username: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9-]", "", username).lower()
    return settings.data_dir / "cache" / "github" / f"{safe}.json"


def save_sample_repos(settings: Settings, username: str, repos: list[Repo]) -> None:
    """Projects for the made-up person in the sample data, whom GitHub doesn't know."""
    data = {
        "fetched_at": datetime.now(UTC).isoformat(),
        "repos": [asdict(r) for r in repos],
        "sample": True,
    }
    atomic_write_text(_cache_path(settings, username), json.dumps(data))


def forget_repos(settings: Settings, username: str) -> None:
    _cache_path(settings, username).unlink(missing_ok=True)


def clean_username(username: str) -> str:
    return username.strip().lstrip("@")


def pushed_at(repo: Repo) -> datetime:
    """Always aware, whatever GitHub or an older cache file wrote."""
    try:
        when = datetime.fromisoformat(repo.pushed_at)
    except ValueError:
        return datetime.fromtimestamp(0, UTC)
    return when.astimezone(UTC) if when.tzinfo else when.replace(tzinfo=UTC)


def _repo(r: dict[str, Any]) -> Repo:
    try:
        return Repo(
            name=str(r["name"]),
            full_name=str(r["full_name"]),
            url=str(r["html_url"]),
            description=r.get("description"),
            topics=[str(t) for t in r.get("topics") or []],
            language=r.get("language"),
            stars=int(r.get("stargazers_count") or 0),
            pushed_at=r.get("pushed_at") or "1970-01-01T00:00:00Z",
            fork=bool(r.get("fork")),
            archived=bool(r.get("archived")),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise GitHubError("GitHub returned an unexpected repo response.") from exc


def fetch_repos(
    username: str,
    settings: Settings,
    *,
    transport: httpx.BaseTransport | None = None,
    now: datetime | None = None,
    refresh: bool = False,
) -> tuple[list[Repo], datetime, bool]:
    """Public, non-fork repos with language byte counts. Returns (repos, fetched_at, cached).

    When GitHub can't be asked, an older answer is returned if there is one, unless a fresh one
    was asked for."""
    username = clean_username(username)
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})", username):
        raise GitHubError(f"{username!r} isn't a valid GitHub username.", status_code=422)
    now = now or datetime.now(UTC)
    cache = _cache_path(settings, username)
    older: tuple[list[Repo], datetime, bool] | None = None
    if cache.is_file():
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
            fetched_at = datetime.fromisoformat(data["fetched_at"])
            older = [Repo(**r) for r in data["repos"]], fetched_at, True
            if data.get("sample") or (not refresh and now - fetched_at < CACHE_TTL):
                return older
        except (OSError, ValueError, KeyError, TypeError):
            older = None
    try:
        return _fetch(username, settings, cache, now, transport), now, False
    except GitHubBusy:
        if older is None or refresh:
            raise
        return older


def _fetch(
    username: str,
    settings: Settings,
    cache: Path,
    now: datetime,
    transport: httpx.BaseTransport | None,
) -> list[Repo]:
    languages_complete = True
    authenticated = settings.github_token is not None
    try:
        with httpx.Client(
            base_url=API, headers=_headers(settings), timeout=20, transport=transport
        ) as client:
            res = client.get(
                f"/users/{username}/repos",
                params={"per_page": 100, "type": "owner", "sort": "pushed"},
            )
            _check(res, username, authenticated=authenticated)
            try:
                raw_repos = res.json()
            except json.JSONDecodeError as exc:
                raise GitHubError("GitHub returned non-JSON repo data.") from exc
            if not isinstance(raw_repos, list):
                raise GitHubError("GitHub returned an unexpected repo response.")
            repos = [_repo(r) for r in raw_repos if isinstance(r, dict) and not r.get("fork")]
            repos.sort(key=pushed_at, reverse=True)
            for repo in repos[:LANGUAGE_FETCH_LIMIT]:
                lang = client.get(f"/repos/{repo.full_name}/languages")
                if lang.status_code in (403, 429):
                    languages_complete = False
                    break
                if lang.is_success:
                    try:
                        body = lang.json()
                        if isinstance(body, dict):
                            repo.languages = {k: int(v) for k, v in body.items()}
                    except (json.JSONDecodeError, ValueError, TypeError):
                        pass
    except httpx.HTTPError as exc:
        raise GitHubBusy(f"Couldn't reach GitHub: {exc}") from exc

    if languages_complete:
        atomic_write_text(
            cache, json.dumps({"fetched_at": now.isoformat(), "repos": [asdict(r) for r in repos]})
        )
    return repos


def _language_share(repo: Repo, keyword: str) -> tuple[str, float] | None:
    total = sum(repo.languages.values())
    wanted = {
        _LANGUAGE_ALIASES.get(alias.lower(), alias.lower()) for alias in spellings(keyword)
    }
    for name, size in repo.languages.items():
        if name.lower() in wanted:
            return name, (size / total if total else 0.0)
    if repo.language and repo.language.lower() in wanted and not repo.languages:
        return repo.language, 1.0
    return None


def match_repos(
    repos: list[Repo], keywords: list[str], now: datetime | None = None, limit: int = 3
) -> list[RepoMatch]:
    now = now or datetime.now(UTC)
    results: list[RepoMatch] = []
    for repo in repos:
        score = 0.0
        matched: list[str] = []
        reasons: list[str] = []
        topics_text = " ".join(t.replace("-", " ").replace("_", " ") for t in repo.topics)
        topics_lower = {t.lower() for t in repo.topics}
        name_text = repo.name.replace("-", " ").replace("_", " ")
        prose = f"{name_text} {repo.description or ''}"
        for kw in keywords:
            aliases = spellings(kw)
            # Topics and repo names are predominantly lowercase, so match case-insensitively there.
            ci_patterns = [term_pattern(a, case_insensitive=True) for a in aliases]
            best, why = 0.0, ""
            if share := _language_share(repo, kw):
                name, fraction = share
                if fraction >= 0.05:
                    best, why = 3 * min(1.0, fraction * 2), f"{name} is {fraction:.0%} of the code"
            if best < 2 and (
                any(p.search(topics_text) for p in ci_patterns)
                or any(a.lower() in topics_lower for a in aliases)
            ):
                best, why = 2.0, f"tagged {kw}"
            if best < 1.5 and (
                mentions(prose, kw) or any(p.search(name_text) for p in ci_patterns)
            ):
                best, why = 1.5, f"mentions {kw}"
            if best:
                score += best
                matched.append(kw)
                reasons.append(why)
        if not matched:
            continue
        if repo.stars:
            score += min(2.0, math.log10(repo.stars + 1))
            reasons.append(f"{repo.stars} stars")
        age = now - pushed_at(repo)
        if age <= timedelta(days=180):
            score += 1
            reasons.append("pushed in the last 6 months")
        elif age <= timedelta(days=365):
            score += 0.5
            reasons.append("pushed in the last year")
        if repo.archived:
            score -= 1
            reasons.append("archived")
        if score <= 0:
            continue
        results.append(
            RepoMatch(repo=repo, score=round(score, 2), matched=matched, reasons=reasons)
        )
    results.sort(key=lambda m: (m.score, m.repo.stars), reverse=True)
    return results[:limit]


def github_username_from_profiles(profiles: list[Any]) -> str | None:
    for p in profiles:
        if p.network.strip().lower() == "github":
            username = clean_username(str(p.username))
            # Typed as an address, such as "github.com/jordan": the link says who it is.
            if "/" in username or "." in username:
                path = urlsplit(str(p.url)).path.strip("/")
                username = clean_username(path.split("/")[0])
            return username or None
    return None
