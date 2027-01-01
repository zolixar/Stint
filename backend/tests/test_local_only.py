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


def test_origins_are_read_strictly(client: TestClient) -> None:
    def post(origin: str) -> int:
        body = {"company": "A", "role": "B"}
        res = client.post("/api/applications", json=body, headers={"Origin": origin})
        return res.status_code

    for origin in ("http://127.0.0.1:3000", "http://localhost:3000", "tauri://localhost"):
        assert post(origin) == 201, origin
    for origin in ("http://[::1", "tauri://evil.example", "ftp://localhost", "https://a.example"):
        assert post(origin) == 403, origin


def test_another_origin_cannot_read_without_fetch_metadata(client: TestClient) -> None:
    """Older browsers send no Sec-Fetch-Site, but still name the page that asks."""
    for origin in ("https://evil.example", "null"):
        for method in ("GET", "HEAD", "OPTIONS"):
            res = client.request(method, "/api/applications", headers={"Origin": origin})
            assert res.status_code == 403, (method, origin)
        assert client.get("/docs", headers={"Origin": origin}).status_code == 200
    local = {"Origin": "http://127.0.0.1:3000"}
    assert client.get("/api/applications", headers=local).status_code == 200


def test_other_sites_cannot_make_the_browser_read_either(client: TestClient) -> None:
    elsewhere = {"Sec-Fetch-Site": "cross-site"}
    for path in ("/api/applications", "/api/applications/1/brief.pdf", "/openapi.json"):
        assert client.get(path, headers=elsewhere).status_code == 403, path
    # Signing in to a mailbox ends with the provider sending the browser back here.
    back = client.get("/api/email/oauth/callback", headers=elsewhere)
    assert back.status_code == 200 and "expired" in back.text
    assert client.get("/docs", headers=elsewhere).status_code == 200
    for site in ("same-origin", "same-site", "none"):
        res = client.get("/api/applications", headers={"Sec-Fetch-Site": site})
        assert res.status_code == 200, site
