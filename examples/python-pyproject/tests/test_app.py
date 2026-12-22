# Imports the package by name: passes only once the project itself is installed (pip install -e .), as CI does.
from hello import create_app


def test_index_returns_ok():
    client = create_app().test_client()
    response = client.get("/")
    assert response.status_code == 200
    assert response.data == b"ok\n"
