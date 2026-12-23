# Benchmark 4, after fixes (not independent)

The same 20 repositories as `benchmark-4-initial.md`, run on dev at `896b657` (0.16.0-dev, workflow run
51371737236) after fixes made *from* the first run. So this is not an independent measurement: the rules were
tuned on these cases. The honest test of the fixes is a fresh batch. The harness changed too: the image is now
built from the commit, as a separate CI job would build it (see `tests/realworld/README.md`).

| | First run (0.15.1) | After fixes |
| --- | --- | --- |
| Detection | 17 of 20 | 20 of 20 |
| First-run success | 4 of 20 | 5 of 20 |
| ... apps that need nothing PipelinePass doesn't provide | 4 of 8 | 5 of 8 |
| Containers answering HTTP | 7 | 9 |

What this run showed, from the job logs:

- **New successes:** flaskr-tdd (the harness fix) and pallets/flask's JavaScript example (detection).
- **fastapi-nano** now installs, starts and answers 200 on Python 3.14; it still counts as a failure because its
  own pytest settings point at a `tests/` folder that doesn't exist (exit 4).
- **quarkus getting-started:** the image build failed at `mvn dependency:go-offline`, before the new step: Maven
  couldn't resolve the Quarkus BOM from Maven Central in that job (it resolved in the first run). Run locally,
  the same pom resolves, and the generated build steps build it and answer `/hello` with HTTP 200. Counted as a
  failure here, as run.
- **gofiber unit-test:** its tests "failed" where the first run said "no tests". That was the Go fix doing its
  job: `go list` had been failing all along (git refuses a checkout owned by another user, as when a CI
  container runs as root on a mounted workspace) and the failure read as "no tests". Fixed after this run
  (`go list -buildvcs=false`): `go test` passed throughout.
- **healthchecks** (ALLOWED_HOSTS), **django-realworld** (Django 1.10), **madhums** (lockfile npm 11 rejects),
  **nestjs-realworld** (private registry) are now named before the deploy by the readiness check; they still
  fail here, as they would for a user who deploys anyway.

Unedited output:

## PipelinePass on real repositories

| Measure | Cases | Result |
|---|---|---|
| Detection matches the expected answer | 20 | 20 (100%) |
| Image builds | 20 | 16 (80%) |
| Container starts (answers HTTP at all) | 20 | 9 (45%) |
| Expected endpoint answers correctly (defined per case before the run) | 20 | 7 (35%) |
| Application tests pass | 20 | 6 (30%) |
| Application has no tests | 20 | 2 (10%) |
| Application tests fail | 20 | 12 (60%) |
| **First-run pipeline and container success**, nothing changed by hand | 20 | 5 (25%) |
| ... apps that need no database, keys or flags | 8 | 5 (63%) |
| Infrastructure deployment succeeds | - | not measured |

| Case | Layout | Needs | Detection | First-run pipeline and container |
|---|---|---|---|---|
| amitshekhariitbhu/go-backend-clean-architecture | Gin, main in cmd/, settings read from a .env file by viper. It has only authenticated GET routes, so the JWT middleware's 401 is the expected answer | a .env file (it exits without one) and MongoDB | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| bradtraversy/devconnector_2.0 | MERN: Express API at the root, React app in client/, no lockfile | config/default.json (not in the repository) with mongoURI and jwtSecret, and MongoDB | ✓ | ✗ no tests, run: no HTTP answer on port 3000 |
| callicoder/spring-boot-react-oauth2-social-login-demo/spring-social | Spring Boot API in spring-social/, React app in react-social/, Spring Security. Its GET routes need a login, so a 401 is the expected answer | MySQL and OAuth2 client secrets (Google, Facebook, GitHub) | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| contentful/the-example-app.nodejs | Express app started from bin/www, settings in a committed variables.env (public demo keys), npm test runs lint, unit, integration and Cypress tests | network access to Contentful's API | ✓ | ✗ tests fail (exit 1), / answers HTTP 302 (not accepted) |
| danielfsousa/express-rest-boilerplate | yarn.lock only; npm start runs apidoc first and then pm2 start, which exits | a .env with every variable in .env.example (dotenv-safe), and MongoDB | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 3000 |
| go-kratos/kratos-layout | Kratos layout: main in cmd/server with Wire, config in configs/ found by a relative -conf path, HTTP on 8000 and gRPC on 9000 from the config | MySQL and Redis, and the -conf flag | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| gofiber/recipes/unit-test | Fiber v3 recipe with its own go.mod inside a repository of 90 recipes, go 1.27 in go.mod, port 3000 written in the code, has tests |  | ✓ | ✗ tests fail (exit 1), / answers HTTP 200 |
| gothinkster/django-realworld-example-app | Django 1.10 (2017) pinned, SQLite | a Python and Django from its time (Django 1.10 does not run on Python 3.12), and migrate | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8000 |
| healthchecks/healthchecks | a production Django app, SQLite by default, pycurl in requirements (needs libcurl headers to build), its own docker/ folder | ALLOWED_HOSTS (defaults to the host in SITE_ROOT, localhost) and its database tables (migrate) | ✓ | ✗ tests pass, / answers HTTP 400 (not accepted) |
| lujakob/nestjs-realworld-example-app | NestJS with both package-lock.json and yarn.lock, a committed dist/, npm start runs ts-node, port 3000 written in the code | MySQL, and src/config.ts and ormconfig.json created from their .example files | ✓ | ✗ tests fail (exit 1), build: image build failed |
| madhums/node-express-mongoose-demo | Express with Pug, its own Dockerfile and fly.toml; the start script runs nodemon in development mode | MongoDB | ✓ | ✗ tests fail (exit 1), build: image build failed |
| Massad/gin-boilerplate | Gin with HTML templates in public/, main.go at the root | a .env file (it exits without one) with signing secrets, PostgreSQL and Redis | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| mjhea0/flaskr-tdd | app in a project/ package named by its Procfile, a SQLite file committed, black/flake8/pytest in requirements |  | ✓ | ✓ tests pass, / answers HTTP 200 |
| pallets/flask/examples/javascript | pyproject.toml only (flit), app object in a package __init__.py, inside the Flask repository |  | ✓ | ✓ tests pass, / answers HTTP 200 |
| quarkusio/quarkus-quickstarts/getting-started | Quarkus 4 (packaging quarkus, runs from target/quarkus-app/), inside a repository of quickstarts |  | ✓ | ✗ tests fail (exit 1), build: image build failed |
| rednafi/fastapi-nano | pyproject.toml and uv.lock only, app in svc/main.py, requires Python 3.13 or newer, Dockerfiles in dockerfiles/ |  | ✓ | ✗ tests fail (exit 4), / answers HTTP 200 |
| spring-guides/gs-serving-web-content/complete | Spring Boot with Thymeleaf and devtools, both a Maven and a Gradle build in one folder |  | ✓ | ✓ tests pass, /greeting answers HTTP 200 |
| spring-petclinic/spring-framework-petclinic | Spring Framework without Spring Boot, packaged as a war for a servlet container, in-memory database by default | a servlet container (Tomcat or Jetty) to run the war | ✓ | ✗ tests pass, build: image build failed |
| vercel/next.js/examples/with-docker | Next.js example with pnpm-lock.yaml only, its own Dockerfiles, inside the Next.js repository |  | ✓ | ✓ no tests, / answers HTTP 200 |
| wsvincent/djangox | Django starter with django-allauth, requirements.txt and uv.lock, SQLite |  | ✓ | ✓ tests pass, / answers HTTP 200 |
