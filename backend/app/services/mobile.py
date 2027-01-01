"""The phone's way in: a separate HTTPS server with its own small API.

The main API has no sign-in because it only listens on this machine. Phones get a second
server instead of access to that one. It is off until you turn it on, serves only the
endpoints in ``app.mobile_app``, and wants a token for everything except pairing itself.

The certificate is self-signed. The pairing QR code carries its fingerprint, so the phone
accepts this exact certificate and nothing else: no certificate authority, no cloud relay,
and nobody else on the Wi-Fi can read the traffic or pose as this computer.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import ipaddress
import json
import logging
import platform
import secrets
import shutil
import socket
import subprocess
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import quote, urlencode

import uvicorn
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from app.config import Settings
from app.models import utcnow
from app.services.io import atomic_write_bytes, atomic_write_text

if TYPE_CHECKING:
    from fastapi import FastAPI

log = logging.getLogger("stint.mobile")

PAIRING_TTL = timedelta(minutes=10)
MAX_WRONG_CODES = 5
"""After this many the code on screen stops working and a new one has to be shown."""
CERT_LIFETIME = timedelta(days=3650)


def hash_secret(value: str) -> str:
    """Tokens and codes are 192+ random bits, so a plain hash is enough to store them."""
    return hashlib.sha256(value.encode()).hexdigest()


# --------------------------------------------------------------------------- identity


def _write_private(path: Path, data: bytes) -> None:
    atomic_write_bytes(path, data, mode=0o600)


@dataclass(frozen=True)
class Identity:
    cert_path: Path
    key_path: Path
    fingerprint: str
    """SHA-256 of the DER certificate, lowercase hex."""


def ensure_identity(folder: Path) -> Identity:
    """Load this machine's certificate, creating it the first time. Deleting the files makes
    a new one, and every phone then has to be paired again."""
    cert_path, key_path = folder / "cert.pem", folder / "key.pem"
    if not (cert_path.is_file() and key_path.is_file()):
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Stint")])
        now = utcnow()
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1))
            .not_valid_after(now + CERT_LIFETIME)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(key, hashes.SHA256())
        )
        _write_private(
            key_path,
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            ),
        )
        atomic_write_bytes(cert_path, cert.public_bytes(serialization.Encoding.PEM))
    cert = x509.load_pem_x509_certificate(cert_path.read_bytes())
    return Identity(cert_path, key_path, cert.fingerprint(hashes.SHA256()).hex())


# --------------------------------------------------------------------------- addresses


def _output(*command: str) -> str | None:
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=3, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() or None


def computer_name() -> str:
    name = _output("scutil", "--get", "ComputerName") if platform.system() == "Darwin" else None
    return name or socket.gethostname().removesuffix(".local")


def _lan_ips() -> list[str]:
    """Addresses on the local network, leaving out VPN tunnels a phone couldn't reach."""
    if platform.system() == "Darwin":
        interfaces = (_output("ipconfig", "getiflist") or "").split()
        return [ip for i in interfaces if (ip := _output("ipconfig", "getifaddr", i))]
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))  # picks a route; UDP connect sends nothing
            return [str(probe.getsockname()[0])]
        except OSError:
            return []


def reachable_hosts(bind_host: str) -> list[str]:
    """Where a phone can find this machine. The ``.local`` name comes first because it
    survives the router handing out a new IP address."""
    try:
        address = ipaddress.ip_address(bind_host)
    except ValueError:
        return [bind_host]
    if not address.is_unspecified:
        return [bind_host]
    hosts = _lan_ips()
    if platform.system() == "Darwin" and (name := _output("scutil", "--get", "LocalHostName")):
        hosts.insert(0, f"{name}.local")
    return hosts


# --------------------------------------------------------------------------- pairing


@dataclass(frozen=True)
class Pairing:
    link: str
    expires_at: datetime


