# Holdout batch, second run (after the fixes made from the first)

- Generator at 6ce7427: the fixes listed under the holdout batch in CHANGELOG.md. These cases count as tuned from here on; the honest measure is holdout-1-initial.md.
- Run: https://github.com/D4LL457297/pipelinepass/actions/runs/50856839672 (2026-12-21).
- remix-run/indie-stack is missing from the table below: its job hit the 40-minute limit (it needs SESSION_SECRET and DATABASE_URL, and failed in the first run). Counted as a failure, the totals are detection 20 of 20, first deploy 9 of 20 (45%), and 8 of 10 (80%) for apps that need no database, keys or flags.
- The original 46 cases at the same commit: detection 46 of 46, first deploy 22 of 43, 21 of 25 without external needs (unchanged): https://github.com/D4LL457297/pipelinepass/actions/runs/50856825966.

| | Cases | Result |
| --- | --- | --- |
| Detection matches the expected answer | 19 | 19 (100%) |
| First deploy succeeds, nothing changed by hand | 19 apps | 9 (47%) |
| ... apps that need no database, keys or flags | 10 apps | 8 (80%) |

| Case | Layout | Needs | Detection | First deploy |
| --- | --- | --- | --- | --- |
| bradtraversy/proshop_mern | backend/ and frontend/ in one repository, started from the root package.json | MongoDB | ✓ | ✗ no tests (warning), run: no HTTP answer on port 3000 |
| digitalocean/sample-django | standard | DATABASE_URL, or DEVELOPMENT_MODE=True for SQLite | ✓ | ✗ test step fails (exit 1), run: no HTTP answer on port 8000 |
| digitalocean/sample-flask | gunicorn config file in the Procfile |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| digitalocean/sample-golang | standard |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| digitalocean/sample-nodejs | yarn.lock, no package-lock.json; entry in bin/www |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| digitalocean/sample-spring-boot | its own Dockerfile, no Maven wrapper |  | ✓ | ✓ tests pass, answers HTTP 200 |
| evrone/go-clean-template | cmd/app, its own Dockerfile, a newer Go than the image | PostgreSQL and RabbitMQ | ✓ | ✗ no tests (warning), run: no HTTP answer on port 8080 |
| heroku/node-js-sample | 2015 Express app, no lockfile |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| jhipster/jhipster-sample-app-gradle | Gradle with an Angular front end and a package.json at the root | MySQL (production profile) | ✓ | ✓ tests pass, answers HTTP 200 |
| jonashackt/spring-boot-vuejs | multi-module Maven: backend/ and a Vue frontend/ built by Maven |  | ✓ | ✗ test step fails (exit 1), build: image build failed |
| mdn/django-locallibrary-tutorial | Django on SQLite; its Procfile migrates before starting |  | ✓ | ✓ tests pass, answers HTTP 301 |
| miguelgrinberg/flasky | requirements.txt points into requirements/, its own Dockerfile (Python 3.6), 2017 pins |  | ✓ | ✗ test step fails (exit 1), build: image build failed |
| nextauthjs/next-auth-example | its own Dockerfile, no lockfile | AUTH_SECRET and sign-in provider keys | ✓ | ✗ no tests (warning), build: image build failed |
| nsidnev/fastapi-realworld-example-app | Poetry pyproject.toml only, no requirements.txt, its own Dockerfile | PostgreSQL | ✓ | ✗ prepare: setup helper stops: no requirements.txt |
| sahat/hackathon-starter | engines asks for Node 26, start script compiles SCSS first | MongoDB and API keys | ✓ | ✗ test step fails (exit 1), build: image build failed |
| spring-petclinic/spring-petclinic-rest | Spring Boot 4, in-memory database by default |  | ✓ | ✓ tests pass, answers HTTP 404 |
| testdrivenio/flask-on-docker/services/web | app in services/web next to nginx, its own Dockerfiles, app object in a package |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| umputun/remark42/backend | Go module in backend/, vendored, main in app/ | the server command with REMARK_URL and SECRET | ✓ | ✗ no tests (warning), run: no HTTP answer on port 8080 |
| zhashkevych/todo-app | main package in cmd/, library code at the root, its own Dockerfile | PostgreSQL | ✓ | ✗ test step fails (exit 1), run: no HTTP answer on port 8080 |
