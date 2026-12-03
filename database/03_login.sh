#!/bin/sh
(
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    --set=web_password="$APP_DB_PASSWORD" <<'SQL'
CREATE ROLE build_web LOGIN PASSWORD :'web_password' IN ROLE build_access;
SQL
)