class Pairings:
    """One pairing code at a time, used once. Kept in memory, so a restart cancels it."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._current: tuple[str, datetime] | None = None
        self._wrong = 0

    def issue(self) -> tuple[str, datetime]:
        code = secrets.token_urlsafe(24)
        expires_at = utcnow() + PAIRING_TTL
        with self._lock:
            self._current = (hash_secret(code), expires_at)
            self._wrong = 0
        return code, expires_at

    def redeem(self, code: str) -> bool:
        digest = hash_secret(code)
        with self._lock:
            if self._current is None:
                return False
            expected, expires_at = self._current
            if utcnow() >= expires_at:
                self._current = None
                return False
            if not secrets.compare_digest(expected, digest):
                self._wrong += 1
                if self._wrong >= MAX_WRONG_CODES:
                    self._current = None
                return False
            self._current = None
            return True

    def cancel(self) -> None:
        with self._lock:
            self._current = None


# --------------------------------------------------------------------------- server


class _EmbeddedServer(uvicorn.Server):
    """Runs beside the main server, which keeps handling Ctrl-C."""

    @contextlib.contextmanager
    def capture_signals(self) -> Iterator[None]:
        yield


class MobileServer:
    """Starts and stops the phone server and remembers whether you turned it on."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._switch = settings.mobile_dir / "settings.json"
        self._server: _EmbeddedServer | None = None
        self._task: asyncio.Task[None] | None = None
        self._identity: Identity | None = None
        self._bonjour: subprocess.Popen[bytes] | None = None
        self._lock = asyncio.Lock()
        self.pairings = Pairings()
        self.port = settings.mobile_port
        self.error: str | None = None

    @property
    def enabled(self) -> bool:
        try:
            return json.loads(self._switch.read_text("utf-8")).get("enabled") is True
        except (OSError, ValueError, AttributeError):
            return False

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def set_enabled(self, app: FastAPI, enabled: bool) -> None:
        async with self._lock:
            self._switch.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            atomic_write_text(self._switch, json.dumps({"enabled": enabled}), mode=0o600)
            if enabled:
                await self._start_locked(app)
            else:
                await self._stop_locked()

    async def start(self, app: FastAPI) -> None:
        async with self._lock:
            await self._start_locked(app)

    async def _start_locked(self, app: FastAPI) -> None:
        if self.running:
            return
        self.error = None
        host, port = self._settings.mobile_host, self._settings.mobile_port
        try:
            identity = ensure_identity(self._settings.mobile_dir)
        except (OSError, ValueError) as exc:
            self.error = f"Couldn't load or create the phone TLS certificate: {exc}"
            log.error(self.error)
            return

        family = socket.AF_INET
        with contextlib.suppress(ValueError):
            if ipaddress.ip_address(host).version == 6:
                family = socket.AF_INET6

        # Bind here rather than in uvicorn, which exits the whole process when it can't.
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
        except OSError as exc:
            sock.close()
            self.error = (
                f"Couldn't open port {port} on {host} for phones: {exc}. Close whatever is "
                "using it or set STINT_MOBILE_PORT to another port."
            )
            log.error(self.error)
            return
        self.port = sock.getsockname()[1]
        server = _EmbeddedServer(
            uvicorn.Config(
                app,
                ssl_certfile=str(identity.cert_path),
                ssl_keyfile=str(identity.key_path),
                lifespan="off",
                log_config=None,
                access_log=False,
                server_header=False,
                timeout_graceful_shutdown=2,
            )
        )
        self._server = server
        self._identity = identity
        self._task = asyncio.create_task(server.serve(sockets=[sock]))
        while not server.started and not self._task.done():
            await asyncio.sleep(0.01)
        if self._task.done():
            sock.close()
            exc_info = self._task.exception() if not self._task.cancelled() else "cancelled"
            self._server = self._task = self._identity = None
            self.error = f"The phone server stopped while starting: {exc_info}"
            log.error(self.error)
            return
        self._start_bonjour(host, self.port, identity.fingerprint)

    def _start_bonjour(self, bind_host: str, port: int, fingerprint: str) -> None:
        """Advertise ``_stint._tcp`` on macOS LAN so already-paired iPhones can rediscover
        a new IP after DHCP changes without re-pairing (still pinned to the full cert)."""
        self._stop_bonjour()
        if platform.system() != "Darwin":
            return
        with contextlib.suppress(ValueError):
            if ipaddress.ip_address(bind_host).is_loopback:
                return
        dns_sd = shutil.which("dns-sd")
        if not dns_sd:
            return
        try:
            self._bonjour = subprocess.Popen(
                [
                    dns_sd,
                    "-R",
                    computer_name(),
                    "_stint._tcp",
                    "local",
                    str(port),
                    f"fp={fingerprint[:16]}",
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError:
            self._bonjour = None

    def _stop_bonjour(self) -> None:
        proc, self._bonjour = self._bonjour, None
        if proc is None:
            return
        # Whatever happens to it, the phone server still has to stop.
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)

    async def stop(self) -> None:
        async with self._lock:
            await self._stop_locked()

    async def _stop_locked(self) -> None:
        self._stop_bonjour()
        self.pairings.cancel()
        self.error = None
        server, task = self._server, self._task
        self._server = self._task = self._identity = None
        if server is not None and task is not None:
            server.should_exit = True
            await asyncio.wait({task})  # however it ended: how it failed no longer matters
            if not task.cancelled() and (exc := task.exception()):
                log.warning("the phone server stopped with an error: %s", exc)

    def hosts(self) -> list[str]:
        return reachable_hosts(self._settings.mobile_host)

    async def new_pairing(self) -> Pairing:
        """Under the same lock as stopping, so no code outlives the server it was made for."""
        async with self._lock:
            if not self.running:
                raise RuntimeError("Turn on phone access first.")
            return await asyncio.to_thread(self._new_pairing)

    def _new_pairing(self) -> Pairing:
        # Pin to the exact certificate currently loaded by the running TLS listener.
        identity = self._identity or ensure_identity(self._settings.mobile_dir)
        hosts = self.hosts()
        if not hosts:
            raise RuntimeError(
                "No local network address was found for this Mac. Connect to Wi-Fi and try again."
            )
        code, expires_at = self.pairings.issue()
        query = urlencode(
            {
                "v": "1",
                "name": computer_name(),
                "host": hosts,
                "port": self.port,
                "fp": identity.fingerprint,
                "code": code,
            },
            doseq=True,
            quote_via=quote,
        )
        return Pairing(link=f"stint://pair?{query}", expires_at=expires_at)
