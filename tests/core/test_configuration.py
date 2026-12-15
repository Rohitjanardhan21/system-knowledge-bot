import backend.core.configuration as configuration


def test_production_configuration_accepts_strong_values(monkeypatch):
    monkeypatch.setenv("ENV", "production")
    monkeypatch.setenv("JWT_SECRET", "a" * 32)
    monkeypatch.setenv("CVIS_API_KEY", "b" * 16)
    monkeypatch.setenv("CVIS_ADMIN_USER", "operator")
    monkeypatch.setenv("CVIS_ADMIN_PASS", "c" * 12)
    monkeypatch.setenv("ALLOWED_ORIGIN", "https://cvis.example.com")

    assert configuration.validate_runtime_configuration(
        require_personal_accounts=False,
    ) == []


def test_production_configuration_reports_weak_values(monkeypatch):
    monkeypatch.setenv("ENV", "prod")
    monkeypatch.setenv("JWT_SECRET", "short")
    monkeypatch.setenv("CVIS_API_KEY", "short")
    monkeypatch.setenv("CVIS_ADMIN_USER", "")
    monkeypatch.setenv("CVIS_ADMIN_PASS", "short")
    monkeypatch.setenv("ALLOWED_ORIGIN", "*")

    issues = configuration.validate_runtime_configuration(
        require_personal_accounts=False,
    )

    assert {issue.name for issue in issues} == {
        "JWT_SECRET",
        "CVIS_API_KEY",
        "CVIS_ADMIN_USER",
        "CVIS_ADMIN_PASS",
        "ALLOWED_ORIGIN",
    }
