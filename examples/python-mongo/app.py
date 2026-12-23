import os

import pymongo


def app(environ, start_response):
    start_response("200 OK", [("Content-Type", "text/plain")])
    return [b"ok\n"]


def client():
    return pymongo.MongoClient(os.environ["MONGODB_URI"], serverSelectionTimeoutMS=5000)
