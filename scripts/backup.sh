#!/usr/bin/env bash
# CVIS v9 — Backup & Restore
# Usage:
#   bash scripts/backup.sh backup
#   bash scripts/backup.sh restore 20240115T143022
#   bash scripts/backup.sh list
#   bash scripts/backup.sh verify 20240115T143022
#   bash scripts/backup.sh cron-install
#
# Optional S3: BACKUP_S3_BUCKET=s3://mybucket/cvis bash scripts/backup.sh backup
set -euo pipefail
cd "$(dirname "$0")/.."
SCRIPT_ROOT="$(pwd)"

RED='\033[0;31m'; GRN='\033[0;32m'; YLW='\033[0;33m'; BLU='\033[0;34m'; NC='\033[0m'
info() { echo -e "${BLU}[$(date +%H:%M:%S)]${NC}  $*"; }
ok()   { echo -e "${GRN}  ✓${NC}  $*"; }
warn() { echo -e "${YLW}  ⚠${NC}  $*"; }
die()  { echo -e "${RED}  ✗  FATAL:${NC} $*"; exit 1; }

require_age_encryption() {
    local environment="${1:-}"
    if [[ "$environment" == "production" || "$environment" == "prod" ]]; then
        [[ -n "$AGE_RECIPIENT" ]] || die "Set BACKUP_AGE_RECIPIENT for encrypted production backups"
    fi
    if [[ -n "$AGE_RECIPIENT" ]]; then
        command -v age >/dev/null 2>&1 || die "Install age to encrypt backup files"
    fi
}

encrypt_file() {
    local file="$1"
    [[ -n "$AGE_RECIPIENT" ]] || return 0
    if ! age -r "$AGE_RECIPIENT" -o "$file.age" "$file"; then
        rm -f "$file" "$file.age"
        die "Could not encrypt $file"
    fi
    if ! chmod 600 "$file.age"; then
        rm -f "$file" "$file.age"
        die "Could not restrict encrypted file permissions"
    fi
    rm -f "$file"
}

decrypt_archive() {
    local archive="$1"
    local destination="$2"
    if [[ "$archive" == *.age ]]; then
        [[ -n "$AGE_IDENTITY" && -f "$AGE_IDENTITY" ]] \
            || die "Set BACKUP_AGE_IDENTITY to the private age identity file"
        command -v age >/dev/null 2>&1 || die "Install age to decrypt backup files"
        age -d -i "$AGE_IDENTITY" -o "$destination" "$archive" \
            || die "Could not decrypt backup archive"
        echo "$destination"
    else
        echo "$archive"
    fi
}

validate_archive() {
    "$PYTHON_BIN" - "$1" <<'PY'
import pathlib
import re
import sys
import tarfile

with tarfile.open(sys.argv[1], "r:gz") as archive:
    for member in archive:
        path = pathlib.PurePosixPath(member.name)
        if (
            path.is_absolute()
            or ".." in path.parts
            or (path.parts and re.match(r"^[A-Za-z]:", path.parts[0]))
            or member.issym()
            or member.islnk()
            or member.isdev()
            or not (member.isfile() or member.isdir())
        ):
            raise SystemExit(f"Unsafe archive member: {member.name}")
PY
}

BACKUP_DIR="${BACKUP_DIR:-./backups}"
S3_BUCKET="${BACKUP_S3_BUCKET:-}"
RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-30}"
AGE_RECIPIENT="${BACKUP_AGE_RECIPIENT:-}"
AGE_IDENTITY="${BACKUP_AGE_IDENTITY:-}"
PYTHON_BIN="${PYTHON_BIN:-$(command -v python3 || command -v python || true)}"
TS=$(date -u +%Y%m%dT%H%M%S)
umask 077
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
chmod 700 "$BACKUP_DIR"

