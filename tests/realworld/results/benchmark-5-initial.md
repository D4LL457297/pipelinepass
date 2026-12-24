<!-- Benchmark 5, first run: realworld run 51551149476 on f2fdb33 (release 0.16.1, harness changes only), 2026-12-24. The job's summary, unedited. -->

## PipelinePass on real repositories

| Measure | Cases | Result |
|---|---|---|
| Detection matches the expected answer | 20 | 15 (75%) |
| Image builds | 20 | 8 (40%) |
| Container starts (answers HTTP at all) | 20 | 0 (0%) |
| Expected endpoint answers correctly (defined per case before the run) | 20 | 0 (0%) |
| Application tests pass | 20 | 0 (0%) |
| Application has no tests | 20 | 3 (15%) |
| Application tests fail | 20 | 16 (80%) |
| **First-run pipeline and container success**, nothing changed by hand | 20 | 0 (0%) |
| ... apps that need no database, keys or flags | 2 | 0 (0%) |
| Infrastructure deployment succeeds | - | not measured |

### Did the readiness check predict the first run?

Predicted a failure: the report stopped the deploy (unsupported) or listed something required as missing (config). Predicted success: ready, or warnings only (review).

| | First run failed | First run succeeded |
|---|---|---|
| **Predicted a failure** | 17 correct warnings | 0 false alarms |
| **Predicted success** | 3 missed failures | 0 correct all-clears |

Failures predicted: 17 of 20 (85%). Warnings that were right: 17 of 17 (100%). All-clears that were right: 0 of 3 (0%).

| Verdict | Cases | First run succeeded |
|---|---|---|
| unsupported | 5 | 0 |
| config | 12 | 0 |
| review | 3 | 0 |

