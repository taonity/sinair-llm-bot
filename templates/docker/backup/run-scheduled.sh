#!/bin/sh

set -eu

exec python3 /opt/backup/export-postgres.py --scheduled