cmd_backup() {
    SNAP_DIR="$BACKUP_DIR/$TS"; mkdir -p "$SNAP_DIR"
    BACKUP_SUCCESS=false
    backup_cleanup() {
        if [[ "$BACKUP_SUCCESS" != "true" ]]; then
            rm -rf "$SNAP_DIR"
            [[ -z "${ARCHIVE:-}" ]] || rm -f "$ARCHIVE" "${ARCHIVE}.age"
        fi
    }
    trap backup_cleanup EXIT
    info "Creating snapshot: $TS"

    BACKEND_C=$(docker compose ps -q backend 2>/dev/null | head -1)
    [[ -n "$BACKEND_C" ]] || die "Backend container is unavailable; refusing to create an incomplete snapshot"
    [[ -n "$PYTHON_BIN" ]] || die "Python is required for database backup verification"
    APP_ENV=$(docker exec "$BACKEND_C" python -c \
        "import os; print(os.environ.get('ENV', '').lower())")
    require_age_encryption "$APP_ENV"

    # 1. Model versions and application data from the Docker volumes.
    if [[ -n "$BACKEND_C" ]] && docker cp "$BACKEND_C:/app/model_versions" "$SNAP_DIR/model_versions" 2>/dev/null; then
        tar czf "$SNAP_DIR/model_versions.tar.gz" -C "$SNAP_DIR" model_versions
        rm -rf "$SNAP_DIR/model_versions"
        ok "Model versions saved from backend volume"
    elif [[ -d model_versions ]]; then
        tar czf "$SNAP_DIR/model_versions.tar.gz" model_versions/
        ok "Model versions saved from local directory"
    else
        warn "No model versions yet"; touch "$SNAP_DIR/model_versions.EMPTY"
    fi
    SQLITE_BACKED=false
    POSTGRES_BACKED=false
    DB_PATH=$(docker exec "$BACKEND_C" python -c \
        "from backend.core.storage.db import DB_PATH; print(DB_PATH)")
    DB_TEMP_PATH="/tmp/cvis-backup-${TS}.sqlite"
    docker cp "$SCRIPT_ROOT/scripts/sqlite_backup.py" \
        "$BACKEND_C:/tmp/cvis_sqlite_backup.py"
    docker exec "$BACKEND_C" python /tmp/cvis_sqlite_backup.py \
        backup "$DB_PATH" "$DB_TEMP_PATH"
    mkdir -p "$SNAP_DIR/data"
    docker cp "$BACKEND_C:$DB_TEMP_PATH" "$SNAP_DIR/data/cvis.db"
    "$PYTHON_BIN" "$SCRIPT_ROOT/scripts/sqlite_backup.py" \
        verify "$SNAP_DIR/data/cvis.db"
    docker exec "$BACKEND_C" rm -f "$DB_TEMP_PATH" /tmp/cvis_sqlite_backup.py
    SQLITE_BACKED=true
    ok "Consistent SQLite application database saved and verified"

    POSTGRES_URL=$(docker exec "$BACKEND_C" python -c \
        "import os; print(os.environ.get('CVIS_DATABASE_URL', ''))")
    if [[ -n "$POSTGRES_URL" ]]; then
        CVIS_DATABASE_URL="$POSTGRES_URL" "$PYTHON_BIN" \
            "$SCRIPT_ROOT/scripts/postgres_backup.py" backup \
            "$SNAP_DIR/accounts.pg.dump"
        POSTGRES_BACKED=true
        ok "PostgreSQL account database saved and verified"
    else
        [[ "$APP_ENV" != "production" && "$APP_ENV" != "prod" ]] \
            || die "Production backup requires CVIS_DATABASE_URL"
        warn "No PostgreSQL account database configured"
    fi

    # 2. Redis RDB snapshot
    REDIS_OK=false
    if docker compose exec -T redis redis-cli ping &>/dev/null 2>&1; then
        docker compose exec -T redis redis-cli BGSAVE >/dev/null
        REDIS_RDB_READY=false
        for _ in $(seq 1 120); do
            PERSISTENCE_INFO=$(docker compose exec -T redis redis-cli INFO persistence)
            if echo "$PERSISTENCE_INFO" | grep -qx 'rdb_bgsave_in_progress:0' \
                && echo "$PERSISTENCE_INFO" | grep -qx 'rdb_last_bgsave_status:ok'; then
                REDIS_RDB_READY=true
                break
            fi
            sleep 1
        done
        [[ "$REDIS_RDB_READY" == "true" ]] || die "Redis RDB snapshot did not complete successfully"
        REDIS_C=$(docker compose ps -q redis 2>/dev/null | head -1)
        if [[ -n "$REDIS_C" ]]; then
            if docker cp "${REDIS_C}:/data/dump.rdb" "$SNAP_DIR/redis.rdb" 2>/dev/null; then
                REDIS_OK=true
            else
                die "Redis RDB snapshot could not be copied"
            fi
        fi
        [[ "$REDIS_OK" == "true" ]] && ok "Redis RDB snapshot saved"
    else
        [[ "$APP_ENV" != "production" && "$APP_ENV" != "prod" ]] \
            || die "Redis is unavailable; refusing an incomplete production snapshot"
        warn "Redis not running — skipping"
    fi

    # 3. Ask backend to flush a model version save
    API="${CVIS_API_URL:-http://127.0.0.1:8020}"
    API_KEY="${CVIS_API_KEY:-$(grep '^CVIS_API_KEY=' .env 2>/dev/null | cut -d= -f2-)}"
    SAVE_RESP=$(curl -sf -X POST -H "X-API-Key: $API_KEY" \
        -H "Content-Type: application/json" \
        -d "{\"model_name\":\"ensemble\",\"description\":\"backup $TS\",\"tag\":\"backup\"}" \
        "$API/models/save" 2>/dev/null || echo "{}")
    echo "$SAVE_RESP" | grep -q '"saved":true' \
        && { ok "Live model saved"; echo "$SAVE_RESP" > "$SNAP_DIR/saved_version.json"; } \
        || warn "Backend offline — using on-disk files only"

    # 4. Config digest (no secrets)
    if [[ -f .env ]]; then
        sha256sum .env | awk '{print $1}' > "$SNAP_DIR/env.sha256"
        grep -vE '(PASSWORD|SECRET|KEY|PASS)' .env > "$SNAP_DIR/env.public" || true
        ok ".env digest saved (secrets excluded)"
    fi

    # 5. Manifest
    cat > "$SNAP_DIR/manifest.json" << MEOF
{"timestamp":"$TS","hostname":"$(hostname)","sqlite_backed":$SQLITE_BACKED,"postgres_backed":$POSTGRES_BACKED,"redis_backed":$REDIS_OK,"created_at":"$(date -u +%Y-%m-%dT%H:%M:%SZ)"}
MEOF
    docker compose images --format json > "$SNAP_DIR/images.json" 2>/dev/null || true

    # 6. Compress
    ARCHIVE="$BACKUP_DIR/cvis-backup-${TS}.tar.gz"
    tar czf "$ARCHIVE" -C "$BACKUP_DIR" "$TS/"; rm -rf "$SNAP_DIR"
    encrypt_file "$ARCHIVE"
    if [[ -n "$AGE_RECIPIENT" ]]; then
        ARCHIVE="${ARCHIVE}.age"
    fi
    BACKUP_SUCCESS=true
    ok "Archive: $ARCHIVE ($(du -sh "$ARCHIVE" | cut -f1))"

    # 7. Optional S3 upload
    if [[ -n "$S3_BUCKET" ]]; then
        aws s3 cp "$ARCHIVE" "$S3_BUCKET/$(basename "$ARCHIVE")" \
            --sse AES256 \
            && ok "Uploaded with S3 server-side encryption: $S3_BUCKET" \
            || die "S3 upload failed"
    fi

    # 8. Prune old backups
    OLD=$(find "$BACKUP_DIR" -name "cvis-backup-*.tar.gz*" -mtime "+$RETAIN_DAYS" 2>/dev/null | wc -l)
    [[ $OLD -gt 0 ]] && {
        find "$BACKUP_DIR" -name "cvis-backup-*.tar.gz*" -mtime "+$RETAIN_DAYS" -delete
        ok "Pruned $OLD backup(s) older than ${RETAIN_DAYS}d"
    }
    ok "Backup complete"
}

