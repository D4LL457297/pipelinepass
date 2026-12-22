import os

import psycopg


def app(environ, start_response):
    start_response("200 OK", [("Content-Type", "text/plain")])
    return [b"ok\n"]


def notes():
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        return [r[0] for r in conn.execute("SELECT body FROM notes ORDER BY id")]
