#!/bin/sh
set -eu

psql --variable=ON_ERROR_STOP=1 \
  --variable=runtime_user="$MBOARD_DB_RUNTIME_USER" \
  --variable=runtime_password="$MBOARD_DB_RUNTIME_PASSWORD" \
  --variable=test_runtime_user="$MBOARD_DB_TEST_RUNTIME_USER" \
  --variable=test_runtime_password="$MBOARD_DB_TEST_RUNTIME_PASSWORD" \
  --variable=worker_user="$MBOARD_DB_WORKER_USER" \
  --variable=worker_password="$MBOARD_DB_WORKER_PASSWORD" \
  --variable=test_worker_user="$MBOARD_DB_TEST_WORKER_USER" \
  --variable=test_worker_password="$MBOARD_DB_TEST_WORKER_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE :runtime_user LOGIN PASSWORD :'runtime_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE :test_runtime_user LOGIN PASSWORD :'test_runtime_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE :worker_user LOGIN PASSWORD :'worker_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE :test_worker_user LOGIN PASSWORD :'test_worker_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
REVOKE CONNECT ON DATABASE mboard_dev FROM PUBLIC;
GRANT CONNECT ON DATABASE mboard_dev TO :runtime_user;
GRANT CONNECT ON DATABASE mboard_dev TO :worker_user;
SQL

createdb --username "$POSTGRES_USER" --owner "$POSTGRES_USER" mboard_test

psql --variable=ON_ERROR_STOP=1 \
  --variable=test_runtime_user="$MBOARD_DB_TEST_RUNTIME_USER" \
  --variable=test_worker_user="$MBOARD_DB_TEST_WORKER_USER" \
  --username "$POSTGRES_USER" --dbname mboard_test <<'SQL'
REVOKE CONNECT ON DATABASE mboard_test FROM PUBLIC;
GRANT CONNECT ON DATABASE mboard_test TO :test_runtime_user;
GRANT CONNECT ON DATABASE mboard_test TO :test_worker_user;
SQL
