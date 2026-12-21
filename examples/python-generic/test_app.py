from app import Handler


def test_handler_is_a_request_handler():
    assert hasattr(Handler, "do_GET")
