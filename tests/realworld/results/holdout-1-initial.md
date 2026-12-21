# Holdout batch, first run (before any correction)

- Generator frozen at 752d348 (the harness commit 0437881 changed nothing it generates).
- Run: https://github.com/D4LL457297/pipelinepass/actions/runs/50854364769 (GitHub's runners, 2026-12-21).
- Expected answers were written into holdout.json before this run. Success means the generated test step passes or finds no tests, the image builds, and the app answers HTTP below 500 on its port.

| | Cases | Result |
| --- | --- | --- |
| Detection matches the expected answer | 20 | 17 (85%) |
| First deploy succeeds, nothing changed by hand | 20 apps | 7 (35%) |
| ... apps that need no database, keys or flags | 10 apps | 7 (70%) |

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
| jhipster/jhipster-sample-app-gradle | Gradle with an Angular front end and a package.json at the root | MySQL (production profile) | ✗ language node (expected java) | ✗ tests pass, run: no HTTP answer on port 3000 |
| jonashackt/spring-boot-vuejs | multi-module Maven: backend/ and a Vue frontend/ built by Maven |  | ✓ | ✗ test step fails (exit 1), build: image build failed |
| mdn/django-locallibrary-tutorial | Django on SQLite; its Procfile migrates before starting |  | ✓ | ✓ tests pass, answers HTTP 301 |
| miguelgrinberg/flasky | requirements.txt points into requirements/, its own Dockerfile (Python 3.6), 2017 pins |  | ✗ start "gunicorn --bind 0.0.0.0:8000 app:app" (expected flasky:app) | ✗ test step fails (exit 1), build: image build failed |
| nextauthjs/next-auth-example | its own Dockerfile, no lockfile | AUTH_SECRET and sign-in provider keys | ✓ | ✗ no tests (warning), build: image build failed |
| nsidnev/fastapi-realworld-example-app | Poetry pyproject.toml only, no requirements.txt, its own Dockerfile | PostgreSQL | ✓ | ✗ prepare: setup helper stops: no requirements.txt |
| remix-run/indie-stack | Remix (no PipelinePass framework), its own Dockerfile, no lockfile, Prisma | SESSION_SECRET and DATABASE_URL | ✓ | ✗ test step fails (exit 1), build: image build failed |
| sahat/hackathon-starter | engines asks for Node 26, start script compiles SCSS first | MongoDB and API keys | ✓ | ✗ test step fails (exit 1), build: image build failed |
| spring-petclinic/spring-petclinic-rest | Spring Boot 4, in-memory database by default |  | ✓ | ✓ tests pass, answers HTTP 404 |
| testdrivenio/flask-on-docker/services/web | app in services/web next to nginx, its own Dockerfiles, app object in a package |  | ✗ framework django (expected flask); start "gunicorn --bind 0.0.0.0:8000 web.wsgi" (expected manage:app) | ✗ test step fails (exit 2), run: no HTTP answer on port 8000 |
| umputun/remark42/backend | Go module in backend/, vendored, main in app/ | the server command with REMARK_URL and SECRET | ✓ | ✗ no tests (warning), run: no HTTP answer on port 8080 |
| zhashkevych/todo-app | main package in cmd/, library code at the root, its own Dockerfile | PostgreSQL | ✓ | ✗ test step fails (exit 1), run: no HTTP answer on port 8080 |
