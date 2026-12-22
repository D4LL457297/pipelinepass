# Benchmark 3: first run (unedited)

Run [51005870429](https://github.com/D4LL457297/pipelinepass/actions/runs/51005870429), 2026-12-22, cases
`tests/realworld/benchmark-3.json` (expected answers committed before the run), generator frozen at release
0.13.0 (`206a0f6`). The table below is the run's own summary, copied as it was printed.

| | Cases | Result |
|---|---|---|
| Detection matches the expected answer | 20 | 17 (85%) |
| First deploy succeeds, nothing changed by hand | 20 apps | 6 (30%) |
| ... apps that need no database, keys or flags | 10 apps | 6 (60%) |

| Case | Layout | Needs | Detection | First deploy |
|---|---|---|---|---|
| ardanlabs/service | several services under api/, vendored, a newer Go than the image | PostgreSQL and the auth service | ✗ framework std (expected custom); build path . (expected ./api/services/sales) | ✗ no tests (warning), build: image build failed |
| callicoder/spring-boot-mysql-rest-api-tutorial | Spring Boot 2.5, Maven wrapper | MySQL (hard-coded to localhost) | ✓ | ✗ test step fails (exit 1), run: no HTTP answer on port 8080 |
| docker/awesome-compose/django/app | Django on SQLite, its own Dockerfile |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| docker/awesome-compose/fastapi | app package in app/, its own Dockerfile for a newer Python |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| docker/awesome-compose/nginx-golang/backend | chi router; listens on port 80 whatever PORT says | port 80 instead of PORT | ✓ | ✗ no tests (warning), run: no HTTP answer on port 8080 |
| docker/awesome-compose/react-express-mysql/backend | entry in src/index.js, a .yarnrc.yml next to package-lock.json, its own Dockerfile | MySQL | ✓ | ✗ test step fails (exit 1), answers HTTP 500 |
| docker/awesome-compose/spring-postgres/backend | Spring Boot 4, its own Dockerfile, no Maven wrapper | PostgreSQL (host db) | ✓ | ✗ test step fails (exit 1), build: image build failed |
| fastify/demo | Fastify (no PipelinePass framework), TypeScript, no lockfile; the start script builds first | MySQL and its settings | ✓ | ✗ test step fails (exit 9), run: no HTTP answer on port 3000 |
| GoogleCloudPlatform/golang-samples/run/helloworld | its own go.mod inside a monorepo that has one at the root too, its own Dockerfile |  | ✓ | ✓ no tests (warning), answers HTTP 200 |
| GoogleCloudPlatform/java-docs-samples/run/helloworld | a sample in a large monorepo whose pom.xml inherits a shared parent, its own Dockerfile, no Maven wrapper |  | ✓ | ✓ tests pass, answers HTTP 200 |
| GoogleCloudPlatform/nodejs-docs-samples/run/helloworld | a sample in a large monorepo, no lockfile, its own Dockerfile, npm test runs system tests against Google Cloud |  | ✓ | ✗ test step fails (exit 1), answers HTTP 200 |
| GoogleCloudPlatform/python-docs-samples/run/helloworld | a sample in a large monorepo, its own Dockerfile, gunicorn pinned |  | ✓ | ✗ test step fails (exit 2), answers HTTP 200 |
| gothinkster/flask-realworld-example-app | requirements.txt only includes requirements/prod.txt, mostly unpinned with 2017 pins (SQLAlchemy 1.1.9), app from a factory in autoapp.py, a Pipfile too | PostgreSQL (DATABASE_URL defaults to one on localhost) | ✓ | ✗ test step fails (exit 4), run: no HTTP answer on port 8000 |
| nestjs/nest/sample/01-cats-app | a sample inside the NestJS repository, no lockfile, Vitest |  | ✓ | ✗ prepare: npm install --package-lock-only failed |
| pallets/flask/examples/tutorial | pyproject.toml only (no requirements.txt), an app factory, inside the Flask repository |  | ✗ start "gunicorn --bind 0.0.0.0:8000 app:app" (expected flaskr:create_app()) | ✗ prepare: setup helper stops: no requirements.txt |
| qiangxue/go-rest-api | main in cmd/server, config files in config/, go 1.13 in go.mod | PostgreSQL (the DSN in config/local.yml) | ✓ | ✗ test step fails (exit 1), run: no HTTP answer on port 8080 |
| santiq/bulletproof-nodejs | TypeScript, built by heroku-postbuild; the start script runs nodemon | MongoDB and JWT_SECRET | ✗ framework generic (expected express) | ✗ test step fails (exit 1), build: image build failed |
| spring-guides/gs-spring-boot/complete | both a Maven and a Gradle build in one folder |  | ✓ | ✓ tests pass, answers HTTP 200 |
| testdrivenio/django-on-docker/app | app in app/, its own Dockerfiles and entrypoint scripts | DJANGO_ALLOWED_HOSTS (it crashes without it) and SECRET_KEY; PostgreSQL optional (SQLite by default) | ✓ | ✗ test step fails (exit 1), run: no HTTP answer on port 8000 |
| vercel/next.js/examples/hello-world | an example inside the Next.js repository, no lockfile, next.config.ts |  | ✓ | ✓ no tests (warning), answers HTTP 200 |

## The six measures, from the table above

Counted per case, each stage only for the cases that reached it. "Tests passed" counts the repository's own
tests run by the generated test step; a repository with no tests passes that step with a warning.

| Measure | Result |
|---|---|
| 1. Correct detection | 17 of 20 (85%) |
| 2. Image built | 15 of 20 (75%); 2 stopped before the build (setup), 3 builds failed |
| 3. Application tests passed | 2 of 20 ran and passed; 6 had no tests (warning only); 10 failed; 2 never ran |
| 4. Application started (any HTTP answer) | 9 of 20 (45%) |
| 5. Expected endpoint response (HTTP 2xx) | 8 of 20 (40%) |
| 6. Infrastructure deployment | not measured: this harness runs the container locally, it deploys nowhere |

## Why the self-contained apps failed (4 of 10)

| Case | Stage | Cause |
|---|---|---|
| GoogleCloudPlatform/python-docs-samples/run/helloworld | test step | `e2e_test.py` reads `os.environ["GOOGLE_CLOUD_PROJECT"]` when pytest imports it (exit 2). The app itself answers HTTP 200. |
| GoogleCloudPlatform/nodejs-docs-samples/run/helloworld | test step | Its system tests need `GOOGLE_CLOUD_PROJECT` ("env var not found"). The app itself answers HTTP 200. |
| nestjs/nest/sample/01-cats-app | setup | No lockfile; creating one fails: `npm install --package-lock-only` stops with ERESOLVE (`@nestjs/schematics` wants TypeScript 6, the project pins 5.9.3). |
| pallets/flask/examples/tutorial | detection and setup | pyproject.toml only: a known unsupported setup (no requirements.txt); the app factory isn't detected either. |
