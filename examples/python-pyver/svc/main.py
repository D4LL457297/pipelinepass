import sys

from fastapi import FastAPI
from fastapi.responses import PlainTextResponse


def create_app() -> FastAPI:
    api = FastAPI()

    @api.get("/", response_class=PlainTextResponse)
    def root():
        return "ok\n"

    @api.get("/version", response_class=PlainTextResponse)
    def version():
        return "%d.%d\n" % sys.version_info[:2]

    return api


app = create_app()
