# Needs MongoDB: fails without the temporary MongoDB. Uses a database of its own and drops it, as test runners do.
from app import client


def test_notes_are_stored_in_mongodb():
    c = client()
    notes = c["test_notes"]["notes"]
    notes.create_index("text")
    notes.insert_one({"text": "tea"})
    assert notes.count_documents({"text": "tea"}) == 1
    c.drop_database("test_notes")
    c.close()
