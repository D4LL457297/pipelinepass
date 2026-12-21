import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "kg_sample.settings")

import django
from django.test import Client


def test_root():
    django.setup()
    r = Client().get("/")
    assert r.status_code == 200
    assert r.content == b"ok\n"
