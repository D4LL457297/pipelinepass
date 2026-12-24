# False alarms: the scope for 0.16.3

In the 46-project run on `f2fdb33` (51551141107), 20 apps worked on their first run. The readiness check had said "needs
configuration" for 5 of them (25%; the target is under 5%). These projects are not independent: the rules were
written with this list in view. Causes, read from each project's own files:

| Project | What the report called required | Why the app worked without it | Kind |
| --- | --- | --- | --- |
| heroku/python-getting-started | `DJANGO_SECRET_KEY` | the code has a default, but the same name in `app.json` overwrote it (corrected: this first said the default wasn't seen) | Rule is wrong |
| Azure-Samples/msdocs-python-django-webapp-quickstart | `SECRET_KEY` | only listed in `.env.sample`; the code sets it itself and never reads it | Rule is wrong |
| fly-apps/hello_django | PostgreSQL | `psycopg2` is installed, but no setting points at PostgreSQL | Rule is wrong |
| render-examples/django | PostgreSQL, `DATABASE_URL` | the page the benchmark calls doesn't query the database; pages that do would fail | Warning is true, but it doesn't stop the app |
| heroku/java-getting-started | PostgreSQL | only its `/database` page connects | Warning is true, but it doesn't stop the app |

**To do in 0.16.3**, each with a test, and checked against the apps that do fail without their database or secret,
so that a real warning isn't lost:

1. A default in the code wins over a listing in `app.json` or an example file.
2. A name that is only in an example file, when the code never reads it, is something to review, not a missing setting.
3. A database driver that no setting or code uses is not a required database.
4. Tell "the app won't start" from "pages that use it will fail": the second is still shown, not as the first blocker.

## After the fix

The readiness check run again on the same projects, against the outcomes already recorded (nothing was deployed again):

| List | Correct warnings | False alarms | Missed failures | Correct all-clears |
| --- | --- | --- | --- | --- |
| 46 projects, before | 15 | 5 | 8 | 15 |
| 46 projects, after | 15 | 0 | 8 | 20 |
| Benchmark 4, before and after | 11 | 0 | 4 | 5 |
| Benchmark 5, before and after | 19 | 0 | 1 | 0 |

This is regression evidence: the rules were written from these five apps, so 0 of 20 says nothing about the rate on
projects PipelinePass hasn't seen. Benchmark 6 measures that.

## Review: a false negative in the first version

The first version of the fourth rule looked for signs of database use, and took their absence as proof. A Django
app with `connection.ensure_connection()` in `AppConfig.ready()` has no models or queries, so it was reported as "some
pages", though it doesn't start. The rule now works the other way round: the database stays required unless everything
that runs at startup is accounted for. Each case was run with Django 5.1, gunicorn and no database:

| At startup | What happened | Report |
| --- | --- | --- |
| nothing connects | starts, answers 200 | some pages |
| `ensure_connection()`, `connect()`, a cursor, or `migrate` in `ready()` | doesn't start | required |
| a connection while `wsgi.py` is imported | doesn't start | required |
| a connection while `urls.py` is imported | starts, every page answers 500 | required |
| a connection in `ready()` whose error is caught | starts, answers 200 | required (cautious) |

The three lists above were checked again with the stricter rule: the counts are the same.
