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
from typing import Any

import httpx

from app.config import Settings
from app.services.ats import term_pattern
from app.services.io import atomic_write_text

API = "https://api.github.com"
CACHE_TTL = timedelta(hours=6)
LANGUAGE_FETCH_LIMIT = 20

# JD vocabulary -> GitHub's language names
_LANGUAGE_ALIASES = {
    "golang": "go",
    "postgres": "plpgsql",
    "bash": "shell",
}


class GitHubError(RuntimeError):
    def __init__(self, message: str, *, status_code: int = 502) -> None:
        self.status_code = status_code
        super().__init__(message)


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
                datetime.fromtimestamp(int(reset), UTC).strftime("%H:%M UTC")
                if reset
                else "later"
            )
        except (ValueError, OSError):
            when = "later"
        if authenticated:
            raise GitHubError(f"GitHub's API rate limit is used up until {when}.", status_code=502)
        raise GitHubError(
            f"GitHub's rate limit for unauthenticated requests is used up until {when}. "
            "Set STINT_GITHUB_TOKEN (a token with no scopes is enough) to raise it.",
            status_code=502,
        )
    if res.is_error:
        raise GitHubError(f"GitHub returned {res.status_code}: {res.text[:200]}")


def _cache_path(settings: Settings, username: str) -> Any:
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


def fetch_repos(
    username: str,
    settings: Settings,
    *,
    transport: httpx.BaseTransport | None = None,
    now: datetime | None = None,
    refresh: bool = False,
) -> tuple[list[Repo], datetime, bool]:
    """Public, non-fork repos with language byte counts. Returns (repos, fetched_at, cached)."""
    username = username.strip().lstrip("@")
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})", username):
        raise GitHubError(f"{username!r} isn't a valid GitHub username.", status_code=422)
    now = now or datetime.now(UTC)
    cache = _cache_path(settings, username)
    if cache.is_file():
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
            fetched_at = datetime.fromisoformat(data["fetched_at"])
            if data.get("sample") or (not refresh and now - fetched_at < CACHE_TTL):
                return [Repo(**r) for r in data["repos"]], fetched_at, True
        except (OSError, ValueError, KeyError, TypeError):
            pass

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
            repos = [
                Repo(
                    name=r["name"],
                    full_name=r["full_name"],
                    url=r["html_url"],
                    description=r.get("description"),
                    topics=list(r.get("topics") or []),
                    language=r.get("language"),
                    stars=int(r.get("stargazers_count") or 0),
                    pushed_at=r.get("pushed_at") or "1970-01-01T00:00:00Z",
                    fork=bool(r.get("fork")),
                    archived=bool(r.get("archived")),
                )
                for r in raw_repos
                if isinstance(r, dict) and not r.get("fork")
            ]
            repos.sort(key=lambda r: r.pushed_at, reverse=True)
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
        raise GitHubError(f"Couldn't reach GitHub: {exc}") from exc

    if languages_complete:
        atomic_write_text(
            cache, json.dumps({"fetched_at": now.isoformat(), "repos": [asdict(r) for r in repos]})
        )
    return repos, now, False


def _language_share(repo: Repo, keyword: str) -> tuple[str, float] | None:
    total = sum(repo.languages.values())
    wanted = _LANGUAGE_ALIASES.get(keyword.lower(), keyword.lower())
    for name, size in repo.languages.items():
        if name.lower() == wanted:
            return name, (size / total if total else 0.0)
    if repo.language and repo.language.lower() == wanted and not repo.languages:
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
        prose = f"{repo.name.replace('-', ' ').replace('_', ' ')} {repo.description or ''}"
        for kw in keywords:
            # Topics and repo names are predominantly lowercase, so match case-insensitively there.
            ci_pattern = term_pattern(kw, case_insensitive=True)
            prose_pattern = term_pattern(kw)
            best, why = 0.0, ""
            if share := _language_share(repo, kw):
                name, fraction = share
                if fraction >= 0.05:
                    best, why = 3 * min(1.0, fraction * 2), f"{name} is {fraction:.0%} of the code"
            if best < 2 and (ci_pattern.search(topics_text) or kw.lower() in repo.topics):
                best, why = 2.0, f"tagged {kw}"
            if best < 1.5 and (
                prose_pattern.search(prose)
                or ci_pattern.search(repo.name.replace("-", " ").replace("_", " "))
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
        age = now - datetime.fromisoformat(repo.pushed_at)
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
        if p.network.lower() == "github":
            return str(p.username).strip().lstrip("@")
    return None
