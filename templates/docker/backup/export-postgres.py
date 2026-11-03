#!/usr/bin/env python3

import fcntl
import hashlib
import json
import os
import re
import signal
import shutil
import subprocess
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg2
from psycopg2 import sql
import yaml


def file_hash(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def checksums(directory):
    lines = [f"{file_hash(path)}  {path.name}\n" for path in sorted(directory.iterdir()) if path.is_file() and path.name != "checksums.sha256"]
    (directory / "checksums.sha256").write_text("".join(lines))


def publish(source, destination):
    previous = destination.with_name(destination.name + ".previous")
    if previous.exists():
        shutil.rmtree(previous)
    if destination.exists():
        destination.rename(previous)
    try:
        source.rename(destination)
    except BaseException:
        if previous.exists():
            previous.rename(destination)
        raise
    if previous.exists():
        shutil.rmtree(previous)


def retention_days(cursor, defaults, group):
    key = f"app.retention.{group}.retention-days"
    cursor.execute("SELECT value_json FROM public.bot_config_override WHERE config_key = %s", (key,))
    row = cursor.fetchone()
    value = json.loads(row[0]) if row else (os.environ.get(f"APP_RETENTION_{group.upper()}_RETENTION_DAYS") or defaults["app"]["retention"][group]["retention-days"])
    if isinstance(value, bool) or not re.fullmatch(r"[0-9]+", str(value)) or not 1 <= int(value) <= 3650:
        raise ValueError(f"Invalid effective retention for {group}: {value!r}")
    return int(value)


def validate_tables(cursor, policy):
    cursor.execute("SELECT schemaname, tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
    actual = {f"{schema}.{table}" for schema, table in cursor.fetchall()}
    classified = [f"public.{table}" for group in policy.values() for table in group]
    if len(classified) != len(set(classified)) or actual != set(classified):
        raise ValueError(f"Backup table classification mismatch; unclassified={sorted(actual - set(classified))}, missing={sorted(set(classified) - actual)}")


def publish_policy(retained, seconds):
    retained.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", prefix=".policy-", dir=retained, delete=False) as stream:
        stream.write(json.dumps({"updatedAt": int(time.time()), "retentionSeconds": seconds}, sort_keys=True) + "\n")
    Path(stream.name).replace(retained / "policy.json")


def refresh_policy():
    defaults = yaml.safe_load(Path(__file__).with_name("application.yaml").read_text())
    with psycopg2.connect("") as connection, connection.cursor() as cursor:
        seconds = {group: retention_days(cursor, defaults, group) * 86400 for group in ("chat", "audit")}
    project = os.environ["BACKUP_PROJECT"]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", project):
        raise ValueError("Invalid BACKUP_PROJECT")
    publish_policy(Path(os.environ["BACKUP_RETAINED_DIR"]) / project, seconds)
    return seconds


def dump(directory, snapshot, database, excluded=(), schema_only=False):
    command = ["pg_dump", "--format=custom", "--no-large-objects", f"--snapshot={snapshot}", f"--file={directory / 'database.dump'}"]
    if schema_only:
        command.append("--schema-only")
    command.extend(f"--exclude-table-data=public.{table}" for table in excluded)
    subprocess.run(command + [database], check=True)


def cohort_query(table, timestamp, start, end):
    source = sql.SQL("public.{} AS data").format(sql.Identifier(table))
    if timestamp == "message.sent_at":
        source += sql.SQL(" JOIN public.chat_message AS message ON message.id = data.message_id")
        column = sql.SQL("message.sent_at")
    else:
        column = sql.SQL("data.{}").format(sql.Identifier(timestamp))
    return sql.SQL("SELECT data.* FROM {} WHERE {} >= %s AND {} < %s").format(source, column, column), (start, end)


def write_cohort(cursor, policy, group, day, days, destination, schema_dump, metadata):
    destination.mkdir(parents=True)
    shutil.copyfile(schema_dump, destination / "database.dump")
    commands = ["\\set ON_ERROR_STOP on", "BEGIN;", "SET TIME ZONE 'UTC';"]
    tables = {}
    for table, timestamp in policy[group].items():
        query, parameters = cohort_query(table, timestamp, day, day + timedelta(days=1))
        query = cursor.mogrify(query, parameters).decode()
        with (destination / f"{table}.csv").open("w", newline="") as output:
            cursor.copy_expert(f"COPY ({query}) TO STDOUT WITH (FORMAT CSV, HEADER TRUE)", output)
        cursor.execute(sql.SQL("SELECT * FROM public.{} LIMIT 0").format(sql.Identifier(table)))
        columns = [column.name for column in cursor.description]
        quoted = ", ".join(sql.Identifier(column).as_string(cursor) for column in columns)
        cursor.execute("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = %s::regclass AND i.indisprimary ORDER BY a.attnum", (f"public.{table}",))
        keys = [row[0] for row in cursor.fetchall()]
        if not keys:
            raise ValueError(f"No primary key for {table}")
        updates = ", ".join(f'{sql.Identifier(c).as_string(cursor)} = EXCLUDED.{sql.Identifier(c).as_string(cursor)}' for c in columns if c not in keys)
        conflict = ", ".join(sql.Identifier(key).as_string(cursor) for key in keys)
        action = f"DO UPDATE SET {updates}" if updates else "DO NOTHING"
        commands.extend([
            f'CREATE TEMP TABLE backup_rows (LIKE public."{table}") ON COMMIT DROP;',
            f"\\copy backup_rows ({quoted}) FROM '{table}.csv' WITH (FORMAT CSV, HEADER TRUE)",
            f'INSERT INTO public."{table}" ({quoted}) SELECT {quoted} FROM backup_rows ON CONFLICT ({conflict}) {action};',
            "DROP TABLE backup_rows;",
        ])
        tables[table] = {"timestamp": timestamp, "columns": columns}
    commands.append("COMMIT;")
    (destination / "restore.sql").write_text("\n".join(commands) + "\n")
    manifest = {**metadata, "format": "postgres-csv-v1", "dataset": group, "recordDate": day.date().isoformat(), "retentionSeconds": days * 86400, "expiresAt": int((day + timedelta(days=days)).timestamp()), "tables": tables}
    (destination / "metadata.json").write_text(json.dumps(manifest, sort_keys=True) + "\n")
    checksums(destination)


def export():
    os.umask(0o077)
    project = os.environ["BACKUP_PROJECT"]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", project):
        raise ValueError("Invalid BACKUP_PROJECT")
    database = os.environ["PGDATABASE"]
    directory = Path(__file__).resolve().parent
    policy = json.loads((directory / "policy.json").read_text())
    defaults = yaml.safe_load((directory / "application.yaml").read_text())
    core = Path(os.environ["BACKUP_STAGING_DIR"]) / project
    retained = Path(os.environ["BACKUP_RETAINED_DIR"]) / project
    core.mkdir(parents=True, exist_ok=True)
    retained.mkdir(parents=True, exist_ok=True)
    with (retained / ".backup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        marker = core / ".export-in-progress"
        marker.mkdir(exist_ok=True)
        try:
            with tempfile.TemporaryDirectory(prefix=".export-", dir=core) as core_temporary, tempfile.TemporaryDirectory(prefix=".export-", dir=retained) as retained_temporary, psycopg2.connect("") as connection:
                connection.set_session(isolation_level="REPEATABLE READ", readonly=True)
                with connection.cursor() as cursor:
                    cursor.execute("SET TIME ZONE 'UTC'")
                    cursor.execute("SELECT pg_export_snapshot(), CURRENT_TIMESTAMP")
                    snapshot, now = cursor.fetchone()
                    validate_tables(cursor, policy)
                    days = {group: retention_days(cursor, defaults, group) for group in ("chat", "audit")}
                    publish_policy(retained, {group: value * 86400 for group, value in days.items()})
                    metadata = {"createdAt": int(now.timestamp()), "exportId": str(uuid.uuid4()), "project": project, "database": database, "retentionSeconds": {group: value * 86400 for group, value in days.items()}}
                    core_output = Path(core_temporary) / "postgres"
                    core_output.mkdir()
                    dump(core_output, snapshot, database, [table for group in ("chat", "audit") for table in policy[group]])
                    with (core_output / "globals.sql").open("w") as output:
                        subprocess.run(["pg_dumpall", "--globals-only"], stdout=output, check=True)
                    (core_output / "metadata.json").write_text(json.dumps({**metadata, "format": "postgres-custom", "dataset": "core", "tables": policy["core"]}, sort_keys=True) + "\n")
                    checksums(core_output)
                    retained_output = Path(retained_temporary) / "current"
                    retained_output.mkdir()
                    dump(retained_output, snapshot, database, schema_only=True)
                    schema_dump = retained_output / "database.dump"
                    midnight = now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
                    for group, limit in days.items():
                        for age in range(limit):
                            day = midnight - timedelta(days=age)
                            write_cohort(cursor, policy, group, day, limit, retained_output / group / day.date().isoformat(), schema_dump, metadata)
                    schema_dump.unlink()
                    (retained_output / "metadata.json").write_text(json.dumps(metadata, sort_keys=True) + "\n")
                    publish(retained_output, retained / "current")
                    publish(core_output, core / "postgres")
                    temporary_marker = core / ".last-success.tmp"
                    temporary_marker.write_text(str(int(now.timestamp())) + "\n")
                    temporary_marker.replace(core / ".last-success")
                    print(f"Exported core and age-bounded chat/audit cohorts for {project}", flush=True)
        finally:
            marker.rmdir()


def scheduled():
    value = os.environ["BACKUP_SCHEDULE_TIME"]
    if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise ValueError("BACKUP_SCHEDULE_TIME must use 24-hour HH:MM format")
    hour, minute = map(int, value.split(":"))
    interval = int(os.environ["BACKUP_POLICY_CHECK_SECONDS"])
    if not 1 <= interval <= 300:
        raise ValueError("BACKUP_POLICY_CHECK_SECONDS must be between 1 and 300")
    previous = None
    next_run = datetime.now(timezone.utc)
    while True:
        policy = refresh_policy()
        now = datetime.now(timezone.utc)
        if policy != previous or now >= next_run:
            export()
            previous = policy
            now = datetime.now(timezone.utc)
            next_run = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
            if next_run <= now:
                next_run += timedelta(days=1)
        time.sleep(interval)


if __name__ == "__main__":
    import sys
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    scheduled() if "--scheduled" in sys.argv else export()