cmd_restore() {
    TS_ARG="${2:-}"; [[ -z "$TS_ARG" ]] && die "Usage: $0 restore <TIMESTAMP>"
    [[ "$TS_ARG" =~ ^[0-9]{8}T[0-9]{6}$ ]] || die "Invalid backup timestamp"
    [[ -n "$PYTHON_BIN" ]] || die "Python is required to validate and restore backups"
    ARCHIVE=$(find "$BACKUP_DIR" -name "cvis-backup-${TS_ARG}.tar.gz.age" -print -quit)
    [[ -n "$ARCHIVE" ]] || ARCHIVE=$(find "$BACKUP_DIR" -name "cvis-backup-${TS_ARG}.tar.gz" -print -quit)
    [[ -z "$ARCHIVE" ]] && die "Not found: $TS_ARG"
    warn "This overwrites application data and model_versions."
    read -rp "  Continue? [y/N] " ans; [[ "${ans,,}" != "y" ]] && exit 0

    TMP=$(mktemp -d); trap "rm -rf $TMP" EXIT
    RESTORE_ARCHIVE=$(decrypt_archive "$ARCHIVE" "$TMP/restore.tar.gz")
    tar tzf "$RESTORE_ARCHIVE" >/dev/null 2>&1 || die "Backup archive is corrupt"
    validate_archive "$RESTORE_ARCHIVE" || die "Backup contains unsafe paths"
    tar xzf "$RESTORE_ARCHIVE" -C "$TMP"
    SNAP=$(ls -d "$TMP"/*/ | head -1)

    BACKEND_C=$(docker compose ps -q backend 2>/dev/null | head -1)
    [[ -n "$BACKEND_C" ]] || die "Backend container is unavailable"
    POSTGRES_URL=$(docker exec "$BACKEND_C" python -c \
        "import os; print(os.environ.get('CVIS_DATABASE_URL', ''))")
    APP_ENV=$(docker exec "$BACKEND_C" python -c \
        "import os; print(os.environ.get('ENV', '').lower())")
    require_age_encryption "$APP_ENV"
    if [[ "$APP_ENV" == "production" || "$APP_ENV" == "prod" ]]; then
        [[ "$ARCHIVE" == *.age ]] || die "Refusing to restore an unencrypted production archive"
        [[ -f "$SNAP/data/cvis.db" || -f "$SNAP/data.tar.gz" ]] \
            || die "Refusing an incomplete production restore without a SQLite database"
        [[ -f "$SNAP/accounts.pg.dump" ]] \
            || die "Refusing an incomplete production restore without a PostgreSQL backup"
    fi
    if [[ -f "$SNAP/data/cvis.db" ]]; then
        [[ -n "$PYTHON_BIN" ]] || die "Python is required to restore the SQLite database"
        "$PYTHON_BIN" "$SCRIPT_ROOT/scripts/sqlite_backup.py" \
            verify "$SNAP/data/cvis.db" || die "Refusing to restore a corrupt SQLite database"
    fi
    if [[ -f "$SNAP/accounts.pg.dump" ]]; then
        [[ -n "$POSTGRES_URL" ]] || die "Backup contains PostgreSQL data but CVIS_DATABASE_URL is not configured"
        [[ -n "$PYTHON_BIN" ]] || die "Python is required to restore the PostgreSQL database"
        CVIS_DATABASE_URL="$POSTGRES_URL" "$PYTHON_BIN" \
            "$SCRIPT_ROOT/scripts/postgres_backup.py" verify "$SNAP/accounts.pg.dump"
    fi

    # Keep verified copies of the current databases before replacing them.
    DB_PATH=$(docker exec "$BACKEND_C" python -c \
        "from backend.core.storage.db import DB_PATH; print(DB_PATH)")
    CURRENT_DB="/tmp/cvis-pre-restore-${TS_ARG}.sqlite"
    docker cp "$SCRIPT_ROOT/scripts/sqlite_backup.py" \
        "$BACKEND_C:/tmp/cvis_sqlite_backup.py"
    docker exec "$BACKEND_C" python /tmp/cvis_sqlite_backup.py \
        backup "$DB_PATH" "$CURRENT_DB"
    PRE_RESTORE="$BACKUP_DIR/pre-restore-${TS_ARG}-$(date -u +%Y%m%dT%H%M%S).sqlite"
    docker cp "$BACKEND_C:$CURRENT_DB" "$PRE_RESTORE"
    "$PYTHON_BIN" "$SCRIPT_ROOT/scripts/sqlite_backup.py" verify "$PRE_RESTORE"
    docker exec "$BACKEND_C" rm -f "$CURRENT_DB" /tmp/cvis_sqlite_backup.py
    encrypt_file "$PRE_RESTORE"
    if [[ -n "$AGE_RECIPIENT" ]]; then PRE_RESTORE="${PRE_RESTORE}.age"; fi
    ok "Current SQLite database preserved at $PRE_RESTORE"

    if [[ -f "$SNAP/accounts.pg.dump" ]]; then
        POSTGRES_PRE_RESTORE="$BACKUP_DIR/pre-restore-${TS_ARG}-$(date -u +%Y%m%dT%H%M%S).pg.dump"
        CVIS_DATABASE_URL="$POSTGRES_URL" "$PYTHON_BIN" \
            "$SCRIPT_ROOT/scripts/postgres_backup.py" backup "$POSTGRES_PRE_RESTORE"
        encrypt_file "$POSTGRES_PRE_RESTORE"
        if [[ -n "$AGE_RECIPIENT" ]]; then POSTGRES_PRE_RESTORE="${POSTGRES_PRE_RESTORE}.age"; fi
        ok "Current PostgreSQL database preserved at $POSTGRES_PRE_RESTORE"
    elif [[ "$APP_ENV" == "production" || "$APP_ENV" == "prod" ]]; then
        die "Refusing an incomplete production restore without a PostgreSQL backup"
    fi

    docker compose stop backend >/dev/null
    RESTART_BACKEND=true
    REDIS_STOPPED=false
    restore_cleanup() {
        if [[ "${REDIS_STOPPED:-false}" == "true" ]]; then
            docker compose start redis >/dev/null || true
        fi
        if [[ "${RESTART_BACKEND:-false}" == "true" ]]; then
            docker compose start backend >/dev/null || true
        fi
        rm -rf "$TMP"
    }
    trap restore_cleanup EXIT
    [[ -f "$SNAP/model_versions.tar.gz" ]] && {
        validate_archive "$SNAP/model_versions.tar.gz" || die "Model archive contains unsafe paths"
        tar xzf "$SNAP/model_versions.tar.gz" -C "$TMP"
        docker cp "$TMP/model_versions/." "$BACKEND_C:/app/model_versions/"
        ok "Model versions restored"
    }
    if [[ -f "$SNAP/data/cvis.db" ]]; then
        BACKEND_IMAGE=$(docker inspect --format '{{.Config.Image}}' "$BACKEND_C")
        docker run --rm --volumes-from "$BACKEND_C" \
            -v "$SCRIPT_ROOT/scripts/sqlite_backup.py:/tmp/cvis_sqlite_backup.py:ro" \
            -v "$SNAP/data:/restore:ro" \
            --entrypoint python "$BACKEND_IMAGE" \
            /tmp/cvis_sqlite_backup.py restore /restore/cvis.db "$DB_PATH"
        ok "SQLite application database restored"
    elif [[ -f "$SNAP/data.tar.gz" ]]; then
        validate_archive "$SNAP/data.tar.gz" || die "Data archive contains unsafe paths"
        tar xzf "$SNAP/data.tar.gz" -C "$TMP"
        docker cp "$TMP/data/." "$BACKEND_C:/app/data/"
        ok "Application data restored"
    fi
    if [[ -f "$SNAP/accounts.pg.dump" ]]; then
        CVIS_DATABASE_URL="$POSTGRES_URL" "$PYTHON_BIN" \
            "$SCRIPT_ROOT/scripts/postgres_backup.py" restore "$SNAP/accounts.pg.dump"
        ok "PostgreSQL account database restored"
    fi
    [[ -f "$SNAP/redis.rdb" ]] && {
        REDIS_C=$(docker compose ps -q redis 2>/dev/null | head -1)
        [[ -n "$REDIS_C" ]] || die "Redis container is unavailable"
        docker compose stop redis
        REDIS_STOPPED=true
        REDIS_IMAGE=$(docker inspect --format '{{.Config.Image}}' "$REDIS_C")
        docker run --rm --volumes-from "$REDIS_C" \
            -v "$SNAP:/restore:ro" \
            --entrypoint sh "$REDIS_IMAGE" \
            -c 'rm -rf /data/appendonlydir /data/cvis.aof /data/cvis.aof.* && cp /restore/redis.rdb /data/dump.rdb'
        docker compose up -d --wait redis
        REDIS_STOPPED=false
        ok "Redis RDB restored"
    }
    docker compose start backend
    RESTART_BACKEND=false
    sleep 3

    [[ -f "$SNAP/saved_version.json" ]] && {
        [[ -n "$PYTHON_BIN" ]] || die "Python is required to activate the saved model version"
        VID=$("$PYTHON_BIN" -c "import json; print(json.load(open('$SNAP/saved_version.json')).get('version_id',''))" 2>/dev/null)
        [[ -n "$VID" ]] && {
            curl -sf -X POST -H "X-API-Key: ${CVIS_API_KEY:-}" \
                "http://localhost:8000/models/activate/ensemble/$VID" &>/dev/null \
                && ok "Activated: $VID" || warn "Activate manually via dashboard"
        }
    }
    ok "Restore complete: $TS_ARG"
}

cmd_list() {
    echo ""; echo -e "${BLU}Backups in $BACKUP_DIR:${NC}"; echo ""
    printf "  %-22s %-8s  %s\n" "TIMESTAMP" "SIZE" "AGE"
    echo "  ──────────────────────────────────────"
    find "$BACKUP_DIR" -name "cvis-backup-*.tar.gz*" -printf '%f\n' 2>/dev/null | sort -r | \
    while read -r f; do
        TS_P=$(echo "$f" | sed 's/cvis-backup-//; s/\.tar\.gz.*$//')
        SZ=$(du -sh "$BACKUP_DIR/$f" 2>/dev/null | cut -f1)
        AGE=$(( ($(date +%s) - $(stat -c %Y "$BACKUP_DIR/$f" 2>/dev/null || echo 0)) / 86400 ))
        printf "  %-22s %-8s  %sd ago\n" "$TS_P" "$SZ" "$AGE"
    done || echo "  (none)"
    echo ""
}

cmd_verify() {
    TS_ARG="${2:-}"; [[ -z "$TS_ARG" ]] && die "Usage: $0 verify <TIMESTAMP>"
    [[ "$TS_ARG" =~ ^[0-9]{8}T[0-9]{6}$ ]] || die "Invalid backup timestamp"
    [[ -n "$PYTHON_BIN" ]] || die "Python is required to verify backups"
    ARCHIVE=$(find "$BACKUP_DIR" -name "cvis-backup-${TS_ARG}.tar.gz.age" -print -quit)
    [[ -n "$ARCHIVE" ]] || ARCHIVE=$(find "$BACKUP_DIR" -name "cvis-backup-${TS_ARG}.tar.gz" -print -quit)
    [[ -z "$ARCHIVE" ]] && die "Not found: $TS_ARG"
    TMP=$(mktemp -d); trap "rm -rf $TMP" EXIT
    VERIFY_ARCHIVE=$(decrypt_archive "$ARCHIVE" "$TMP/verify.tar.gz")
    tar tzf "$VERIFY_ARCHIVE" &>/dev/null && ok "Archive integrity OK" || die "Archive corrupt"
    validate_archive "$VERIFY_ARCHIVE" || die "Backup contains unsafe paths"
    tar xzf "$VERIFY_ARCHIVE" -C "$TMP"
    SNAP=$(ls -d "$TMP"/*/ | head -1)
    [[ -f "$SNAP/manifest.json" ]]          && {
        [[ -n "$PYTHON_BIN" ]] || die "Python is required to verify the manifest"
        ok "Manifest OK"
        cat "$SNAP/manifest.json" | "$PYTHON_BIN" -m json.tool | sed 's/^/    /'
    }
    [[ -f "$SNAP/model_versions.tar.gz" ]]  && ok "model_versions.tar.gz present" || warn "No model versions"
    if [[ -f "$SNAP/model_versions.tar.gz" ]]; then
        validate_archive "$SNAP/model_versions.tar.gz" || die "Model archive contains unsafe paths"
    fi
    if [[ -f "$SNAP/data/cvis.db" ]]; then
        [[ -n "$PYTHON_BIN" ]] || die "Python is required to verify the SQLite database"
        "$PYTHON_BIN" "$SCRIPT_ROOT/scripts/sqlite_backup.py" \
            verify "$SNAP/data/cvis.db" || die "SQLite database is corrupt"
        ok "SQLite application database integrity OK"
    elif [[ -f "$SNAP/data.tar.gz" ]]; then
        validate_archive "$SNAP/data.tar.gz" || die "Data archive contains unsafe paths"
        LEGACY_DATA="$TMP/legacy-data"
        mkdir -p "$LEGACY_DATA"
        tar xzf "$SNAP/data.tar.gz" -C "$LEGACY_DATA"
        DB_FILE=$(find "$LEGACY_DATA" -type f -name '*.db' -print -quit)
        if [[ -n "$DB_FILE" ]]; then
            "$PYTHON_BIN" "$SCRIPT_ROOT/scripts/sqlite_backup.py" \
                verify "$DB_FILE" || die "SQLite database is corrupt"
            ok "Legacy SQLite application database integrity OK"
        else
            warn "No SQLite database found in legacy application data"
        fi
    else
        warn "No application database"
    fi
    if [[ -f "$SNAP/accounts.pg.dump" ]]; then
        [[ -n "$PYTHON_BIN" ]] || die "Python is required to verify the PostgreSQL database"
        "$PYTHON_BIN" "$SCRIPT_ROOT/scripts/postgres_backup.py" \
            verify "$SNAP/accounts.pg.dump" || die "PostgreSQL backup is corrupt"
        ok "PostgreSQL account database archive integrity OK"
    fi
    if [[ -f "$SNAP/manifest.json" ]]; then
        "$PYTHON_BIN" -c '
import json, pathlib, sys
manifest = json.loads(pathlib.Path(sys.argv[1]).read_text())
snapshot = pathlib.Path(sys.argv[2])
required = {
    "sqlite_backed": snapshot / "data" / "cvis.db",
    "postgres_backed": snapshot / "accounts.pg.dump",
}
for flag, path in required.items():
    if manifest.get(flag) and not path.is_file():
        raise SystemExit(f"Manifest marks {flag} true but {path.name} is missing")
' "$SNAP/manifest.json" "$SNAP" || die "Backup manifest does not match its database files"
    fi
    [[ -f "$SNAP/redis.rdb" ]]              && ok "redis.rdb present"             || warn "No Redis dump"
    ok "Verification complete"
}

