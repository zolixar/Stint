"""The engine has no sign-in, so it only answers requests addressed to this computer."""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_other_names_are_refused_for_every_method(client: TestClient) -> None:
    """A website can point its own name at 127.0.0.1. The browser still sends that name."""
    paths = ("/api/applications", "/api/system/health", "/docs", "/openapi.json", "/no-such-page")
    for path in paths:
        for method in ("GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"):
            res = client.request(method, path, headers={"Host": "evil.example:8000"})
            assert res.status_code == 403, (method, path)
    lookalikes = (
        "evil.example",
        "127.0.0.1.evil.example:8000",
        "localhost.evil.example:8000",
        "evil.example@127.0.0.1:8000",
        "0.0.0.0:8000",
        "[::1",
        "testserver",
        "",
    )
    for host in lookalikes:
        res = client.get("/api/applications", headers={"Host": host})
        assert res.status_code == 403, host
        assert res.json()["error"] == "forbidden_host"
        assert set(res.json()) == {"error", "message", "detail"}


def test_every_local_name_is_answered(client: TestClient) -> None:
    for host in ("127.0.0.1:8000", "localhost:8000", "LOCALHOST:8000", "[::1]:8000", "localhost"):
        res = client.get("/api/applications", headers={"Host": host})
        assert res.status_code == 200, host
