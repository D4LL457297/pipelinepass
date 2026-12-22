# Needs the table the Alembic migration creates: fails without the temporary database or without the migration.
import os

import psycopg

from app import notes


def test_notes_are_stored_in_postgresql():
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        conn.execute("INSERT INTO notes (body) VALUES ('hello')")
    assert "hello" in notes()