| Case | Layout | Needs | Detection | Readiness, before the run | First-run pipeline and container |
|---|---|---|---|---|---|
| AlistGo/alist | a Go CLI app (cobra) at the root that embeds a web front end from public/dist, Go 1.26 | the `server` argument (without it, it prints help and exits); it listens on 5244 from the config it writes on first run, not PORT | ✓ | config: PostgreSQL connection; MySQL connection | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| apache/superset | a very large Flask app (FLASK_APP=superset.app:create_app() in .flaskenv), pyproject.toml with requirements/*.txt, a separate front end in superset-frontend | SUPERSET_SECRET_KEY (it refuses the default outside debug), its metadata database (superset db upgrade and init), and the front-end build | ✗ start "gunicorn --bind 0.0.0.0:8000 app:app" (expected superset.app) | config: Startup command; SQLite; Database tables; ... | ✗ tests fail (exit 1), build: image build failed |
| bookorbit/bookorbit | a pnpm workspace (client, server, packages, workers): NestJS server in server/ with Drizzle, Node 24, pnpm 12 | PostgreSQL, JWT_SECRET and SETUP_BOOTSTRAP_TOKEN, and its migrations | ✗ framework generic (expected nest) | unsupported: pnpm workspace; Application secret: JWT_SECRET; POSTGRES_USER; ... | ✗ tests fail (exit 127), run: no HTTP answer on port 3000 |
| ChatGPTNextWeb/NextChat | Next.js 14 with Yarn 1, standalone output, its test script runs Jest in watch mode |  | ✓ | review: npm, not Yarn; 55 settings to review | ✗ tests fail (exit 1), run: no HTTP answer on port 3000 |
| create-go-app/fiber-go-template | Fiber app at the root, godotenv/autoload (a missing .env is not fatal) | SERVER_HOST and SERVER_PORT (it listens where they say), PostgreSQL with its tables (platform/migrations), and the JWT keys in .env.example | ✓ | config: PostgreSQL connection; MySQL connection; Redis connection; ... | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| elunez/eladmin/eladmin | multi-module Maven backend (its README names eladmin/), Spring Boot 2.7 on Java 8, the app module is eladmin-server | MySQL with its schema (sql/), Redis; it listens on 8000 from application.yml, not PORT | ✓ | unsupported: Multi-module Maven | ✗ no tests, build: image build failed |
| Evil0ctal/Douyin_TikTok_Download_API | FastAPI in src/dtk with an app factory (create_app), pyproject.toml (hatchling) and uv.lock, Python 3.12 or 3.13 | a secret key (refused when empty), PostgreSQL and Redis (its startup reads a settings table), and its Alembic migrations | ✗ start "uvicorn main:app --host 0.0.0.0 --port 8000" (expected dtk.api.app) | config: Startup command; Lockfile not used; src layout; ... | ✗ tests fail (exit 1), run: no HTTP answer on port 8000 |
| flipped-aurora/gin-vue-admin/server | Gin API in server/ (its README names it) beside a Vue front end in web/, config.yaml committed, Go 1.26 | it listens on 8888 from config.yaml, not PORT; MySQL for anything past its setup page | ✓ | config: PostgreSQL connection; MySQL connection; MongoDB connection; ... | ✗ tests fail (exit 1), run: no HTTP answer on port 8080 |
| getsentry/sentry | a very large Django app run through its own CLI (sentry run web), Python 3.13 from .python-version, uv.lock, a pnpm front end at the root | a configuration made by `sentry init`, PostgreSQL, Redis, Kafka, ClickHouse and Snuba, and its migrations | ✓ | config: Startup command; src layout; SQLite; ... | ✗ tests fail (exit 1), run: no HTTP answer on port 8000 |
| ghostfolio/ghostfolio | an Nx workspace with one npm lockfile: NestJS API (apps/api) and Angular client built together by build:production, Prisma, Node 22 | PostgreSQL and Redis, DATABASE_URL, JWT_SECRET_KEY and ACCESS_TOKEN_SALT, and its Prisma migrations | ✓ | config: Database tables; Application secret: JWT_SECRET_KEY; DATABASE_URL; ... | ✗ tests fail (exit 1), build: image build failed |
| HabitRPG/habitica | a large Express app (website/server) with a Vue client, npm lockfile, Node 26, a postinstall that runs gulp and installs the client, `npm start` is node --watch | config.json created from config.json.example, and MongoDB | ✓ | unsupported: Node.js 26; ... | ✗ tests fail (exit 127), build: image build failed |
| kyantech/Palmr | a root image that runs a Fastify API (apps/server), a Next.js web app (apps/web) and MinIO under supervisor; the root package.json only sets up Husky; each app has its own pnpm lockfile | its SQLite database created by Prisma, and storage settings (ENABLE_S3, DISABLE_FILESYSTEM_ENCRYPTION) | ✓ | review: Startup command; npm, not pnpm; 4 settings to review | ✗ tests fail (exit 127), build: image build failed |
| linlinjava/litemall | multi-module Maven build, Spring Boot 2.1 on Java 8, the runnable jar is litemall-all/target/litemall-all-0.1.0-exec.jar | MySQL with its schema | ✓ | unsupported: Multi-module Maven; ... | ✗ no tests, build: image build failed |
| linnovate/mean | Express API (server/) serving an Angular 15 build, `npm start` runs nodemon and ng build --watch together; it listens on SERVER_PORT (4040), not PORT | JWT_SECRET and MONGO_HOST (validated at start), and MongoDB | ✓ | config: npm, not Yarn; Start script runs nodemon; MongoDB connection; ... | ✗ prepare: npm install --package-lock-only failed |
| OldSmokeGun/go-scaffold | Echo app with main in cmd/, Wire, a Taskfile build | the `server` argument, etc/config.yaml created from config.yaml.example; it listens on 9527 from that file, not PORT | ✓ | config: SQLite; PostgreSQL connection; MySQL connection; ... | ✗ tests fail (exit 1), build: image build failed |
| paperless-ngx/paperless-ngx | a production Django app in src/ (manage.py there), pyproject.toml and uv.lock at the root, Python 3.11+, an Angular front end in src-ui, OCR tools in its own image | PAPERLESS_SECRET_KEY (it refuses to start without one), its database tables (migrate), Redis for its task queue, and OCR system packages (tesseract, ghostscript) for its tests | ✗ start "gunicorn --bind 0.0.0.0:8000 paperless_ngx.wsgi" (expected paperless.) | config: Startup command; Lockfile not used; src layout; ... | ✗ tests fail (exit 1), build: image build failed |
| simple-login/app | a Flask app (wsgi.py, gunicorn in its image), pyproject.toml and uv.lock, Python 3.12 from .python-version | the variables in example.env (URL, EMAIL_DOMAIN, DB_URI, FLASK_SECRET, a DKIM key and more: read with os.environ[...] at import), PostgreSQL and its migrations | ✓ | config: Lockfile not used; Database tables; PostgreSQL connection; ... | ✗ tests fail (exit 1), build: image build failed |
| tess1o/geopulse | a root Maven aggregator of backend (Quarkus 3 on Java 25) and frontend (Vue) | PostgreSQL with PostGIS (GEOPULSE_POSTGRES_URL and its credentials), and JWT key files made by generate-keys.sh | ✓ | config: PostgreSQL connection; 106 settings to review | ✗ tests fail (exit 1), build: image build failed |
| Zeyi-Lin/HivisionIDPhotos | a FastAPI API (deploy_api.py) beside a Gradio UI (app.py, which its own image runs), OpenCV and ONNX Runtime | fastapi and uvicorn, which are in requirements-app.txt rather than requirements.txt, and model weights fetched by a script (for requests, not for /docs) | ✗ framework flask (expected fastapi); start "gunicorn --bind 0.0.0.0:8000 app:app" (expected deploy_api:app) | review: Startup command; Python 3.10; 4 settings to review | ✗ no tests, run: no HTTP answer on port 8000 |
| zfile-dev/zfile | Spring Boot on Java 25, one Maven module, SQLite by default; its web front end is a separate repository copied into static/ |  | ✓ | unsupported: Java 25; ... | ✗ tests fail (exit 125), build: image build failed |
##[group]Run actions/upload-artifact@v6
with:
  name: rw-all
  path: out/*.json
  if-no-files-found: warn
  compression-level: 6
  overwrite: false
  include-hidden-files: false
env:
  RW_CASES: benchmark-5.json
##[endgroup]
With the provided path, there will be 20 files uploaded
Artifact name is valid!
Root directory input is valid!
Beginning upload of artifact content to blob storage
Uploaded bytes 33918
Finished uploading artifact content to blob storage!
SHA256 digest of uploaded artifact zip is b43dfd595cce99b5b9a78b8de0646757d1b2f790659772df41829cebc6df737b
Finalizing artifact upload
Artifact rw-all.zip successfully finalized. Artifact ID 17754139858
Artifact rw-all has been successfully uploaded! Final size is 33918 bytes. Artifact ID is 17754139858
Artifact download URL: https://github.com/D4LL457297/pipelinepass/actions/runs/51551149476/artifacts/17754139858
Post job cleanup.
[command]/usr/bin/git version
git version 2.56.1
Temporarily overriding HOME='/home/runner/work/_temp/a9a3785e-3f1b-408d-97d5-c1319012ecbf' before making global git config changes
Adding repository directory to the temporary git global config as a safe directory
[command]/usr/bin/git config --global --add safe.directory /home/runner/work/pipelinepass/pipelinepass
[command]/usr/bin/git config --local --name-only --get-regexp core\.sshCommand
[command]/usr/bin/git submodule foreach --recursive sh -c "git config --local --name-only --get-regexp 'core\.sshCommand' && git config --local --unset-all 'core.sshCommand' || :"
[command]/usr/bin/git config --local --name-only --get-regexp http\.https\:\/\/github\.com\/\.extraheader
http.https://github.com/.extraheader
[command]/usr/bin/git config --local --unset-all http.https://github.com/.extraheader
[command]/usr/bin/git submodule foreach --recursive sh -c "git config --local --name-only --get-regexp 'http\.https\:\/\/github\.com\/\.extraheader' && git config --local --unset-all 'http.https://github.com/.extraheader' || :"
[command]/usr/bin/git config --local --name-only --get-regexp ^includeIf\.gitdir:
[command]/usr/bin/git submodule foreach --recursive git config --local --show-origin --name-only --get-regexp remote.origin.url