cmd_cron() {
    [[ -n "$AGE_RECIPIENT" ]] || die "Set BACKUP_AGE_RECIPIENT before installing production backup cron"
    command -v age >/dev/null 2>&1 || die "Install age before scheduling encrypted backups"
    SCRIPT_PATH="$(realpath "$0")"
    printf -v QUOTED_DIR '%q' "$BACKUP_DIR"
    printf -v QUOTED_RECIPIENT '%q' "$AGE_RECIPIENT"
    printf -v QUOTED_BUCKET '%q' "$S3_BUCKET"
    printf -v QUOTED_RETAIN '%q' "$RETAIN_DAYS"
    printf -v QUOTED_SCRIPT '%q' "$SCRIPT_PATH"
    printf -v QUOTED_CWD '%q' "$(realpath .)"
    printf -v QUOTED_LOG '%q' "$SCRIPT_ROOT/logs/backup.log"
    LINE="0 2 * * * cd $QUOTED_CWD && env BACKUP_DIR=$QUOTED_DIR BACKUP_AGE_RECIPIENT=$QUOTED_RECIPIENT BACKUP_S3_BUCKET=$QUOTED_BUCKET BACKUP_RETAIN_DAYS=$QUOTED_RETAIN bash $QUOTED_SCRIPT backup >> $QUOTED_LOG 2>&1"
    (crontab -l 2>/dev/null | grep -v 'cvis.*backup'; echo "$LINE") | crontab -
    ok "Daily backup cron installed at 02:00 UTC"
}

case "${1:-}" in
    backup)        cmd_backup ;;
    restore)       cmd_restore "$@" ;;
    list)          cmd_list ;;
    verify)        cmd_verify "$@" ;;
    cron-install)  cmd_cron ;;
    *)
        echo "  Usage: bash scripts/backup.sh backup | list | restore <TS> | verify <TS> | cron-install"
        echo "  Env:   BACKUP_S3_BUCKET=s3://bucket  BACKUP_RETAIN_DAYS=30"
        exit 1 ;;
esac
