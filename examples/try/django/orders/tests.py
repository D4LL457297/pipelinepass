from django.test import SimpleTestCase


class IndexTest(SimpleTestCase):
    def test_index(self):
        self.assertEqual(self.client.get("/").status_code, 200)
