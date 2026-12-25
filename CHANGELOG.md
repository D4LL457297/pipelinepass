# Changelog

Versions follow `MAJOR.MINOR.PATCH`. While PipelinePass is in beta the major version stays `0`:
new features bump the middle number, fixes bump the last one. Every release is a git tag and a
GitHub Release; the live site shows its version in the footer.

## Unreleased (0.16.4)

Node.js projects:

- **pnpm (8 to 12) and Yarn 1 projects install with their own package manager**, from their own lockfile, in the CI tests and in
  the image. It's detected, and can be changed under Customize. Yarn 2 and later, and Bun, still install with npm, and the report says so.
- **Install scripts that read your files** (`prisma generate` in `postinstall`) or need `.npmrc` settings work: the image copies
  your source before it installs. Scripts that run Git, and packages that are compiled, get Git and a compiler while installing.
- **Named before the first build**: an install script that needs the Git repository, scripts that call a package manager the
  image doesn't have, a `devEngines` rule that stops npm, packages from the workspace around the folder, and packages that can't
  be installed on Node.js 24 or Alpine Linux.
- **`next.config` that loads a development package** is reported: `next start` reads it again, without those packages.
- **A top folder that only holds other apps** is recognised, and the report lists the folders to choose from.

Projects that install with npm and need none of this get exactly the same files as before.

## Unreleased (0.16.3)

Fewer false alarms: in our 46-project list, 5 of the 20 apps that worked on their first run had been told that something
required was missing. Each cause is a rule now, with a test for the case that must still be a requirement.

- **A default in the code counts**, also when `app.json` or an example file lists the same setting.
- **A setting only an example file mentions** is listed for review, not as missing, when no code reads it.
- **A database driver nothing uses** (psycopg2 installed, SQLite in the settings) no longer makes PostgreSQL required.
- **"Some pages need it" is told apart from "it won't start".** A Django project with no models or queries, or a Spring app that
  only uses JDBC on request, starts without its database: the report says which pages will fail, and doesn't call
  it the blocker. Anything less certain is still a requirement: a connection in `AppConfig.ready()` or while a module is
  imported, a package whose startup code isn't visible, `runserver`, and startup code the check doesn't recognise.
- **A mandatory read wins over a fallback elsewhere.** `os.environ["X"]` that always runs makes `X` required even when another
  line reads it with a default, unless the code fills it in first (`os.environ.setdefault`, say). Before, the fallback hid it.

Python projects:

- **Start commands in more places.** Apps under `src/`, app factories (`create_app`) in packages, and apps in a file with
  another name are found, with the options they need (`--app-dir src`, `--pythonpath src`, `--factory`). Several candidates: it asks.
- **Packages the image can't install are named before the first build**: from Git (the image has no git), from a folder of
  the project, or from a registry with a login. Logins in an address are never shown.
- **uv's own sources are read** (`[tool.uv.sources]`, registries, `uv.lock`): pip doesn't use them, so the report names the
  packages concerned and the `uv export` command that keeps their addresses. `uv.lock` can now be up to 3 MB.
- **Pinned versions in `requirements/`** are recognised, with the one-line `requirements.txt` that uses them.
- **Development packages are told apart from the app's own**, for the framework, the databases and the packages the start file
  imports.
- **A setting the start file or Django's settings can't do without** is required whatever its name.
- **Only the entry point that is started can give a Django setting its value.** A `SECRET_KEY` set in an `asgi.py` that isn't
  started, or in another project's `wsgi.py`, no longer makes the setting optional. Found in an outside review.
- **A project with several `wsgi.py` files gets the right one, or a question.** The first one the disk listed used to be taken,
  so the answer could differ between computers. The Procfile, `WSGI_APPLICATION` and the settings `manage.py` names decide now;
  without them, or when they disagree, the report lists the choices. No setting's value is read from any of them until you choose.
- **Choosing an entry point settles the question**, also for Flask and FastAPI: the report kept asking after you had set one.
- **Folders are read in the same order on every computer**, for every language.
- **`requirements/base.txt`, `production.txt`, `dev.txt` and the files they include are read when you choose a folder.** The rules
  knew them, but the folder scan never passed them on, so a Git package listed there was reported as ready. Includes are followed
  from the including file's folder, inside the project, each once and within the scan's limits; development files stay apart.
- **Compiled requirements files are understood**: a package that another one brings (`# via flask`) isn't reported as missing.
- **Includes that stop pip are blockers**: a file that isn't there, files that include each other, and files outside
  `requirements/`, which the image build doesn't keep for its last step.
- The tests for these choose a real folder in the browser, as a visitor does.

Next.js:

- **Apps with a `next.config.ts` start.** `next start` needs TypeScript to read that file, and the image had dropped it with
  the other development packages, so the app stopped at startup. This is `create-next-app`'s usual layout.

## 0.16.2 (2026-12-24)

From Benchmark 5 (20 larger projects PipelinePass hadn't seen: none deployed on the first try). The readiness check
predicted 17 of the 20 failures, but named what really stopped the run in 4. This release works on that advice.

- **Large projects are read from the top.** The check reads up to 700 files, and used to take them in alphabetical
  order: in one project, 800 source files came before the root `pom.xml`, so a stop that applied never showed. Project
  files, lockfiles and build files are now read first, then entry points and settings, then other code, then tests
  and docs. The limits on files, file size and memory are the same. Folders are followed 16 deep instead of 8.
- **An incomplete read is said, and is never "ready".** When app code, a project file or a settings file isn't read, the
  report has a *Project scan* row and the verdict is at most "review required". That covers every limit: files over
  256 KB (3 MB for `package-lock.json`), more than 700 files or 8 MB, more than 5,000 paths, very deep folders and
  folders that can't be opened. Each limit reached is listed with the files it left out. Tests and docs that weren't read
  are only noted. Rows that found nothing say "None found in the files read" instead of "None required".
- **The size limits count bytes.** The 8 MB total used to count characters, so source files with Chinese text, say,
  could go up to three times over it.
- **The first likely blocker comes first.** The report now follows the order a first deploy does: project structure,
  dependencies, build, tests, startup, configuration, endpoint. It names the first thing known to stop the deploy and
  how to fix it, shows anything that might stop it sooner before that, and lists the rest underneath. A
  missing database no longer hides a build that can't work.
- **Three startup problems count as blockers**, not notes: a start command PipelinePass assumed because it found none,
  a start script that runs a tool the image doesn't have, and a Python start command naming a module that is only in `src/`.
- **Dependency and startup problems have their own rows** instead of sitting under *Docker compatibility*.
- **A `pnpm-workspace.yaml` with only settings** is no longer taken for a workspace.

## 0.16.1 (2026-12-24)

- **KNOWN_ISSUES corrected.** It still said MongoDB for CI tests isn't available (it is, for Node.js and Python,
  since 0.16.0), and quoted 6 of 20 first-run successes from an older test. The latest independent benchmark
  (Benchmark 4) had 4 of 20, and none of the 12 apps that need a database, keys or settings.

