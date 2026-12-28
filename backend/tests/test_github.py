from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.demo import DEMO_JD
from app.schemas.resume import Profile
from app.services.github import (
    GitHubError,
    Repo,
    fetch_repos,
    github_username_from_profiles,
    match_repos,
    pushed_at,
)

NOW = datetime(2026, 12, 17, tzinfo=UTC)


def _repo(name: str, **kw: Any) -> dict[str, Any]:
    base = {
        "name": name,
        "full_name": f"jrivera--stint-demo/{name}",
        "html_url": f"https://github.com/jrivera--stint-demo/{name}",
        "description": None,
        "topics": [],
        "language": None,
        "stargazers_count": 0,
        "pushed_at": "2026-11-01T00:00:00Z",
        "fork": False,
        "archived": False,
    }
    return {**base, **kw}


REPOS = [
    _repo(
        "ledger-stream",
        description="Exactly-once Kafka consumer for payment events",
        topics=["kafka", "postgresql"],
        language="Python",
        stargazers_count=40,
    ),
    _repo(
        "quarry",
        description="Diff two PostgreSQL schemas",
        language="Go",
        stargazers_count=12,
        pushed_at="2025-02-01T00:00:00Z",
    ),
    _repo("dotfiles", description="My shell config", language="Shell"),
    _repo("forked-thing", fork=True, language="Python", description="Kafka fork"),
]
LANGS = {
    "ledger-stream": {"Python": 9000, "Shell": 1000},
    "quarry": {"Go": 7000, "PLpgSQL": 3000},
    "dotfiles": {"Shell": 500},
}


def gh_transport(calls: list[str], *, rate_limited: bool = False) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if rate_limited:
            return httpx.Response(
                403, headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797512400"}
            )
        if request.url.path == "/users/jrivera--stint-demo/repos":
            return httpx.Response(200, json=REPOS)
        if request.url.path.endswith("/languages"):
            name = request.url.path.split("/")[3]
            return httpx.Response(200, json=LANGS.get(name, {}))
        return httpx.Response(404)

    return httpx.MockTransport(handler)


def test_fetch_skips_forks_and_caches(tmp_path: Any) -> None:
    settings = Settings(data_dir=tmp_path)
    calls: list[str] = []
    repos, _, cached = fetch_repos(
        "jrivera--stint-demo", settings, transport=gh_transport(calls), now=NOW
    )
    assert not cached
    assert {r.name for r in repos} == {"ledger-stream", "quarry", "dotfiles"}
    assert next(r for r in repos if r.name == "quarry").languages == LANGS["quarry"]

    calls.clear()
    again, _, cached = fetch_repos(
        "jrivera--stint-demo", settings, transport=gh_transport(calls), now=NOW
    )
    assert cached and calls == [] and len(again) == 3


def test_rate_limit_explains_the_token(tmp_path: Any) -> None:
    with pytest.raises(GitHubError, match="STINT_GITHUB_TOKEN"):
        fetch_repos(
            "jrivera--stint-demo",
            Settings(data_dir=tmp_path),
            transport=gh_transport([], rate_limited=True),
            now=NOW,
        )
    with pytest.raises(GitHubError, match="valid GitHub username"):
        fetch_repos("../etc", Settings(data_dir=tmp_path), now=NOW)


def test_matching_is_explained_and_ordered() -> None:
    repos = [
        Repo(
            name=r["name"],
            full_name=r["full_name"],
            url=r["html_url"],
            description=r["description"],
            topics=r["topics"],
            language=r["language"],
            stars=r["stargazers_count"],
            pushed_at=r["pushed_at"],
            fork=r["fork"],
            archived=r["archived"],
            languages=LANGS.get(r["name"], {}),
        )
        for r in REPOS
        if not r["fork"]
    ]
    matches = match_repos(repos, ["Python", "Kafka", "PostgreSQL", "Go", "Kubernetes"], now=NOW)
    assert [m.repo.name for m in matches] == ["ledger-stream", "quarry"]  # dotfiles matches nothing
    top = matches[0]
    assert set(top.matched) == {"Python", "Kafka", "PostgreSQL"}
    assert "Python is 90% of the code" in top.reasons
    assert "tagged Kafka" in top.reasons
    assert "pushed in the last 6 months" in top.reasons
    assert "Go is 70% of the code" in matches[1].reasons


def test_api_uses_the_resume_github_profile(client: TestClient, seed_json: dict[str, Any]) -> None:
    client.app.state.http_transport = gh_transport([])  # type: ignore[attr-defined]
    client.post("/api/master-resumes", json={"name": "M", "structured_json": seed_json})
    aid = client.post(
        "/api/applications", json={"company": "Q", "role": "R", "archived_jd_markdown": DEMO_JD}
    ).json()["id"]
    res = client.get(f"/api/applications/{aid}/github-matches")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["username"] == "jrivera--stint-demo"
    assert body["matches"][0]["name"] == "ledger-stream"
    assert body["matches"][0]["languages"][0] == "Python"


def test_api_needs_a_job_description(client: TestClient, seed_json: dict[str, Any]) -> None:
    client.post("/api/master-resumes", json={"name": "M", "structured_json": seed_json})
    aid = client.post("/api/applications", json={"company": "Q", "role": "R"}).json()["id"]
    assert client.get(f"/api/applications/{aid}/github-matches").status_code == 422


def test_an_older_answer_beats_none_unless_a_fresh_one_was_asked_for(tmp_path: Any) -> None:
    settings = Settings(data_dir=tmp_path)
    name = "jrivera--stint-demo"
    fetch_repos(name, settings, transport=gh_transport([]), now=NOW)
    later = NOW + timedelta(days=3)

    def offline(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    for transport in (gh_transport([], rate_limited=True), httpx.MockTransport(offline)):
        repos, fetched_at, cached = fetch_repos(name, settings, transport=transport, now=later)
        assert cached and fetched_at == NOW and len(repos) == 3
        with pytest.raises(GitHubError):
            fetch_repos(name, settings, transport=transport, now=later, refresh=True)


def test_odd_answers_are_explained(tmp_path: Any) -> None:
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json=[{"name": "x"}]))
    with pytest.raises(GitHubError, match="unexpected"):
        fetch_repos("someone", Settings(data_dir=tmp_path), transport=transport)
    repo = Repo("n", "f", "u", None, [], None, 0, "2026-01-01T00:00:00", False, False)
    assert pushed_at(repo) == datetime(2026, 1, 1, tzinfo=UTC)


@pytest.mark.parametrize(
    ("username", "url"),
    [
        ("@jordan", "https://github.com/jordan"),
        ("github.com/jordan", "https://github.com/jordan/"),
        ("https://github.com/jordan", "https://github.com/jordan/repo"),
    ],
)
def test_the_username_is_found_however_it_was_typed(username: str, url: str) -> None:
    profile = Profile(network="GitHub", username=username, url=url)
    assert github_username_from_profiles([profile]) == "jordan"
