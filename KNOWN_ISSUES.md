# Known issues

What doesn't work yet in the live version (**0.16.3**), and what to do about it.

Found something that isn't here? [Open an issue](https://github.com/D4LL457297/pipelinepass/issues). For a
security problem, see [SECURITY.md](SECURITY.md) instead.

## How to read this

| Severity | Meaning |
| --- | --- |
| 🔴 Critical | Can expose credentials or overwrite your files without you meaning it. Read these before you run the command. |
| 🟠 High | Can put changes you didn't intend in a commit, leave an install half done, or make a deploy fail. |
| 🟡 Compatibility | A project setup or runtime that isn't supported yet. Nothing is lost: it just doesn't work. |

| Status | Meaning |
| --- | --- |
| Resolved | Fixed and verified. Listed while projects set up before the fix may still need a step from you. |
| Fixed next | The fix is done and tested, and ships in the next release. |
| Open | Not fixed yet. |

## 🔴 Critical

None open.

## 🟠 High

| Issue | Status | Until then |
| --- | --- | --- |
| **Databases and settings aren't set up.** The first deploy doesn't create databases or other services, or set your app's settings. An app that needs PostgreSQL, MySQL, MongoDB, Redis or settings such as `DATABASE_URL` or a secret key won't start until you add them where it runs. In our latest independent test (Benchmark 5: 20 larger repositories PipelinePass hadn't seen, expected answers recorded before the run), none passed their first pipeline run with nothing changed by hand; 18 of the 20 need a database, keys or settings. In the one before (Benchmark 4, smaller apps), 4 of 20 did. | Open | Drop your project folder on the page first: the readiness table lists the database, services and settings your app needs. Set those up on your deploy target before the first deploy. For the CI tests, tick the temporary PostgreSQL, MySQL or Redis (since 0.15.1), or MongoDB for Node.js and Python projects (since 0.16.0), that the check recommends: the test job then starts throwaway ones. |

## 🟡 Compatibility

| Issue | Status | Until then |
| --- | --- | --- |
| Poetry 1 (`[tool.poetry]` only), Pipenv, or dependencies declared as `dynamic` in `pyproject.toml`. | Open | Export a `requirements.txt`: `poetry export -o requirements.txt` or `pipenv requirements > requirements.txt`. |
| pnpm, npm and Yarn workspaces aren't supported. Yarn 2 and later, and Bun projects build with npm: the setup helper creates a `package-lock.json`, so package versions can differ from your own lockfile's. | Open | Drop the folder of one app. Check the created `package-lock.json` before committing it. |
| Maven projects split into several modules aren't supported: the image only builds the top-level `pom.xml` and `src`. | Open | None yet. |
| Very old Python apps (3.6-era pinned packages) fail: the image uses Python 3.12 or newer. An exact Django pin that can't start there (before 3.2; before 4.1 on Python 3.13+) is stopped by the readiness check (next version); other packages aren't checked. | Open | Update the pinned packages to versions that support Python 3.12. |
| A `package-lock.json` written by an older npm can be rejected by npm 11 (the image's), as out of sync with `package.json` ("Missing: ... from lock file"), although older npm accepts it. | Open | Run `npm install` with npm 11 (Node.js 24) and commit the updated lockfile. |
| Gradle wrappers older than 8.5 fail on the image's Java 21. | Open | Update the wrapper: `./gradlew wrapper --gradle-version 8.10`. |

## Resolved

| Severity | Issue | Status | What to do |
| --- | --- | --- | --- |
| 🟡 Compatibility | **Projects that need Python 3.13 or 3.14** failed to install on the image's Python 3.12. Since 0.16.0 the page picks the version from `requires-python` or `.python-version`, and Customize lets you choose it. | Resolved in 0.16.0 | Nothing: the generated files handle it. |
| 🟡 Compatibility | **Quarkus apps** built, but the container couldn't find a jar to start (a Quarkus build makes `target/quarkus-app/`). Since 0.16.0 the image runs that folder, on PipelinePass's port. | Resolved in 0.16.0 | Nothing: the generated files handle it. |
| 🟡 Compatibility | **Python projects with only a `pyproject.toml`.** Up to 0.13.0 they needed a `requirements.txt`. Since 0.14.0 a standard `pyproject.toml` (a `[project]` table: setuptools, Hatch, Flit, PDM, uv, Poetry 2) is enough: CI and the image install what it lists. | Resolved in 0.14.0 | Nothing, for new setups. A project set up before 0.14.0 gets it by running the install command again. |
| 🔴 Critical | **Secrets in the image.** Up to 0.12.3, the generated `.dockerignore` excluded only `.env`, so `.env.production`, `.env.local` and other environment files could be copied into the Docker image by `COPY . .`. Since 0.12.4 it excludes them all, in any folder, and the one-line install adds the same rules to a `.dockerignore` of your own (asking first). Every release has to pass a test that builds real images with dummy credentials and searches every layer for them. | Resolved in 0.12.4 | Nothing for new projects. Projects set up before 0.12.4, or where you kept your own `.dockerignore`: [add the lines below](#upgrade-projects-set-up-before-0124) before your next build. |

## Upgrade projects set up before 0.12.4

The `.dockerignore` that PipelinePass generated before 0.12.4 lets environment files other than `.env` into your
image. Add these lines to the **end** of `.dockerignore` (the `!` lines keep the empty template `.env.example`, and
must come after the others):

```
.env
.env.*
**/.env
**/.env.*
!.env.example
!**/.env.example
```

Or, from your project folder:

```bash
printf '%s\n' '.env' '.env.*' '**/.env' '**/.env.*' '!.env.example' '!**/.env.example' >> .dockerignore
```

Check what your build would receive (it should list only `.env.example` files, or nothing):

```bash
printf 'FROM busybox\nCOPY . /ctx\nRUN find /ctx -name ".env*"\n' | docker build --no-cache --progress=plain -f - .
```

If you built or pushed an image from a folder that had such files, treat the values in them as exposed: change
those passwords and keys, and delete the old images from your registry. Images built by your CI pipeline only
contain files committed to git.