## 0.16.0 (2026-12-24)

From the first run of Benchmark 4 (20 projects PipelinePass hadn't seen: 4 deployed on the first try). Each
failure that was PipelinePass's own is fixed as a general rule, with a test; the rest are now named before the
first deploy.

- **Python follows your project's version.** Projects that need Python 3.13 or 3.14 (`requires-python`, or
  `.python-version` / `runtime.txt`) used to fail to install on the image's 3.12. The page now picks that version,
  says where it came from ("Python 3.14 (from .python-version)"), and Customize has a *Python version* choice
  (3.12, 3.13, 3.14; 3.12 stays the default). The CI test image, `setup-python` and both Dockerfile stages use
  it. A project that requires a Python newer than PipelinePass has is stopped with the reason. CI builds and runs
  a sample that requires 3.13 with the 3.14 the page detects, and checks the container really runs 3.14.
- **Quarkus apps start.** A Quarkus build makes `target/quarkus-app/` (a runner jar and its `lib/`), not one
  runnable jar, so the container couldn't find its jar. The Maven image now copies that folder and starts it on
  PipelinePass's port (`QUARKUS_HTTP_PORT`); other Maven apps are built as before. A Quarkus sample is built and
  run in CI.
- **Better entry-point detection.**
  - Flask or FastAPI listed on one line in `pyproject.toml` (`dependencies = ["flask"]`) wasn't recognised.
  - A FastAPI app in a package (`svc/main.py`, built with `app = create_app()`) is found (`svc.main:app`), as
    is any module that creates `app = FastAPI()`. Several apps: the page asks instead of guessing.
  - A Spring (not Spring Boot) `pom.xml` that only links to Spring Boot in a comment is built as plain Maven.
- **Go: a failing `go list` no longer reads as "no tests".** The test step checks for test files first; if that
  check itself failed (a toolchain or module error), its empty output was taken as "no tests found". It now fails
  the job with the error. The error it had been hiding in a real project: `go list` reading a version stamp where
  git refuses a checkout owned by another user (a CI container running as root on a mounted workspace, as
  Jenkins's `docker run` does). It now skips the stamp (`-buildvcs=false`); `go vet` and `go test` are unchanged.
- **Readiness names more first-deploy failures:**
  - Django's `ALLOWED_HOSTS`: read from the environment, it's a setting you must set; written in the code with
    only local hosts (or empty), Django answers HTTP 400 for your domain, so the page says to add it.
  - Packages in `package-lock.json` downloaded from a registry other than npm's (a company registry, or a
    mirror that was only local): the CI job and the image build must reach it.
  - Database tables a separate step creates: Django migrations, Alembic or Flask-Migrate, Prisma or knex
    migrations, a migrate script, a `create_db.py`-style script or an `init-db` command. The container starts
    the app but doesn't run that step, so the first requests failed with "no such table". The page names the
    command to run once before the first request (and on the *Database* row). Apps that create their tables at
    startup (`create_all()`) aren't flagged.
  - An exact Django pin that can't start on the Python it's built with is stopped, with the reason and the
    upgrade to make: before 3.2 it imports `distutils` (removed in Python 3.12), before 4.1 `cgi` (removed in
    3.13). Checked by running each Django version. Past Django's official Python support it may still run: a
    note, not a stop.
  - A Go app that stops when its `.env` file is missing (`godotenv.Load`, or viper reading `.env`, then
    `log.Fatal`, `panic` or `os.Exit`) is stopped before the deploy. `.env` files hold secrets, so they're kept
    out of the image and the platform sets the same values as environment variables; such an app exits before
    it starts. The fix shown: `_ = godotenv.Load()`, or for viper, ignore the missing file and read the
    environment. Found in two Benchmark 4 projects and two earlier ones; apps that check for the file first, or
    load another file that's committed, aren't flagged.
  - A Node.js app that reads its settings with the `config` package, when `config/default.json` (and the
    like) isn't committed or is in `.gitignore`: CI and the image don't have it, so `config.get()` stops the app.
    Stopped before the deploy, naming the settings it reads, with the fix: commit the file without secrets and
    map each setting to an environment variable in `config/custom-environment-variables.json`. The page reads
    the top-level `.gitignore` for this (never the settings files themselves).
- **A start script that runs the app in the background.** `pm2 start` and `forever start` hand the app to a
  daemon and return, so the container's main process ends and the container stops. The page now starts the
  file they name (`node src/index.js`) and says why; you can still change it under Customize. With the start
  command left at `npm start`, the readiness check stops it with that fix. `pm2-runtime`, `pm2-docker` and
  `--no-daemon` stay in the foreground and are left alone.
  - Django's SQLite setting (`django.db.backends.sqlite3`) counts as SQLite: data lost on every deploy unless
    it's on a volume.
