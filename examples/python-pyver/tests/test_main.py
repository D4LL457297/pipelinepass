import sys

from fastapi.testclient import TestClient

from svc.main import app


def test_root():
    r = TestClient(app).get("/")
    assert r.status_code == 200
    assert r.text == "ok\n"


def test_runs_on_the_python_the_project_asks_for():
    assert sys.version_info >= (3, 13)
