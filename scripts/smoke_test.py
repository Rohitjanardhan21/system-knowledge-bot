"""Small post-deploy smoke check for the CVIS backend and frontend."""

import argparse
import json
import sys
import urllib.error
import urllib.request


def _get(url: str, api_key: str | None = None) -> tuple[int, str]:
    request = urllib.request.Request(url)
    if api_key:
        request.add_header("X-API-Key", api_key)
    with urllib.request.urlopen(request, timeout=15) as response:
        return response.status, response.read().decode("utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1")
    parser.add_argument("--backend-url", default="http://127.0.0.1:8020")
    parser.add_argument("--api-key", default="")
    args = parser.parse_args()

    checks = []
    try:
        status, body = _get(f"{args.backend_url.rstrip('/')}/health")
        payload = json.loads(body)
        checks.append((
            "backend health",
            status == 200 and payload.get("status") == "ok",
            payload,
        ))

        if args.api_key:
            status, body = _get(
                f"{args.backend_url.rstrip('/')}/ml/status",
                args.api_key,
            )
            payload = json.loads(body)
            checks.append(("ML status", status == 200 and bool(payload), payload))

        status, body = _get(f"{args.base_url.rstrip('/')}/")
        checks.append((
            "frontend",
            status == 200 and "<html" in body.lower(),
            {"status": status},
        ))
    except (urllib.error.URLError, urllib.error.HTTPError, json.JSONDecodeError, TimeoutError) as exc:
        print(f"Smoke check failed: {exc}", file=sys.stderr)
        return 1

    failed = False
    for name, passed, details in checks:
        state = "PASS" if passed else "FAIL"
        print(f"{state} {name}")
        if not passed:
            print(json.dumps(details, indent=2))
            failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