- **"Fix an error": npm 11 and older lockfiles.** "Missing: … from lock file" when `npm install` works on your
  machine usually means an older npm wrote the lockfile; the fix now says to update it with npm 11
  (`npx npm@11 install --package-lock-only`). npm's *warning* about an unsupported engine no longer matches the
  engine error.
- **Temporary MongoDB for CI tests (Node.js and Python), when you choose it.** Like PostgreSQL, MySQL and
  Redis: detected and recommended, never switched on by itself (MongoDB 8.0, or 7.0). Four of Benchmark 4's 20
  projects use it.
  - The tests connect with an account of their own (`MONGODB_URI`, `MONGO_URL` and `MONGO_*`). It can read and
    write any database and manage collections and indexes (test runners make and drop their own databases), but
    not users, roles or the server.
  - Root has a test-only password and is used once, by a setup step that creates that account with the official
    driver. The project's own packages are untouched.
  - The step waits for the real server: the image first runs a temporary one that the job can reach on
    Bitbucket and Jenkins, where it shares the service's network.
  - For Go and Java, the page says it is for Node.js and Python for now.
  - Sample apps whose tests need MongoDB run on GitHub, GitLab, Bitbucket and Jenkins in CI. Those tests check
    that the app account can't manage users, read the user table or change the server, and that there's no
    anonymous access.
- **The readiness report follows Customize.** Changing a setting (the Python version, the start command, the
  language, a toggle) left the report describing the previous settings: a working Django 4.0 project switched to
  Python 3.13 kept its note instead of the stop it now needs, and a start command changed back to a pm2 script
  didn't show the stop. Every change now recomputes it from the folder already scanned (while typing, after a
  short pause), and changing back restores the earlier report. Tested both ways in the browser.
- **A start command PipelinePass corrected says so.** After replacing `pm2 start ./src/index.js` with
  `node src/index.js`, the entry point read "Assumed, not found". It now reads "Detected · automatically
  corrected", with the reason, for as long as that command is the one chosen.
- **Customize: the temporary services' note was missing its variable names** ("… then your tests. point at
  it."), and Redis alone was said to run your migration command. Both fixed.
- **Benchmark harness: each CI job starts from a clean checkout.** The test step ran in the same folder the
  image was then built from, so a test that changed a committed file (one emptied a committed SQLite database)
  changed the image. It now builds from the commit, as CI does.

## 0.15.1 (2026-12-23)

- **A 90-second tour** (`/tour`), linked from the homepage: an interactive Django walkthrough, with an optional,
  simulated troubleshooting exercise. Browser-tested on desktop and mobile in CI. It ends with *Check my
  application*, next to *Open generator* (stacked on screens under 360px wide), as the homepage does, and *Tour*
  is in the navigation of every page (and *Interactive tour* in the homepage footer). Where its centred progress
  bar would run into the buttons (narrow windows, and the last step's two actions), the bar gets a row of its own.
- **Development builds say so.** A `-dev` version used to report its release verification as unavailable, as
  there is no release to verify. `/verified` now reports the newest finished verify run on the dev branch, and the
  page shows *Development build · vX.Y.Z-dev, not a release* with that run's result and a link to it. Releases
  are unchanged: still their own commit's run, never another's.
- **Application readiness comes first.** The home page now asks "Is your application ready to deploy?" and leads
  with *Check my application*, next to *Generate a pipeline*. A new *Check your application* section, above both
  Quick start and Customize, holds the folder drop, a *Choose folder* button and the readiness table. *Choose
  folder* now works in every browser: browsers without a folder picker get a folder field, read in the page and
  never uploaded. Customize has its own *Choose project folder* button in the configuration step.
- **Try an example project.** Four small bundled projects show the readiness check without giving the page a
  folder: Django with PostgreSQL not configured, Node.js with no lockfile, Go with a port written in the code,
  and an app that's ready to deploy. They're checked exactly like a folder of yours, and your own settings stay
  as they were.
- **Claims match the benchmarks.** "Classic first-run failures already handled" is gone. The page now says
  which pipeline failures the generated files handle, and that your app's own needs (a database, services,
  settings) aren't set up for you: the readiness check lists them before you deploy.
