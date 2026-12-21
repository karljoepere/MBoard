#!/bin/sh
# Production database initialisation (Milestone 12a): runs once, when the PostgreSQL volume is
# empty. POSTGRES_USER (mboard_migrator) owns the schema and runs migrations, backups and
# restores; the web (mboard_app) and the worker (mboard_worker) get their own logins with the
# same role names as in development. No test database and no test login are created (migration
# 0003 still creates the NOLOGIN role mboard_test_worker for its grants; it cannot sign in).
set -eu

psql --variable=ON_ERROR_STOP=1 \
  --variable=runtime_password="$MBOARD_DB_RUNTIME_PASSWORD" \
  --variable=worker_password="$MBOARD_DB_WORKER_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE mboard_app LOGIN PASSWORD :'runtime_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE mboard_worker LOGIN PASSWORD :'worker_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
REVOKE CONNECT ON DATABASE mboard FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
GRANT CONNECT ON DATABASE mboard TO mboard_app;
GRANT CONNECT ON DATABASE mboard TO mboard_worker;
SQL
