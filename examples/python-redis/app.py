import os

import redis


def app(environ, start_response):
    start_response("200 OK", [("Content-Type", "text/plain")])
    return [b"ok\n"]


def visits():
    return redis.Redis.from_url(os.environ["REDIS_URL"]).incr("visits")