- **Temporary PostgreSQL, MySQL and Redis for CI tests, when you choose them.** When the readiness check detects
  one of them, it recommends a temporary one for your CI tests, with a checkbox for each. None is switched on by
  itself, and the generated pipeline only includes those you tick (or choose under Customize, with their
  versions). Any combination works. It's the same on GitHub Actions, GitLab CI, Bitbucket Pipelines and Jenkins:
  - The test job starts each service next to the tests and waits until it accepts connections.
  - It runs the project's own migration command if there is one: an npm `db:migrate` or `migrate` script, Prisma,
    Knex, Alembic or Flask-Migrate. Django and Spring set up their test schema themselves.
  - The tests get the usual settings: `DATABASE_URL` and `DB_*` (and Spring's datasource for Java), `PG*` and
    `POSTGRES_*`, `MYSQL_*`, and `REDIS_URL` and `REDIS_*`. With PostgreSQL and MySQL both on, `DATABASE_URL` and
    `DB_*` point at PostgreSQL.
  - The services are removed when the job ends. On Jenkins they're also removed when a build is aborted.
  - The credentials are test-only. No production database is created or changed.
  - MySQL: your tests connect as a dedicated `app` account, with rights on the `app` database and on `test_*`
    databases (which test runners such as Django's create) only. Root has a test-only password and is used once,
    by a setup step that makes one encrypted login. MySQL 8 needs that before it accepts a password over a plain
    connection, and drivers rightly won't send one unprotected.
  - Isolation, as far as the generated files set it up: on GitHub the ports are published on 127.0.0.1 only;
    on GitLab and Bitbucket no port is published; on Jenkins the services run on a Docker network of their own,
    shared only with the test container, with no published port. On a self-hosted runner, other jobs or users
    on the same machine may still reach the services while the job runs. The generated comments say so.

  The readiness check warns when your CI files already start the service for the tests, or your tests start their
  own (Testcontainers, pytest-postgresql, pg-mem, fakeredis and similar). The setup helper, and its dry run, say
  which temporary services the test job starts. MongoDB is shown as not available yet. Sample apps whose tests
  need PostgreSQL, MySQL or Redis (alone and together) run each provider's generated test job against the real
  services in CI. The local Postgres and Redis add-ons (docker compose on your computer) are now labelled *Local
  Postgres* and *Local Redis*, so they aren't mistaken for these.
  The MySQL and Redis services also run on a real GitHub-hosted runner in CI, exactly as generated, and the tests
  check that GitHub's ports don't answer on the machine's network address, that Jenkins' network can't be reached
  from Docker's default one, and what the MySQL `app` account can and can't do.
- **The "Ready to deploy" example is real.** Its lockfile is a genuine npm lockfile, and it has a real test (an
  HTTP request to the app). CI runs it through the generated pipeline on every push: the generated test step
  (which must finish), the generated image (built, scanned, started), and an HTTP 200 from the running container.
  The page's examples now live in `examples/try/` and are built into the page.
- **Return to my project.** After you try an example, one button brings back the readiness check of your own
  project, from the folder already read. Without a project of yours checked, it closes the example.
  While an example is shown, Generate pipeline reads *Continue with my settings*, since it uses yours, not the
  example's.
- **Flask entry points.** `app.py` was skipped entirely, so `app = Flask(...)` in it got an "Assumed, not found"
  warning, and an `app.py` factory got `app:app`, which doesn't exist. Now: `wsgi.py` first (`wsgi:app`), then the
  app defined in a top-level file (`app:app`, `app:create_app()`, `app:make_app()`), then in a package
  (`package:create_app()`). Two separate definitions are no longer guessed between: the readiness check lists
  them and asks you to choose. Browser tests cover each case, and a factory sample app is built and started as
  a container in CI with the detected command.
- **No "first-run failures already handled" in the page's description or the error guides.** They now mention
  the readiness check instead.
- **TypeScript Express.** An Express app written in TypeScript (a `tsconfig.json` and a `build` script) is now
  detected as Express, not "Other". Its image compiles it with every dependency, keeps the output and drops the
  dev dependencies. Plain JavaScript Express apps skip that step and get an image with the same files as before.
  A new sample app gets a real build and run in CI. The readiness table warns when the start script runs a
  development tool that isn't in the image, such as nodemon or ts-node.
- Django's `tests.py` and Java's `*Test.java` files now count as tests in the readiness table.

## 0.14.0 (2026-12-22)

- **Application readiness, before the install command.** Drop your project folder and PipelinePass now shows
  what your app needs before its first deployment, in one table: framework, Docker compatibility, entry point,
  database, other services, environment variables, dependencies, application tests and deployment port, with
  how many need attention. *Review requirements* lists each one and what to do. The table appears in Quick
  start and, under the configuration, in Customize. It's read in your browser and nothing is uploaded. Files
  that hold real secrets (`.env`, `.env.production`, ...) are never opened. The page also stopped reading
  `.env` to find `FLASK_APP`: only `.flaskenv` is read for that now.
- **New readiness checks** from the third benchmark's failures:
  - Tests that read cloud settings (`GOOGLE_CLOUD_PROJECT`, `AWS_*`, ...) are flagged with what to set in CI.
    PipelinePass never skips tests for you.
  - A port written in the code (Go `ListenAndServe(":80")`, Node `listen(3000)` with no `PORT`) is shown and
    used by the generated files.
  - A Go module with several programs asks you to choose one, rather than guessing.
  - A missing `package-lock.json` is flagged.
  - A database "default" that points to the same machine or a compose service (`postgresql://localhost/app`)
    counts as a required setting.
  - A Go app that opens a database connection in its code is marked as likely needing that database.
- **npm dependency conflicts explained.** When the setup helper can't create `package-lock.json` because
  packages ask for versions that don't fit together (`ERESOLVE`), it now stops, names the packages that
  disagree, and says how to fix it. Before, it carried on without a lockfile. It never retries with
  `--legacy-peer-deps` or `--force`, which ignore what packages say they need.
- **Python projects with only a `pyproject.toml`.** A standard `pyproject.toml` (a `[project]` table, as written
  by setuptools, Hatch, Flit, PDM, uv and Poetry 2) no longer needs a `requirements.txt`. The CI test job and the
  image install what it lists, read when they run, so there's no second file to keep in step. CI also adds the
  `test`, `tests`, `testing` and `dev` extras and dependency groups, and installs the project itself so tests
  can import it. The image adds gunicorn or uvicorn when the start command needs it and the project doesn't list
  it. The setup helper never edits `pyproject.toml`. It says when a `uv.lock`, `poetry.lock` or `pdm.lock` isn't
  used, because the build installs the version ranges, not the locked versions. Poetry 1, Pipenv and dynamic
  dependencies still need an exported `requirements.txt`, and the helper stops with the command for it. The
  generated GitHub workflow now names its pip cache files, because `setup-python` stops a job that has no
  `requirements.txt`.
- **Flask's instance folder is writable in the image.** An app that creates `instance/` at start-up (the Flask
  tutorial does) failed as the non-root user. The image now creates it, owned by the app. What's kept there, such
  as a SQLite file, is still lost on every deploy unless it's on a volume, and the readiness table now spots
  Python apps that use SQLite through the standard library.
- **Flask application factories detected.** A package whose `__init__.py` defines `create_app()` now starts as
  `gunicorn ... flaskr:create_app()`.
- **Benchmark scoring, stage by stage.** The real-world check now reports each stage separately: image
  builds, container starts, expected endpoint answers correctly, tests pass, no tests, tests fail. Each case
  names its endpoint and accepted status codes before the run, so a 404 or 401 no longer counts. "No tests" is
  never counted as passing. The combined figure is now called *First-run pipeline and container success*, and
  infrastructure deployment is reported as not measured.

## 0.13.0 (2026-12-22)

- **Your project's files, tested in twelve scenarios.** A new check (`tests/file-safety.sh`, on every change)
  runs the install and the setup helper for real against projects that already have a Dockerfile, a CI
  workflow, a Helm chart, `.env` files, uncommitted and staged work, and answers the questions through a real
  terminal. It found and this release fixes:
  - **Your uncommitted edits to requirements.txt could be committed.** The helper committed the whole file
    when it added gunicorn. It now builds the commit separately: only the gunicorn line goes in, and your own
    changes, staged or not, stay exactly as they were. It lists what the commit holds before asking, and asks
    before it adds gunicorn at all.
  - **A rejected commit could still push.** If a commit hook rejected the commit, the helper pushed anyway,
    sending any earlier unpushed commits. Now nothing is pushed. A push that fails (no access) is reported
    with the command to push later, instead of ending in "All set".
  - **An interrupted install left no undo.** `undo.sh` was written after the files; it's now written, with
    the backup, before the first file changes. An interrupted install says how to recover, and the next run
    says it's finishing one.
  - **Two installs in the same second shared a backup folder**, so the second could overwrite the first's
    record and saved files. Each install now gets its own.
  - **Your own templates in `chart/` would have been deployed with PipelinePass's chart.** They're now listed
    as conflicts, and replacing moves them to the backup (undo puts them back). Your other workflows and
    charts are left alone, and it says so.
  - **A folder it couldn't write to could stop it half way.** It now checks first, names the folder and the
    fix, and changes nothing.
  - **In a repository with no commits yet, the helper stopped at "First push"** (it asked git for a branch
    name that doesn't exist until the first commit). It now commits PipelinePass's files and warns that your
    own code isn't in git yet.
- **A holdout batch of 20 repositories** (`tests/realworld/holdout.json`) the detection rules weren't
  written from: 6 Python, 6 Node.js, 4 Go, 4 Java, with the expected answers written down first. Its first
  run, with the generator frozen, is kept as it was in `tests/realworld/results/holdout-1-initial.md`:
  detection 17 of 20, first deploy 7 of 10 for apps that need no database, keys or flags. Fixed from it:
  - **A Python app whose requirements.txt only includes others** (`-r requirements/prod.txt`) wasn't seen
    as Flask or Django; the included files are read now.
  - **A `manage.py` that isn't Django's** (a Flask CLI script) made a Flask app look like Django.
  - **A Flask app with no app.py** now gets its app from `wsgi.py`, `run.py`, `manage.py`, `main.py`,
    `server.py` or a package that creates it, instead of a guessed `app:app`.
  - **A Java app with a front end's package.json** (JHipster with Gradle) was taken for Node.js. Next to a
    Maven or Gradle build, a package.json without a server framework is the front end's.
  - **gunicorn before version 22 crashed on start** (`No module named 'pkg_resources'`): Python 3.12 images
    no longer include setuptools. The image adds it only when the installed gunicorn needs it.
- **Actions on Node.js 24.** The project's own real-world checks use `upload-artifact@v6` and
  `download-artifact@v7`.
- **Dependency files that aren't in git yet are yours to commit.** The setup helper committed an untracked
  `requirements.txt`, or a `package-lock.json` it hadn't created, as if they were its own. It now asks first
  ("Include it, as it is, in this commit?"); no leaves the file untracked and unchanged, with a to-do. A
  `package-lock.json` the helper creates is still committed with its files. One that git ignores is reported,
  since CI can't build without it. Covered by four new scenarios in `tests/file-safety.sh`.
- **The `.env.*` issue is resolved** in [KNOWN_ISSUES.md](KNOWN_ISSUES.md): no critical issue is open. The upgrade
  steps for projects set up before 0.12.4 stay, as does the warning for them beside the install command.
- **Known issues:** the fixes above are off [KNOWN_ISSUES.md](KNOWN_ISSUES.md), and the warning beside the
  install command no longer asks you to back up your work first. It now names what's still open: apps that
  need a database or settings, and the setups that aren't supported yet.
- **Groundwork for a deployment readiness check:** `tools/readiness.mjs` reports, from a project's files, the
  settings and services an app needs and setups PipelinePass can't build yet. Command line only for now; it
  never reads `.env` files.

## 0.12.5 (2026-12-22)

- **The warnings beside the install command now show in Customize too.** They were only in Quick start, so in
  Customize the security warning, the known-issues warning and the link to the upgrade steps were missing while
  "Existing files protected" still showed. Both flows now use the same warnings component.
- **A browser test for it, required for every release:** `tools/test-warnings.mjs` opens the page in Chromium and
  checks both flows, for the dry run and the install.
- **The security warning speaks to existing projects.** New projects are protected since 0.12.4, so it now says:
  projects generated before v0.12.4 may include environment files in Docker images; update your `.dockerignore`
  before your next build, with a link to the upgrade steps.
- **No more Node.js 20 deprecation warnings** from `azure/setup-helm`: PipelinePass's own checks and the generated
  GitHub workflows use `azure/setup-helm@v5`, and generated Gradle workflows `gradle/actions/setup-gradle@v5`.

## 0.12.4 (2026-12-21)

- **Environment files stay out of your image.** The generated `.dockerignore` excluded only `.env`, so with the
  generated `COPY . .`, files such as `.env.production`, `.env.local` and `.env.development` could be copied into
  the Docker image along with the secrets in them. It now excludes `.env`, `.env.*` and the same files in any
  folder, and keeps the empty template `.env.example`. This covers the page's ZIP and the one-line install.
- **Your own `.dockerignore` is kept.** The one-line install no longer offers to replace it: it adds only the
  missing rules after your lines, asks first like for any other file, and undo puts yours back. If you keep
  yours or stop, it warns and prints the lines to add.
- **A new release requirement:** `tests/image-secrets.sh` builds real images for every language with dummy
  credentials in every kind of environment file, and searches every layer, the image config and its history
  for them; it also checks what the build context receives. Nothing is published unless it passes.
- **Projects set up earlier:** [KNOWN_ISSUES.md](KNOWN_ISSUES.md#upgrade-projects-set-up-before-0124) has the
  lines to add and a command to check.
- **A separate security warning** beside the install command: add `.env.*` to your `.dockerignore` before
  building. It stays until the fix has been verified independently.

## 0.12.3 (2026-12-21)

- **Known issues have severity levels**, so you can judge your own risk: 🔴 Critical (credentials could be
  exposed, or files overwritten), 🟠 High (an unintended commit, a half-done install, a failed deploy) and
  🟡 Compatibility (a setup that isn't supported yet). The warning beside the install command says how many are
  critical. The generator is unchanged.

## 0.12.2 (2026-12-21)

- **A known-issues warning beside the install command.** It says what isn't fully protected yet and what the
  first deploy doesn't set up, and links to [KNOWN_ISSUES.md](KNOWN_ISSUES.md). The generator is unchanged.

## 0.12.1 (2026-12-21)

Documentation only: the generator and the site work as in 0.12.0.

- **Known issues are listed** in [KNOWN_ISSUES.md](KNOWN_ISSUES.md): what doesn't work yet, whether a fix is
  ready for the next release, and what to do until then.
- **License:** PipelinePass is MIT licensed. The files it generates into your project are yours to use, change
  and share with no conditions.
- **Security policy:** [SECURITY.md](SECURITY.md) says how to report a vulnerability privately and what's covered.
- **README:** the section about the site's own Worker settings is removed.

## 0.12.0 (2026-12-21)

- **Gradle projects get past the setup helper.** It checked every Java project for a `pom.xml` and stopped
  Gradle projects with "No pom.xml here"; it now checks for `build.gradle` or `build.gradle.kts` instead.
- **Tested on 46 real public repositories.** A new check (`tests/realworld`, run on GitHub's runners) runs the
  page's folder detection on each one, then its first deploy with nothing changed by hand: the generated test
  step, image build, and an HTTP answer from the container. What it found is fixed below.
- **Python lint no longer fails healthy projects.** Ruff's growing default rule set (import order, upgrade
  hints) failed the first push of 10 of 12 real Python apps. The test step now uses the project's own Ruff
  settings if it has them, and otherwise checks only for real errors (syntax errors, undefined names).
- **Python images build packages that need a compiler** (psycopg2, packages without a wheel for this Python)
  in a separate stage, and Django images collect their static files.
- **Python on GitLab, Bitbucket and Jenkins:** the test step runs in `python:3.12`, which has a compiler, so
  packages like uWSGI and psycopg2 install. The image build reads requirements files that include others
  (`-r requirements/base.txt`).
- **Django tests run.** Most Django projects test with `manage.py test`, which plain pytest can't load; when
  pytest runs no tests, the Django test runner now runs them.
- **Python test dependencies kept apart** (`requirements-dev.txt`, `requirements-test.txt`) are installed
  for the test step.
- **Go:** a `go.mod` that asks for a newer Go gets it instead of failing; templates, static files and config go
  in the image with the binary; SQLite apps (go-sqlite3) are linked statically.
- **Node:** creating a missing `package-lock.json`, and the image's install, no longer run the project's own
  `prepare` script (often husky, a dev tool). "Other" apps run their build script in the image, so TypeScript
  apps start from their compiled code.
- **Better folder detection:** Express apps without a start script start their real entry file; a
  `package.json` that is only front-end tooling no longer hides a Python app; monorepo roots say to drop the
  app's own folder; Flask and FastAPI apps named in the Procfile or `.flaskenv`, or in `app/main.py`, start
  from there; Go servers in `cmd/<name>d` or another folder are found.

## 0.11.0 (2026-12-21)

- **Nothing is released or deployed without passing verification.** A push to `main` no longer publishes
  anything by itself. The release is made by the last job of verify.yml, only after every required check on
  that commit passed: it confirms the commit is still the head of `main`, creates the GitHub Release with its
  verification result attached (as a draft, published once the file is on it), and only then moves the
  `production` branch that pipelinepass.com is deployed from. If any check fails, there is no tag, no release
  and no website update; the site stays on the last verified release. A new test runs this gate against a
  stand-in GitHub and a real git remote.
- **Root cause of the v0.10.0 verification failure, fixed.** The Kubernetes job failed before any of our
  steps ran: the cluster tool downloaded `kubectl` once, with no retry, and that connection was dropped after
  60 seconds, so no cluster was created (1 failure in 89 runs). The cluster is now set up by our own script,
  with pinned versions, checksums and retries.
- **New logo** in the site header on every page, the browser tab icon (SVG, with PNG and ICO fallbacks and an
  Apple touch icon), the link preview image, and Organization markup that tells Google which logo to show.

## 0.10.1 (2026-12-21)

- **Review before you copy.** Quick start and Customize now go in order: check your configuration, review
  the planned changes, copy the dry-run command, then run the installation.
- **The command carries only settings that matter.** Switching Staging → Build only no longer leaves
  `envs=staging` in it; a build path without Custom build path, or a domain off Kubernetes and VMs, drop out
  too. Every setting left is checked to change the result, and a new test walks thousands of random switches
  between choices to keep it that way.
- **Detected, Default or Custom** next to the framework, start command, Django module, build path, port and
  app name, so you can see which values are assumptions to check. Dropping a Django project now finds its real
  module (the folder with `wsgi.py`), and a FastAPI app in `app.py` starts from there.
- **Precise counts:** planned changes say "13 files to create · 1 only if missing · 4 to configure · 1 to
  confirm", with "Create if missing" and "Modify if missing" kept apart from definite changes.

## 0.10.0 (2026-12-21)

- **Require tests is in Quick start.** It's a tile with the other add-ons, and Clear add-ons clears it. Before,
  turning it on in Customize left `strict=1` in the Quick start command with no way to see or clear it there.
- **What undo covers, said plainly.** Under each command: existing files protected, automatic backups,
  reversible local file changes, and that undo restores files in the folder only: not commits, pushes, CI
  settings or secrets, or cloud resources. The installer and `undo.sh` say the same when they run.
- **Frameworks.** Pick one under your language: Node.js (Express, Next.js, NestJS, other), Python (Flask,
  FastAPI, Django, other), Java (Spring Boot, Maven, Gradle) and Go (standard, or a custom build path such as
  `./cmd/server`). It sets the build and the start command: Next.js and NestJS build with `npm run build`,
  FastAPI starts with uvicorn (and the helper adds uvicorn, not gunicorn), Django loads `<app>.wsgi`, Gradle
  builds with your wrapper, Spring Boot gets `SERVER_PORT`. Dropping your folder picks the framework too. Each
  framework has its own sample app whose tests and image run on every change. The default for each language
  gives the same files as before.
- **Deployment target and strategy are separate steps.** Pick where it runs, then Build only, Production, or
  Staging → Production. Build only used to be the "Image only" target; switching back restores your target.
- **Your configuration, in words,** under each command: CI, application, start or build, target, strategy,
  registry, and which optional features are on and off.
- **Planned changes before you run it:** every file it creates, what it modifies in your project, what it
  configures in CI and the cloud, and what asks for your confirmation. Drop your project folder and it checks
  which of the files already exist, and which of yours are different and would need your OK to replace.
- **Simpler menu:** Generator · Fix an error · Docs · Security · GitHub. The new Docs page has how it works,
  the frameworks table, what undo covers, how it's tested and the roadmap.
- **Customize:** the files stay in view while you scroll the settings, and the file list and file scroll on
  their own.

## 0.9.0 (2026-12-21)

- **Your existing files are safe.** The one-line install writes to a temporary folder first and compares: new
  files are added, identical ones left alone, and if any of yours differ it lists them and asks: replace them,
  keep yours (its files go to `.pipelinepass-new/` to compare), or stop. Without a terminal it stops, unless
  `PP_EXISTING=replace` or `PP_EXISTING=keep` is set. Before, it replaced them and only kept a backup.
- **One command undoes an install:** `bash .pipelinepass-backup/<time>/undo.sh` (or `--dry-run` first) restores
  the files it replaced and removes the ones it added, including the setup helper's own edits (gunicorn in
  requirements.txt, a new package-lock.json, Jenkinsfile settings). A file you changed afterwards is kept. Git
  ignores the backup folder. A symlink is replaced, never written through.
- **The setup helper's commit holds only PipelinePass's files.** Anything else you had staged stays staged and
  out of the commit, and it says so; it warns before pushing earlier commits that weren't pushed yet. Fixed: a
  Python project's requirements.txt change could be left out of the commit.
- **One icon style and clear colour roles.** Every emoji in the generator and the "Why" cards is replaced with
  one set of line icons (official logos stay where we have them). Colours now mean one thing each: green for
  success, primary actions and what you selected; red for errors (and the logo); amber for warnings; blue for
  information, links and focus; grey for secondary buttons such as Copy, which is no longer red.
- The animated dashboard is labelled "Interactive pipeline demo · Simulated", and the "all systems go" and
  "ONLINE" badges, which looked like live service status, are gone.

## 0.8.1 (2026-12-20)

- The release check under "How this stack is tested" works on the live site: each GitHub Release now carries
  a `verification.json` with its test result, and the site reads that file instead of GitHub's API, which
  limits anonymous calls from Cloudflare's shared addresses.

## 0.8.0 (2026-12-20)

- **Production approval is enforced on GitHub.** With staging then production, the production job first checks
  that the production environment has a required reviewer, and stops with the reason if it doesn't (staging is
  unaffected). Deploying production without approval takes an explicit `PRODUCTION_WITHOUT_APPROVAL=true`. The
  setup helper reads the rule back from GitHub before saying approval is on; if GitHub refuses it (a private
  repository on GitHub Free), it explains why, keeps production blocked, and only allows production without
  approval when you type `deploy without approval`. "Yes to everything" (`PP_YES=1`) never counts as consent.
- **"No tests found" is never a green pass.** The test step tells passed, failed and no tests apart in every
  language: a warning on GitHub (annotation), GitLab (allowed-to-fail exit 77) and Jenkins (UNSTABLE), a logged
  warning on Bitbucket. New **Require tests** option fails the pipeline instead. Replaces
  `pytest || [ $? -eq 5 ]` and `npm run test --if-present`; Go and Maven no longer pass silently without tests.
- The release check under "How this stack is tested" shows the release the site is running, its commit, when it
  was verified and a link to that run. It no longer shows the latest run on main (which lagged each release), and
  says so when the result is unavailable or still running.
- The Java sample app now has a test, so its real test run runs one.

## 0.7.1 (2026-12-20)

- The top menu (Start, Fix an error, Error library, ...) stays on screen while you scroll, on the home page,
  the error pages and the security page.

## 0.7.0 (2026-12-20)

- Home page: "Generate my pipeline" and "Fix a CI/CD error" buttons right under the headline, and about a
  third less text. "Before and after", "Why" and "How it works" are cut to four short points, and the list of
  failures handled shows six with "Show all".
- Dry run for the one-line command: `curl ... | bash -s -- --dry-run` writes nothing. It lists the files it
  would add or replace (lines changed, and whether yours is backed up), then shows every command the setup
  helper would run, with the trust and permission policies it would create. The page offers the dry-run command
  first; switch to *Run it* for the real one.
- The setup helper's own `--dry-run` no longer prints "✓ Created ..." for steps it only simulated, and ends
  with a dry-run summary instead of "All set".
- "How this stack is tested" replaces "Verified on real runners": for the stack you pick, it lists each check
  and whether it runs for real, against stand-ins for a cloud API, or is only parsed and linted. The badge next
  to the command says the same, and the stack count is the same everywhere.
- The headline no longer promises a green first push.
- GitHub Actions now logs in to AWS (ECS) and Google Cloud (Cloud Run) with OIDC instead of stored keys.
  Each job gets a short-lived token from GitHub that AWS or Google Cloud trades for credentials that expire
  within the hour. No key is saved in GitHub, and the token never goes through PipelinePass.
- The cloud trusts only your repository: on AWS its deploy branch and its staging and production
  environments, matched exactly; on Google Cloud the repository on its deploy branch. Only the jobs that
  log in can ask for a token; the test job, which runs on pull requests, can't.
- `pipelinepass-up.sh` sets this up (GitHub's identity provider and a deploy role on AWS, a workload identity
  pool and provider on Google Cloud), limits the staging and production environments to the deploy branch,
  and removes the keys and secrets an earlier key-based setup created.
- GitLab, Jenkins and Bitbucket keep using keys for now.
- The security page explains how the keyless login works and what it trusts.
- Fly.io on GitLab: the token is now saved masked, as `FLY_API_TOKEN_B64` (base64url). GitLab can't mask
  the raw token because it has spaces and commas, so it used to be saved unmasked. `pipelinepass-up.sh` removes
  the old unmasked `FLY_API_TOKEN` variable.

## 0.6.0 (2026-12-20)

- More deploy targets: AWS ECS (Fargate), Google Cloud Run, Fly.io, Render, and your own VM over SSH
  with Docker Compose, next to Kubernetes (Helm) and image only. Works with GitHub Actions, GitLab CI,
  Jenkins and Bitbucket Pipelines, with staging for each.
- ECS, Cloud Run and Fly.io push to the platform's own registry (ECR, Artifact Registry, registry.fly.io).
- Each target gets small deploy scripts in `deploy/` that wait for the new version and fail the job if it
  doesn't come up; ECS rolls back with the deployment circuit breaker, and the VM keeps the previous
  image and switches back to it if the new container crashes.
- VM deploys pin the server's host key, and can put Caddy with automatic HTTPS in front of the app.
- `pipelinepass-up.sh` sets up each platform: ECR, cluster, load balancer and a CI user on AWS; a service
  account on Google Cloud; the Fly app and token; the Render API key; a deploy key on the VM.
- Quick start: pick where it goes live on one row of tiles.

## 0.5.0 (2026-12-20)

- Error library grows from 25 to 125 errors, each with its own page: GitHub Actions permissions and
  caching, GitLab runners and artifacts, Jenkins, Git in CI, Docker builds and registries, rate limits,
  TLS and certificates, Kubernetes, Helm, and Node.js, Python, Go and Java build failures.
- The error index is grouped by area (GitHub Actions, Docker, Kubernetes, ...) with jump links, and
  "Related errors" on each page lists others from the same area.
- The error library is now easy to find: "Error library" in the menu and footer, a "Browse all 125
  errors" link under the error lookup, and a link when nothing matches.
- /stats is owner-only: it asks for the STATS_PASSWORD secret and answers 404 until that is set.
  It's also never cached anymore.
- The menu switches to the compact (burger) menu below 1200px wide instead of 1024px, where the
  full menu no longer fit.
- Test scripts, CHANGELOG.md and VERSION are no longer served on the website.
- Log matching: Docker Hub rate-limit logs no longer show the Trivy fix, and Node.js heap errors no
  longer show the Kubernetes OOMKilled fix.

## 0.4.0 (2026-12-19)

- View the script: next to the one-line command, see exactly what it runs, the files it writes, a
  download-read-run version of the command, and the script's SHA-256 to compare with `shasum`.
  A new check proves the page's script is byte for byte what the command downloads.
- The installer no longer overwrites files silently: any file it replaces that git can't restore is
  copied to `.pipelinepass-backup/` first.
- Security page (/security): what the site, the command and the setup helper touch, and what they never do.
- "Verified on real runners" badge under the command, showing the latest check on main and linking to the run.
- No third-party requests: fonts and the zip library are served from pipelinepass.com.
- The Quick start zip button now shows on first load.

## 0.3.0 (2026-12-19)

- Fix an error reads whole logs: paste a full CI job log or `kubectl describe` output, or open a .log file,
  and it shows the exact lines that failed next to the fix. Unrelated fixes no longer show up for long logs.
- A failure that isn't in the library yet gets no wrong answers: the page points at the lines that look
  like the cause instead. Logs are still read only in the browser.
- The pytest "exit code 5" match no longer fires on exit codes 50 to 59.

## 0.2.0 (2026-12-19)

- Quick start: the first picker now reads "Your pipeline runs on" (GitHub Actions, GitLab CI/CD,
  Bitbucket Pipelines, Jenkins), since Jenkins runs pipelines but doesn't host code.
- The browser tab, bookmarks and iPhone home screen now show the new box logo (PNG and ICO icons
  alongside the SVG, which Safari ignores).
- New dark share image (og.png) for links posted on Reddit, Slack, Discord and others.
- Install counter: every fetch of the one-line command is counted with the tool choices only (no IPs,
  names or code), and /stats shows the totals per stack. Preview builds count into a separate dataset.

## 0.1.0 (2026-12-18)

First versioned release of the beta.

- Generator for GitLab CI, GitHub Actions, Jenkins and Bitbucket × Node.js, Python, Go and Java:
  CI file, hardened Dockerfile, Helm chart, docker-compose and a preflight list (3,456 stacks, all checked).
- Quick start: tap your tools, copy one command (`curl -fsSL pipelinepass.com/i?... | bash`).
- `pipelinepass-up.sh` setup helper: CI secrets, a deploy account limited to your namespaces, pull secrets,
  Traefik + cert-manager for HTTPS, metrics-server, the Jenkins job, then commit and push.
- Customize mode with every setting, the files, and a manual setup list.
- Fix an error: 25 common pipeline errors with causes and fixes, plus static error pages.
- Verified on real runners: GitHub Actions per language, the Helm chart on a kind cluster, and the setup
  helper end to end on a real cluster.
- Control room design, always dark; animated factory with the developer, live Line Status screen; burger menu on small screens.
- Official, unmodified logos; Jenkins shown as text only.
