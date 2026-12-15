import os
from dataclasses import dataclass
from typing import Iterable


PRODUCTION_MODES = {"prod", "production"}


@dataclass(frozen=True)
class ConfigurationIssue:
    name: str
    message: str


def _read_secret(name: str) -> str:
    from backend.core.auth.auth import _read_secret

    return _read_secret(name)


def validate_runtime_configuration(
    *,
    require_personal_accounts: bool | None = None,
) -> list[ConfigurationIssue]:
    mode = os.environ.get("ENV", "").strip().lower()
    if mode not in PRODUCTION_MODES:
        return []

    issues: list[ConfigurationIssue] = []

    jwt_secret = _read_secret("JWT_SECRET")
    if len(jwt_secret) < 32:
        issues.append(ConfigurationIssue(
            "JWT_SECRET",
            "JWT_SECRET must contain at least 32 characters in production",
        ))

    api_key = _read_secret("CVIS_API_KEY")
    if len(api_key) < 16:
        issues.append(ConfigurationIssue(
            "CVIS_API_KEY",
            "CVIS_API_KEY must contain at least 16 characters in production",
        ))

    admin_user = _read_secret("CVIS_ADMIN_USER").strip()
    admin_password = _read_secret("CVIS_ADMIN_PASS")
    if not admin_user:
        issues.append(ConfigurationIssue(
            "CVIS_ADMIN_USER",
            "CVIS_ADMIN_USER must be configured in production",
        ))
    if len(admin_password) < 12:
        issues.append(ConfigurationIssue(
            "CVIS_ADMIN_PASS",
            "CVIS_ADMIN_PASS must contain at least 12 characters in production",
        ))

    allowed_origin = os.environ.get("ALLOWED_ORIGIN", "").strip()
    if allowed_origin == "*":
        issues.append(ConfigurationIssue(
            "ALLOWED_ORIGIN",
            "ALLOWED_ORIGIN must not be wildcard '*' in production",
        ))

    if require_personal_accounts is None:
        require_personal_accounts = bool(
            os.environ.get("PUBLIC_BASE_URL", "").strip()
            or os.environ.get("RESEND_API_KEY", "").strip()
        )
    if require_personal_accounts:
        public_base_url = os.environ.get("PUBLIC_BASE_URL", "").strip()
        resend_api_key = _read_secret("RESEND_API_KEY")
        if not public_base_url.startswith("https://"):
            issues.append(ConfigurationIssue(
                "PUBLIC_BASE_URL",
                "PUBLIC_BASE_URL must be an HTTPS URL for personal accounts",
            ))
        if not resend_api_key:
            issues.append(ConfigurationIssue(
                "RESEND_API_KEY",
                "RESEND_API_KEY must be configured for personal accounts",
            ))

    return issues


def require_valid_runtime_configuration() -> None:
    issues = validate_runtime_configuration()
    if not issues:
        return
    details = "; ".join(
        f"{issue.name}: {issue.message}"
        for issue in issues
    )
    raise RuntimeError(f"Invalid production configuration: {details}")
