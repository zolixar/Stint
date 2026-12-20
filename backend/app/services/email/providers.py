"""Gmail and Outlook, read-only, through OAuth 2.0 for installed apps (PKCE + loopback).

Scopes are the narrowest read-only ones each provider offers. Stint never sends, deletes,
labels or marks mail as read.
"""

from __future__ import annotations

import base64
import hashlib
import html
import json
import re
import secrets
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlencode

import httpx

from app.config import Settings
from app.services.email.classify import MailMessage
from app.services.email.tokens import TokenStore, TokenStoreError

ProviderName = Literal["gmail", "outlook"]
MAX_MESSAGES = 200
OAUTH_TTL_S = 600.0


class MailError(RuntimeError):
    pass


class NotConfigured(MailError):
    pass


class NotConnected(MailError):
    pass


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


def pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(64)[:96]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=")
    return verifier, challenge.decode()


def authorize_url(
    provider: ProviderName, settings: Settings, redirect_uri: str, pending: dict[str, PendingAuth]
) -> str:
    client_id, _ = client_credentials(provider, settings)
    spec = SPECS[provider]
    verifier, challenge = pkce_pair()
    state = secrets.token_urlsafe(24)
    # Drop abandoned attempts after ten minutes.
    for key in [k for k, v in pending.items() if time.monotonic() - v.created > OAUTH_TTL_S]:
        pending.pop(key, None)
    pending[state] = PendingAuth(provider, verifier, redirect_uri)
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
) -> dict[str, Any]:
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
        if self.record.get("account") and self.store.load(self.provider) is not None:
            try:
                self.store.save(self.provider, self.record)
            except TokenStoreError as exc:
                raise MailError(str(exc)) from exc
        return str(tokens["access_token"])

    def _get(
        self, url: str, params: dict[str, Any] | None = None, headers: dict[str, str] | None = None
    ) -> dict[str, Any]:
        client = self._http()
        for attempt in range(2):
            token = self._access_token(force_refresh=attempt == 1)
            try:
                res = client.get(
                    url,
                    params=params,
                    headers={"Authorization": f"Bearer {token}", **(headers or {})},
                )
            except httpx.HTTPError as exc:
                raise MailError(f"Couldn't reach {self.provider}: {exc}") from exc
            if res.status_code == 401 and attempt == 0 and self.record.get("refresh_token"):
                continue
            if res.status_code == 401:
                raise NotConnected(f"{self.provider} access was revoked; connect it again.")
            if res.is_error:
                raise MailError(f"{self.provider} returned {res.status_code}: {res.text[:200]}")
            try:
                data: dict[str, Any] = res.json()
            except json.JSONDecodeError as exc:
                raise MailError(f"{self.provider} returned non-JSON data.") from exc
            return data
        raise NotConnected(f"{self.provider} access was revoked; connect it again.")

    def account(self) -> str:
        try:
            if self.provider == "gmail":
                return str(
                    self._get("https://gmail.googleapis.com/gmail/v1/users/me/profile")[
                        "emailAddress"
                    ]
                )
            me = self._get(
                "https://graph.microsoft.com/v1.0/me", {"$select": "mail,userPrincipalName"}
            )
            return str(me.get("mail") or me.get("userPrincipalName"))
        finally:
            self.close()

    def messages(
        self, since: datetime, *, skip_ids: set[str] | None = None
    ) -> Iterator[MailMessage]:
        self.skipped = 0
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
        while len(ids) < MAX_MESSAGES:
            params: dict[str, Any] = {"q": query, "maxResults": 100}
            if page:
                params["pageToken"] = page
            data = self._get(base, params)
            ids += [m["id"] for m in data.get("messages", [])]
            page = data.get("nextPageToken")
            if not page:
                break
        for mid in ids[:MAX_MESSAGES]:
            if skip_ids and mid in skip_ids:
                self.skipped += 1
                continue
            msg = self._get(f"{base}/{mid}", {"format": "full"})
            headers = {
                h["name"].lower(): h["value"] for h in msg.get("payload", {}).get("headers", [])
            }
            received = datetime.fromtimestamp(int(msg.get("internalDate", "0")) / 1000, UTC)
            yield MailMessage(
                provider_message_id=mid,
                sender=headers.get("from", ""),
                reply_to=headers.get("reply-to", ""),
                subject=headers.get("subject", ""),
                body=self._gmail_text(msg.get("payload", {})) or msg.get("snippet", ""),
                received_at=received,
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
        url: str | None = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages"
        params: dict[str, Any] | None = {
            "$select": "id,subject,from,replyTo,receivedDateTime,body",
            "$filter": f"receivedDateTime ge {since_utc.strftime('%Y-%m-%dT%H:%M:%SZ')}",
            "$orderby": "receivedDateTime desc",
            "$top": 50,
        }
        seen = 0
        while url and seen < MAX_MESSAGES:
            data = self._get(url, params, {"Prefer": 'outlook.body-content-type="text"'})
            for m in data.get("value", []):
                seen += 1
                mid = m.get("id")
                if not mid:
                    continue
                if skip_ids and mid in skip_ids:
                    self.skipped += 1
                    continue
                sender = (m.get("from") or {}).get("emailAddress") or {}
                name = sender.get("name") or ""
                addr = sender.get("address") or ""
                sender_line = f"{name} <{addr}>".strip() if addr else name
                reply_entries = m.get("replyTo") or []
                reply_addr = (
                    ((reply_entries[0] or {}).get("emailAddress") or {}).get("address") or ""
                    if reply_entries
                    else ""
                )
                body_obj = m.get("body") or {}
                raw_body = body_obj.get("content") or ""
                if str(body_obj.get("contentType", "")).lower() == "html":
                    raw_body = _strip_html(raw_body)
                yield MailMessage(
                    provider_message_id=mid,
                    sender=sender_line,
                    reply_to=reply_addr,
                    subject=m.get("subject") or "",
                    body=raw_body,
                    received_at=datetime.fromisoformat(
                        m["receivedDateTime"].replace("Z", "+00:00")
                    ),
                )
            url, params = data.get("@odata.nextLink"), None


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
        raise NotConnected(f"{provider} isn't connected.")
    return Mailbox(provider, settings, store, transport, record)


def default_since(days: int) -> datetime:
    return datetime.now(UTC) - timedelta(days=days)
