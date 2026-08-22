#!/usr/bin/env bash
# Per-boot service reconciliation: bring up PostgreSQL and Redis and ensure the
# application database/role exist. Safe to run repeatedly.
set -euo pipefail

sudo service postgresql start
sudo service redis-server start

# Wait for PostgreSQL to accept connections.
for _ in $(seq 1 30); do
    if sudo -u postgres pg_isready -q; then
        break
    fi
    sleep 1
done

# Create the application role and database if they do not already exist.
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='cleanarch'" | grep -q 1; then
    sudo -u postgres psql -c "CREATE ROLE cleanarch LOGIN PASSWORD 'cleanarch123';"
fi

if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='cleanarch'" | grep -q 1; then
    sudo -u postgres createdb -O cleanarch cleanarch
fi

# Confirm both services are reachable before returning.
sudo -u postgres pg_isready
redis-cli ping
