# Needs Redis: fails without the temporary Redis.
from app import visits


def test_visits_are_counted_in_redis():
    first = visits()
    assert visits() == first + 1
