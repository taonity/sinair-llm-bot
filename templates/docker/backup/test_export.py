import csv
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import unittest
from unittest import mock

import psycopg2


class PostgresExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix="sinair-backup-test-")
        cls.root = Path(cls.temporary.name)
        cls.source = Path(__file__).resolve().parent
        repository = cls.source.parents[2]
        cls.migrations = repository / "templates/docker/flyway/sql/tables"
        if not cls.migrations.exists():
            cls.migrations = Path(os.environ["BACKUP_TEST_REPOSITORY"]) / "templates/docker/flyway/sql/tables"
        shutil.copytree(cls.source, cls.root / "scripts")
        shutil.copyfile(repository / "backend/src/main/resources/application.yaml" if (repository / "backend/src/main/resources/application.yaml").exists() else cls.source / "application.yaml", cls.root / "scripts/application.yaml")
        spec = importlib.util.spec_from_file_location("exporter", cls.root / "scripts/export-postgres.py")
        cls.exporter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.exporter)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            cls.port = str(sock.getsockname()[1])
        subprocess.run(["initdb", "-D", str(cls.root / "db"), "-A", "trust", "-U", "postgres", "--locale=C", "--encoding=UTF8"], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["pg_ctl", "-D", str(cls.root / "db"), "-l", str(cls.root / "postgres.log"), "-o", f"-F -p {cls.port} -h 127.0.0.1 -k {cls.root}", "-w", "start"], check=True, stdout=subprocess.DEVNULL)
        cls.environment = mock.patch.dict(os.environ, {"PGHOST": "127.0.0.1", "PGPORT": cls.port, "PGUSER": "postgres", "PGDATABASE": "postgres", "BACKUP_PROJECT": "sinair-llm-bot-test", "BACKUP_STAGING_DIR": str(cls.root / "core"), "BACKUP_RETAINED_DIR": str(cls.root / "retained")})
        cls.environment.start()

    @classmethod
    def tearDownClass(cls):
        cls.environment.stop()
        subprocess.run(["pg_ctl", "-D", str(cls.root / "db"), "-m", "immediate", "-w", "stop"], check=True, stdout=subprocess.DEVNULL)
        cls.temporary.cleanup()

    def setUp(self):
        with psycopg2.connect("") as connection, connection.cursor() as cursor:
            cursor.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
            for migration in sorted(self.migrations.glob("*.sql")):
                cursor.execute(migration.read_text())
            cursor.execute("CREATE TABLE flyway_schema_history (installed_rank integer PRIMARY KEY, version text)")
            cursor.execute("INSERT INTO flyway_schema_history VALUES (1, '100022')")
            cursor.execute("INSERT INTO app_user (google_id,email,display_name) VALUES ('user', 'user@example.test', 'Durable User')")
            cursor.execute("INSERT INTO room_bot_state VALUES ('room', true, false, CURRENT_TIMESTAMP)")
            cursor.execute("INSERT INTO bot_config_override VALUES ('test.config', '42', CURRENT_TIMESTAMP, 'operator')")
            cursor.execute("INSERT INTO chat_message (id,dedup_key,room_target,sender_member_id,sender_login,message_text,message_style,sent_at,received_at) VALUES ('recent','recent','room',1,'sender',E'secret,chat\\nsecond line','plain',CURRENT_TIMESTAMP - INTERVAL '1 day',CURRENT_TIMESTAMP), ('expired','expired','room',1,'sender','expired-chat','plain',CURRENT_TIMESTAMP - INTERVAL '8 days',CURRENT_TIMESTAMP)")
            cursor.execute("INSERT INTO pending_bot_message VALUES ('recent','room',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)")
            cursor.execute("INSERT INTO pipeline_run (id,pipeline_key,room_target,trigger_sender_login,trigger_text,outcome,stages_json,created_at) VALUES ('trace','test','room','sender','secret-trace','done','[]',CURRENT_TIMESTAMP)")
            cursor.execute("INSERT INTO room_summary VALUES ('summary','room','secret-summary',1,CURRENT_TIMESTAMP,NULL,NULL,NULL)")
            cursor.execute("INSERT INTO audit_log VALUES ('audit','EDIT_CONFIG','config','test','operator','operator@example.test',CURRENT_TIMESTAMP),('old-audit','EDIT_CONFIG','config','test','operator','operator@example.test',CURRENT_TIMESTAMP - INTERVAL '15 days')")

    def export(self):
        self.exporter.export()
        root = self.root / "retained/sinair-llm-bot-test/current"
        return self.root / "core/sinair-llm-bot-test/postgres", root

    def test_core_excludes_sensitive_rows_and_cohorts_restore_with_foreign_keys(self):
        core, retained = self.export()
        output = subprocess.run(["pg_restore", "--data-only", "--file=-", str(core / "database.dump")], check=True, capture_output=True, text=True).stdout
        self.assertIn("Durable User", output)
        for value in ("secret,chat", "secret-trace", "secret-summary", "expired-chat", "operator@example.test"):
            self.assertNotIn(value, output)
        audit_rows = []
        for path in retained.glob("audit/*/audit_log.csv"):
            with path.open(newline="") as stream:
                audit_rows.extend(csv.DictReader(stream))
        self.assertEqual([row["id"] for row in audit_rows], ["audit"])
        rows = []
        for path in retained.glob("chat/*/chat_message.csv"):
            with path.open(newline="") as stream:
                rows.extend(csv.DictReader(stream))
        self.assertEqual([row["id"] for row in rows], ["recent"])
        self.assertEqual(rows[0]["message_text"], "secret,chat\nsecond line")
        cohort = next(path.parent for path in retained.glob("chat/*/chat_message.csv") if "secret,chat" in path.read_text())
        metadata = json.loads((cohort / "metadata.json").read_text())
        self.assertEqual(metadata["retentionSeconds"], 7 * 86400)
        subprocess.run(["createdb", "-U", "postgres", "restored"], check=True)
        try:
            subprocess.run(["pg_restore", "--no-owner", "--no-privileges", "-d", "restored", str(core / "database.dump")], check=True)
            subprocess.run(["psql", "-X", "-d", "restored", "-v", "ON_ERROR_STOP=1", "-f", "restore.sql"], cwd=cohort, check=True, stdout=subprocess.DEVNULL)
            subprocess.run(["psql", "-X", "-d", "restored", "-v", "ON_ERROR_STOP=1", "-f", "restore.sql"], cwd=cohort, check=True, stdout=subprocess.DEVNULL)
            with psycopg2.connect(dbname="restored") as connection, connection.cursor() as cursor:
                cursor.execute("SELECT message_text FROM chat_message WHERE id='recent'")
                self.assertEqual(cursor.fetchone()[0], rows[0]["message_text"])
                cursor.execute("SELECT count(*) FROM pending_bot_message")
                self.assertEqual(cursor.fetchone()[0], 1)
        finally:
            subprocess.run(["dropdb", "--force", "restored"], check=True)

    def test_unclassified_table_blocks_publication_and_preserves_previous_export(self):
        core, retained = self.export()
        previous = (core / "checksums.sha256").read_bytes()
        with psycopg2.connect("") as connection, connection.cursor() as cursor:
            cursor.execute("CREATE TABLE new_message_data (secret text)")
        with self.assertRaisesRegex(ValueError, "unclassified=.*new_message_data"):
            self.exporter.export()
        self.assertEqual((core / "checksums.sha256").read_bytes(), previous)
        self.assertFalse((core.parent / ".export-in-progress").exists())

    def test_deployment_retention_overrides(self):
        with mock.patch.dict(os.environ, {"APP_RETENTION_CHAT_RETENTION_DAYS": "2", "APP_RETENTION_AUDIT_RETENTION_DAYS": "4"}):
            core, retained = self.export()
        for dataset, days in (("chat", 2), ("audit", 4)):
            cohorts = list(retained.glob(f"{dataset}/*/metadata.json"))
            self.assertEqual(len(cohorts), days)
            self.assertTrue(all(json.loads(path.read_text())["retentionSeconds"] == days * 86400 for path in cohorts))

    def test_runtime_retention_override_and_shared_snapshot(self):
        with psycopg2.connect("") as connection, connection.cursor() as cursor:
            cursor.execute("INSERT INTO bot_config_override VALUES ('app.retention.chat.retention-days','1',CURRENT_TIMESTAMP,'operator')")
        original = self.exporter.dump
        def change_after_core_dump(*args, **kwargs):
            original(*args, **kwargs)
            if not kwargs.get("schema_only"):
                with psycopg2.connect("") as connection, connection.cursor() as cursor:
                    cursor.execute("UPDATE pipeline_run SET trigger_text='changed-after-snapshot'")
        with mock.patch.object(self.exporter, "dump", side_effect=change_after_core_dump):
            core, retained = self.export()
        cohorts = list(retained.glob("chat/*/metadata.json"))
        self.assertEqual(len(cohorts), 1)
        self.assertEqual(json.loads(cohorts[0].read_text())["retentionSeconds"], 86400)
        text = (cohorts[0].parent / "pipeline_run.csv").read_text()
        self.assertIn("secret-trace", text)
        self.assertNotIn("changed-after-snapshot", text)


if __name__ == "__main__":
    unittest.main()
