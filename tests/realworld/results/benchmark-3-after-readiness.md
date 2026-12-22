# Benchmark 3, re-run after the readiness work

The same 20 repositories at the same commits as `benchmark-3-initial.md`, run again on dev at e7a919f (workflow run 51012234560).
This is **not** an independent measurement: the fixes were made after looking at these repositories' failures. It is scored stage by stage, as `summary.mjs` now does; this list was made before endpoints were defined per case, so it uses GET / answering 2xx.

What changed since the first run: Flask application factories are detected (pallets tutorial detection now ✓); a port written in the code is used (nginx-golang now ✓). ardanlabs/service still counts as a detection miss: with several programs PipelinePass now asks you to choose instead of guessing, and the harness doesn't choose. The two Google Cloud samples still fail their own tests (the readiness table now names `GOOGLE_CLOUD_PROJECT`; tests are never skipped). NestJS still can't create its lockfile (the helper now explains the conflict; it never forces it). The Flask tutorial still has only pyproject.toml.

Unedited output:

## PipelinePass on real repositories
| Measure | Cases | Result |
| Detection matches the expected answer | 20 | 18 (90%) |
| Image builds | 20 | 15 (75%) |
| Container starts (answers HTTP at all) | 20 | 10 (50%) |
| Expected endpoint answers correctly (GET / answering 2xx: a default, not defined before the run) | 20 | 9 (45%) |
| Application tests pass | 20 | 2 (10%) |
| Application has no tests | 20 | 6 (30%) |
| Application tests fail | 20 | 10 (50%) |
| **First-run pipeline and container success**, nothing changed by hand | 20 | 7 (35%) |
| ... apps that need no database, keys or flags | 10 | 6 (60%) |
| Infrastructure deployment succeeds | - | not measured |
| Case | Layout | Needs | Detection | First-run pipeline and container |
| ardanlabs/service | several services under api/, vendored, a newer Go than the image | PostgreSQL and the auth service | ✗ framework std (expected custom); build path . (expected ./api/services/sales) | ✗ no tests, build: image build failed |
| callicoder/spring-boot-mysql-rest-api-tutorial | Spring Boot 2.5, Maven wrapper | MySQL (hard-coded to localhost) | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| docker/awesome-compose/django/app | Django on SQLite, its own Dockerfile |  | ✓ | ✓ no tests, / answers HTTP 200 |
| docker/awesome-compose/fastapi | app package in app/, its own Dockerfile for a newer Python |  | ✓ | ✓ no tests, / answers HTTP 200 |
| docker/awesome-compose/nginx-golang/backend | chi router; listens on port 80 whatever PORT says | port 80 instead of PORT | ✓ | ✓ no tests, / answers HTTP 200 |
| docker/awesome-compose/react-express-mysql/backend | entry in src/index.js, a .yarnrc.yml next to package-lock.json, its own Dockerfile | MySQL | ✓ | ✗ tests fail (exit 1), / answers HTTP 500 (not accepted) |
| docker/awesome-compose/spring-postgres/backend | Spring Boot 4, its own Dockerfile, no Maven wrapper | PostgreSQL (host db) | ✓ | ✗ tests fail (exit 1), build: image build failed |
| fastify/demo | Fastify (no PipelinePass framework), TypeScript, no lockfile; the start script builds first | MySQL and its settings | ✓ | ✗ tests fail (exit 9), run: no HTTP answer on port 3000 |
| GoogleCloudPlatform/golang-samples/run/helloworld | its own go.mod inside a monorepo that has one at the root too, its own Dockerfile |  | ✓ | ✓ no tests, / answers HTTP 200 |
| GoogleCloudPlatform/java-docs-samples/run/helloworld | a sample in a large monorepo whose pom.xml inherits a shared parent, its own Dockerfile, no Maven wrapper |  | ✓ | ✓ tests pass, / answers HTTP 200 |
| GoogleCloudPlatform/nodejs-docs-samples/run/helloworld | a sample in a large monorepo, no lockfile, its own Dockerfile, npm test runs system tests against Google Cloud |  | ✓ | ✗ tests fail (exit 1), / answers HTTP 200 |
| GoogleCloudPlatform/python-docs-samples/run/helloworld | a sample in a large monorepo, its own Dockerfile, gunicorn pinned |  | ✓ | ✗ tests fail (exit 2), / answers HTTP 200 |
| gothinkster/flask-realworld-example-app | requirements.txt only includes requirements/prod.txt, mostly unpinned with 2017 pins (SQLAlchemy 1.1.9), app from a factory in autoapp.py, a Pipfile too | PostgreSQL (DATABASE_URL defaults to one on localhost) | ✓ | ✗ tests fail (exit 4), run: no HTTP answer on port 8000 |
| nestjs/nest/sample/01-cats-app | a sample inside the NestJS repository, no lockfile, Vitest |  | ✓ | ✗ prepare: npm install --package-lock-only failed |
| pallets/flask/examples/tutorial | pyproject.toml only (no requirements.txt), an app factory, inside the Flask repository |  | ✓ | ✗ prepare: setup helper stops: no requirements.txt |
| qiangxue/go-rest-api | main in cmd/server, config files in config/, go 1.13 in go.mod | PostgreSQL (the DSN in config/local.yml) | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| santiq/bulletproof-nodejs | TypeScript, built by heroku-postbuild; the start script runs nodemon | MongoDB and JWT_SECRET | ✗ framework generic (expected express) | ✗ tests fail (exit 1), build: image build failed |
| spring-guides/gs-spring-boot/complete | both a Maven and a Gradle build in one folder |  | ✓ | ✓ tests pass, / answers HTTP 200 |
| testdrivenio/django-on-docker/app | app in app/, its own Dockerfiles and entrypoint scripts | DJANGO_ALLOWED_HOSTS (it crashes without it) and SECRET_KEY; PostgreSQL optional (SQLite by default) | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8000 |
| vercel/next.js/examples/hello-world | an example inside the Next.js repository, no lockfile, next.config.ts |  | ✓ | ✓ no tests, / answers HTTP 200 |

## After pyproject.toml support (dev f107d22, workflow run 51055885448)

Same 20 repositories again; still not an independent measurement. pallets/flask/examples/tutorial now installs from pyproject.toml, its tests pass in the generated CI step, and the image builds and starts. It answers HTTP 500: its SQLite tables exist only after `flask init-db`, which nothing runs (the readiness table flags its SQLite file). So it still isn't a success.

| Measure | Cases | Result |
| Detection matches the expected answer | 20 | 18 (90%) |
| Image builds | 20 | 16 (80%) |
| Container starts (answers HTTP at all) | 20 | 11 (55%) |
| Expected endpoint answers correctly (GET / answering 2xx: a default, not defined before the run) | 20 | 9 (45%) |
| Application tests pass | 20 | 3 (15%) |
| Application has no tests | 20 | 6 (30%) |
| Application tests fail | 20 | 10 (50%) |
| **First-run pipeline and container success**, nothing changed by hand | 20 | 7 (35%) |
| ... apps that need no database, keys or flags | 10 | 6 (60%) |
| Infrastructure deployment succeeds | - | not measured |
| Case | Layout | Needs | Detection | First-run pipeline and container |
