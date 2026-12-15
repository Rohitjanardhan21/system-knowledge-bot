"""Send real local-host telemetry to a CVIS backend from Windows, macOS, or Linux."""

from __future__ import annotations

import argparse
import ctypes
import getpass
import json
import logging
import os
import platform
import socket
import sys
import time
import uuid
from ctypes import wintypes
from pathlib import Path
from urllib.parse import urlsplit

import psutil
import requests
from dotenv import dotenv_values


ROOT = Path(__file__).resolve().parent
DEFAULT_BACKEND_URL = "http://127.0.0.1:8020"
POLL_INTERVAL_S = 5.0
DPAPI_UI_FORBIDDEN = 0x01
KEYRING_SERVICE = "CVIS host telemetry"

log = logging.getLogger("cvis.host_telemetry_agent")


class _DataBlob(ctypes.Structure):
    _fields_ = [
        ("cbData", wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_ubyte)),
    ]


def _blob(data: bytes) -> tuple[_DataBlob, object]:
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    return _DataBlob(len(data), buffer), buffer


def _protect(data: bytes) -> bytes:
    if os.name != "nt":
        raise RuntimeError("Windows DPAPI is required to store the device credential")

    source, source_buffer = _blob(data)
    protected = _DataBlob()
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    protect_data = crypt32.CryptProtectData
    protect_data.argtypes = [
        ctypes.POINTER(_DataBlob),
        wintypes.LPCWSTR,
        ctypes.POINTER(_DataBlob),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DataBlob),
    ]
    protect_data.restype = wintypes.BOOL
    if not protect_data(
        ctypes.byref(source),
        "CVIS host telemetry credential",
        None,
        None,
        None,
        DPAPI_UI_FORBIDDEN,
        ctypes.byref(protected),
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(protected.pbData, protected.cbData)
    finally:
        kernel32.LocalFree(protected.pbData)
        del source_buffer


def _unprotect(data: bytes) -> bytes:
    if os.name != "nt":
        raise RuntimeError("Windows DPAPI is required to read the device credential")

    source, source_buffer = _blob(data)
    plaintext = _DataBlob()
    description = wintypes.LPWSTR()
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    unprotect_data = crypt32.CryptUnprotectData
    unprotect_data.argtypes = [
        ctypes.POINTER(_DataBlob),
        ctypes.POINTER(wintypes.LPWSTR),
        ctypes.POINTER(_DataBlob),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DataBlob),
    ]
    unprotect_data.restype = wintypes.BOOL
    if not unprotect_data(
        ctypes.byref(source),
        ctypes.byref(description),
        None,
        None,
        None,
        DPAPI_UI_FORBIDDEN,
        ctypes.byref(plaintext),
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(plaintext.pbData, plaintext.cbData)
    finally:
        kernel32.LocalFree(plaintext.pbData)
        if description:
            kernel32.LocalFree(description)
        del source_buffer


def _app_data_dir() -> Path:
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA")
        if not base:
            raise RuntimeError("LOCALAPPDATA is not set")
        path = Path(base) / "CVIS"
    elif platform.system() == "Darwin":
        path = Path.home() / "Library" / "Application Support" / "CVIS"
    else:
        base = os.environ.get("XDG_DATA_HOME")
        path = (Path(base) if base else Path.home() / ".local" / "share") / "CVIS"
    path.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        path.chmod(0o700)
    return path


def _device_id(path: Path) -> str:
    id_path = path / "host-agent-id"
    if id_path.exists():
        device_id = id_path.read_text(encoding="ascii").strip()
        if not device_id:
            raise RuntimeError(f"Host-agent identity file is empty: {id_path}")
        return device_id

    device_id = f"host-agent-{uuid.uuid4().hex}"
    _write_private_file(id_path, device_id.encode("ascii"))
    return device_id


def _write_private_file(path: Path, contents: bytes) -> None:
    if os.name == "nt":
        path.write_bytes(contents)
        return

    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(descriptor, 0o600)
    with os.fdopen(descriptor, "wb") as file:
        file.write(contents)


def _backend_credentials() -> tuple[str, str]:
    file_values = dotenv_values(ROOT / ".env")
    username = os.environ.get("CVIS_ADMIN_USER") or file_values.get("CVIS_ADMIN_USER")
    password = os.environ.get("CVIS_ADMIN_PASS") or file_values.get("CVIS_ADMIN_PASS")
    if not username or not password:
        raise RuntimeError(
            "Set CVIS_ADMIN_USER and CVIS_ADMIN_PASS in the environment or repository .env "
            "to register this host once."
        )
    return username, password


def _register_device(base_url: str, device_id: str) -> str:
    username, password = _backend_credentials()
    session = requests.Session()
    login = session.post(
        f"{base_url}/auth/login",
        json={"username": username, "password": password},
        timeout=15,
    )
    login.raise_for_status()
    access_token = login.json().get("access_token")
    if not access_token:
        raise RuntimeError("Backend login succeeded without returning an access token")

    response = session.post(
        f"{base_url}/devices/register",
        headers={"Authorization": f"Bearer {access_token}"},
        json={
            "device_id": device_id,
            "device_name": socket.gethostname(),
            "os": platform.system(),
            "os_version": platform.version(),
            "hostname": socket.gethostname(),
            "capabilities": ["host-telemetry", "process-metrics"],
        },
        timeout=15,
    )
    response.raise_for_status()
    credential = response.json().get("credential")
    if not credential:
        raise RuntimeError("Device registration succeeded without returning a credential")
    return credential


def _pair_device(base_url: str, device_id: str, pairing_code: str) -> str:
    response = requests.post(
        f"{base_url}/devices/pair",
        json={
            "pairing_code": pairing_code,
            "device": {
                "device_id": device_id,
                "device_name": socket.gethostname(),
                "os": platform.system(),
                "os_version": platform.version(),
                "hostname": socket.gethostname(),
                "capabilities": ["host-telemetry", "process-metrics"],
            },
        },
        timeout=15,
    )
    response.raise_for_status()
    credential = response.json().get("credential")
    if not credential:
        raise RuntimeError("Device pairing succeeded without returning a credential")
    return credential


def _load_or_register_credential(
    base_url: str,
    device_id: str,
    path: Path,
    pairing_code: str | None = None,
) -> str:
    windows_credential_path = path / "host-agent-credential.dpapi"
    file_credential_path = path / "host-agent-credential.json"
    storage_path = path / "host-agent-credential-store"

    if os.name == "nt" and windows_credential_path.exists():
        value = json.loads(_unprotect(windows_credential_path.read_bytes()))
        if value.get("device_id") != device_id or not value.get("credential"):
            raise RuntimeError("Stored host device credential is invalid")
        return value["credential"]

    if file_credential_path.exists():
        value = json.loads(file_credential_path.read_text(encoding="utf-8"))
        if value.get("device_id") != device_id or not value.get("credential"):
            raise RuntimeError("Stored host device credential is invalid")
        if os.name != "nt" and file_credential_path.stat().st_mode & 0o077:
            raise RuntimeError(
                f"Host credential file permissions are too broad: {file_credential_path}"
            )
        return value["credential"]

    keyring, keyring_error = _available_keyring()
    if storage_path.exists() and storage_path.read_text(encoding="ascii").strip() == "keyring":
        if keyring is None:
            raise RuntimeError(
                "The host credential is stored in the OS keyring, but that keyring is "
                "unavailable. Restore the desktop keyring service before restarting the agent."
            )
        try:
            stored = keyring.get_password(KEYRING_SERVICE, device_id)
        except (OSError, RuntimeError, keyring_error) as exc:
            raise RuntimeError(f"Could not read the host credential from the OS keyring: {exc}") from exc
        if not stored:
            raise RuntimeError("The host credential is missing from the OS keyring")
        value = json.loads(stored)
        if value.get("device_id") != device_id or not value.get("credential"):
            raise RuntimeError("Stored host device credential is invalid")
        return value["credential"]

    credential = (
        _pair_device(base_url, device_id, pairing_code)
        if pairing_code
        else _register_device(base_url, device_id)
    )
    value = json.dumps({
        "device_id": device_id,
        "credential": credential,
    })

    if os.name == "nt":
        _write_private_file(
            windows_credential_path,
            _protect(value.encode("utf-8")),
        )
        return credential

    if keyring is not None:
        try:
            keyring.set_password(KEYRING_SERVICE, device_id, value)
            storage_path.write_text("keyring", encoding="ascii")
            return credential
        except (OSError, RuntimeError, keyring_error) as exc:
            log.warning(
                "OS keyring storage failed; using an owner-only credential file instead: %s",
                exc,
            )

    _write_private_file(file_credential_path, value.encode("utf-8"))
    storage_path.write_text("file", encoding="ascii")
    if keyring is None:
        log.warning(
            "No usable OS keyring was found; the device credential is stored in a "
            "0600 owner-only file at %s",
            file_credential_path,
        )
    return credential


def _available_keyring():
    if os.name == "nt":
        return None, RuntimeError
    try:
        import keyring
        from keyring.errors import KeyringError
    except ImportError:
        return None, RuntimeError

    try:
        if keyring.get_keyring().priority <= 0:
            return None, KeyringError
        return keyring, KeyringError
    except (RuntimeError, KeyringError):
        return None, KeyringError


def _process_summary() -> list[dict]:
    processes = []
    for process in psutil.process_iter(
        ["pid", "name", "cpu_percent", "memory_percent", "status"]
    ):
        try:
            info = process.info
            if info.get("status") == psutil.STATUS_ZOMBIE:
                continue
            processes.append({
                "pid": info.get("pid"),
                "name": (info.get("name") or "unknown")[:96],
                "cpu_percent": round(float(info.get("cpu_percent") or 0), 2),
                "memory_percent": round(float(info.get("memory_percent") or 0), 2),
                "status": info.get("status") or "unknown",
            })
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return sorted(
        processes,
        key=lambda item: (item["cpu_percent"], item["memory_percent"]),
        reverse=True,
    )[:10]


def _collect_metrics(
    previous_network: tuple[float, float, float] | None,
) -> tuple[dict, tuple[float, float, float]]:
    now = time.time()
    monotonic_now = time.monotonic()
    counters = psutil.net_io_counters()
    sent_rate = 0.0
    recv_rate = 0.0
    current_network = (
        monotonic_now,
        float(counters.bytes_sent),
        float(counters.bytes_recv),
    )
    if previous_network:
        elapsed = max(0.001, monotonic_now - previous_network[0])
        sent_rate = max(0.0, (counters.bytes_sent - previous_network[1]) / elapsed)
        recv_rate = max(0.0, (counters.bytes_recv - previous_network[2]) / elapsed)

    disk = psutil.disk_usage(_system_volume_path())
    memory = psutil.virtual_memory()
    cpu_percent = psutil.cpu_percent(interval=None)
    metrics = {
        "cpu_percent": round(float(cpu_percent), 2),
        "memory": round(float(memory.percent), 2),
        "disk_percent": round(float(disk.percent), 2),
        "network_sent_bytes_per_sec": round(sent_rate, 1),
        "network_recv_bytes_per_sec": round(recv_rate, 1),
        "health_score": round(
            max(
                0.0,
                100.0
                - max(0.0, cpu_percent - 70.0) * 0.35
                - max(0.0, memory.percent - 60.0) * 0.25,
            ),
            2,
        ),
        "collected_at": now,
        "source": f"{platform.system().lower()}_host",
    }
    return metrics, current_network


def _system_volume_path() -> str:
    if os.name == "nt":
        drive = os.environ.get("SystemDrive") or Path.cwd().drive
        if not drive:
            raise RuntimeError("Could not determine the Windows system volume")
        volume = f"{drive}\\"
    else:
        volume = os.path.abspath(os.sep)
    if not os.path.exists(volume):
        raise RuntimeError(f"System volume is not accessible: {volume}")
    return volume


def _normalize_backend_url(backend_url: str) -> str:
    base_url = backend_url.rstrip("/")
    parsed_url = urlsplit(base_url)
    if (
        parsed_url.scheme not in {"http", "https"}
        or not parsed_url.hostname
        or parsed_url.username
        or parsed_url.password
    ):
        raise ValueError("Backend URL must be an absolute HTTP or HTTPS URL without embedded credentials")
    if parsed_url.scheme == "http" and parsed_url.hostname not in {
        "localhost",
        "127.0.0.1",
        "::1",
    }:
        raise ValueError("Use HTTPS for remote backends; plain HTTP is allowed only on loopback")
    return base_url


def run(backend_url: str, pairing_code: str | None = None) -> None:
    base_url = _normalize_backend_url(backend_url)

    app_data = _app_data_dir()
    device_id = _device_id(app_data)
    credential = _load_or_register_credential(
        base_url,
        device_id,
        app_data,
        pairing_code,
    )
    headers = {"X-API-Key": credential}
    session = requests.Session()
    psutil.cpu_percent(interval=0.1)
    network_state = None

    log.info(
        "Sending %s host telemetry to %s as %s",
        platform.system(),
        base_url,
        socket.gethostname(),
    )
    while True:
        metrics, network_state = _collect_metrics(network_state)
        payload = {
            "device_id": device_id,
            "device_name": socket.gethostname(),
            "os": platform.system(),
            "os_version": platform.version(),
            "hostname": socket.gethostname(),
            "timestamp": metrics["collected_at"],
            "metrics": metrics,
            "processes": _process_summary(),
        }
        try:
            response = session.post(
                f"{base_url}/devices/{device_id}/metrics",
                headers=headers,
                json=payload,
                timeout=15,
            )
            response.raise_for_status()
            log.info(
                "Host telemetry accepted: CPU %.1f%%, memory %.1f%%, disk %.1f%%",
                metrics["cpu_percent"],
                metrics["memory"],
                metrics["disk_percent"],
            )
        except requests.RequestException as exc:
            log.error("Host telemetry upload failed: %s", exc)
        time.sleep(POLL_INTERVAL_S)


def main() -> int:
    parser = argparse.ArgumentParser(description="Send real host metrics to CVIS")
    parser.add_argument(
        "--backend-url",
        default=os.environ.get("CVIS_BACKEND_URL", DEFAULT_BACKEND_URL),
        help=f"CVIS backend base URL (default: {DEFAULT_BACKEND_URL})",
    )
    parser.add_argument(
        "--pair",
        action="store_true",
        help="Pair this computer to a personal workspace using a one-time code",
    )
    args = parser.parse_args()
    pairing_code = (
        getpass.getpass("CVIS one-time pairing code: ").strip()
        if args.pair
        else None
    )
    if args.pair and not pairing_code:
        log.error("A one-time pairing code is required")
        return 1
    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    try:
        run(args.backend_url, pairing_code)
    except KeyboardInterrupt:
        log.info("Host telemetry agent stopped")
        return 0
    except (OSError, RuntimeError, requests.RequestException, ValueError) as exc:
        log.error("Host telemetry agent could not start: %s", exc)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
