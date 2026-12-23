# Benchmark 4, first run

20 repositories chosen and answered on 2026-12-23 before any run (tests/realworld/benchmark-4.json), generator frozen at release 0.15.1 (390d747), run on dev at ee68f08 (workflow run 51364240125). Endpoints were defined per case before the run. This is the independent measurement; fixes made from it are measured in later files. Unedited output:

## PipelinePass on real repositories

| Measure | Cases | Result |
| Detection matches the expected answer | 20 | 17 (85%) |
| Image builds | 20 | 17 (85%) |
| Container starts (answers HTTP at all) | 20 | 7 (35%) |
| Expected endpoint answers correctly (defined per case before the run) | 20 | 4 (20%) |
| Application tests pass | 20 | 6 (30%) |
| Application has no tests | 20 | 6 (30%) |
| Application tests fail | 20 | 8 (40%) |
| **First-run pipeline and container success**, nothing changed by hand | 20 | 4 (20%) |
| ... apps that need no database, keys or flags | 8 | 4 (50%) |
| Infrastructure deployment succeeds | - | not measured |

| Case | Layout | Needs | Detection | First-run pipeline and container |
| amitshekhariitbhu/go-backend-clean-architecture | Gin, main in cmd/, settings read from a .env file by viper. It has only authenticated GET routes, so the JWT middleware's 401 is the expected answer | a .env file (it exits without one) and MongoDB | ✓ | ✗ no tests, run: no HTTP answer on port 8080 |
| bradtraversy/devconnector_2.0 | MERN: Express API at the root, React app in client/, no lockfile | config/default.json (not in the repository) with mongoURI and jwtSecret, and MongoDB | ✓ | ✗ no tests, run: no HTTP answer on port 3000 |
| callicoder/spring-boot-react-oauth2-social-login-demo/spring-social | Spring Boot API in spring-social/, React app in react-social/, Spring Security. Its GET routes need a login, so a 401 is the expected answer | MySQL and OAuth2 client secrets (Google, Facebook, GitHub) | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| contentful/the-example-app.nodejs | Express app started from bin/www, settings in a committed variables.env (public demo keys), npm test runs lint, unit, integration and Cypress tests | network access to Contentful's API | ✓ | ✗ tests fail (exit 1), / answers HTTP 302 (not accepted) |
| danielfsousa/express-rest-boilerplate | yarn.lock only; npm start runs apidoc first and then pm2 start, which exits | a .env with every variable in .env.example (dotenv-safe), and MongoDB | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 3000 |
| go-kratos/kratos-layout | Kratos layout: main in cmd/server with Wire, config in configs/ found by a relative -conf path, HTTP on 8000 and gRPC on 9000 from the config | MySQL and Redis, and the -conf flag | ✓ | ✗ no tests, run: no HTTP answer on port 8080 |
| gofiber/recipes/unit-test | Fiber v3 recipe with its own go.mod inside a repository of 90 recipes, go 1.27 in go.mod, port 3000 written in the code, has tests |  | ✓ | ✓ no tests, / answers HTTP 200 |
| gothinkster/django-realworld-example-app | Django 1.10 (2017) pinned, SQLite | a Python and Django from its time (Django 1.10 does not run on Python 3.12), and migrate | ✓ | ✗ tests fail (exit 1), run: no HTTP answer on port 8000 |
| healthchecks/healthchecks | a production Django app, SQLite by default, pycurl in requirements (needs libcurl headers to build), its own docker/ folder | ALLOWED_HOSTS (defaults to the host in SITE_ROOT, localhost) and its database tables (migrate) | ✓ | ✗ tests pass, / answers HTTP 400 (not accepted) |
| lujakob/nestjs-realworld-example-app | NestJS with both package-lock.json and yarn.lock, a committed dist/, npm start runs ts-node, port 3000 written in the code | MySQL, and src/config.ts and ormconfig.json created from their .example files | ✓ | ✗ tests fail (exit 1), build: image build failed |
| madhums/node-express-mongoose-demo | Express with Pug, its own Dockerfile and fly.toml; the start script runs nodemon in development mode | MongoDB | ✓ | ✗ tests fail (exit 1), build: image build failed |
| Massad/gin-boilerplate | Gin with HTML templates in public/, main.go at the root | a .env file (it exits without one) with signing secrets, PostgreSQL and Redis | ✓ | ✗ no tests, run: no HTTP answer on port 8080 |
| mjhea0/flaskr-tdd | app in a project/ package named by its Procfile, a SQLite file committed, black/flake8/pytest in requirements |  | ✓ | ✗ tests pass, / answers HTTP 500 (not accepted) |
| pallets/flask/examples/javascript | pyproject.toml only (flit), app object in a package __init__.py, inside the Flask repository |  | ✗ start "gunicorn --bind 0.0.0.0:8000 app:app" (expected js_example:app) | ✗ tests pass, run: no HTTP answer on port 8000 |
| quarkusio/quarkus-quickstarts/getting-started | Quarkus 4 (packaging quarkus, runs from target/quarkus-app/), inside a repository of quickstarts |  | ✓ | ✗ tests pass, run: no HTTP answer on port 8080 |
| rednafi/fastapi-nano | pyproject.toml and uv.lock only, app in svc/main.py, requires Python 3.13 or newer, Dockerfiles in dockerfiles/ |  | ✗ start "uvicorn main:app --host 0.0.0.0 --port 8000" (expected svc.main:app) | ✗ tests fail (exit 4), run: no HTTP answer on port 8000 |
| spring-guides/gs-serving-web-content/complete | Spring Boot with Thymeleaf and devtools, both a Maven and a Gradle build in one folder |  | ✓ | ✓ tests pass, /greeting answers HTTP 200 |
| spring-petclinic/spring-framework-petclinic | Spring Framework without Spring Boot, packaged as a war for a servlet container, in-memory database by default | a servlet container (Tomcat or Jetty) to run the war | ✗ framework spring (expected maven) | ✗ tests fail (exit 1), build: image build failed |
| vercel/next.js/examples/with-docker | Next.js example with pnpm-lock.yaml only, its own Dockerfiles, inside the Next.js repository |  | ✓ | ✓ no tests, / answers HTTP 200 |
| wsvincent/djangox | Django starter with django-allauth, requirements.txt and uv.lock, SQLite |  | ✓ | ✓ tests pass, / answers HTTP 200 |
