# False alarms: the scope for 0.16.3

In the 46-project run on `f2fdb33` (51551141107), 20 apps worked on their first run. The readiness check had said "needs
configuration" for 5 of them (25%; the target is under 5%). These projects are not independent: the rules were
written with this list in view. Causes, read from each project's own files:

| Project | What the report called required | Why the app worked without it | Kind |
| --- | --- | --- | --- |
| heroku/python-getting-started | `DJANGO_SECRET_KEY` | `os.environ.get(` has its default on the next lines; the default isn't seen | Rule is wrong |
| Azure-Samples/msdocs-python-django-webapp-quickstart | `SECRET_KEY` | only listed in `.env.sample`; the code sets it itself and never reads it | Rule is wrong |
| fly-apps/hello_django | PostgreSQL | `psycopg2` is installed, but no setting points at PostgreSQL | Rule is wrong |
| render-examples/django | PostgreSQL, `DATABASE_URL` | the page the benchmark calls doesn't query the database; pages that do would fail | Warning is true, but it doesn't stop the app |
| heroku/java-getting-started | PostgreSQL | only its `/database` page connects | Warning is true, but it doesn't stop the app |

**To do in 0.16.3**, each with a test, and checked against the apps that do fail without their database or secret,
so that a real warning isn't lost:

1. Read a default wherever it is written in the call (next line, `default=`).
2. A name that is only in an example file, when the code never reads it, is something to review, not a missing setting.
3. A database driver that no setting or code uses is not a required database.
4. Tell "the app won't start" from "pages that use it will fail": the second is still shown, not as the first blocker.
