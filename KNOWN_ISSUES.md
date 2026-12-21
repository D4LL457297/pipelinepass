# Known issues

What doesn't work yet in the live version (**0.12.4**), and what to do about it.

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
| Fix shipped, being verified | The fix is in this version and its automated test passes. The warning stays until the fix has also been checked independently. |
| Fixed next | The fix is done and tested, and ships in the next release. |
| Open | Not fixed yet. |

## 🔴 Critical

| Issue | Status | Until then |
| --- | --- | --- |
| **Secrets in the image.** Up to 0.12.3, the generated `.dockerignore` excluded only `.env`, so `.env.production`, `.env.local` and other environment files could be copied into the Docker image by `COPY . .`. From 0.12.4 it excludes them all, in any folder, and the one-line install adds the same rules to a `.dockerignore` of your own (asking first). Every release now has to pass a test that builds real images with dummy credentials and searches every layer for them. | Fix shipped, being verified | Projects set up before 0.12.4, or where you kept your own `.dockerignore`: [add the lines below](#upgrade-projects-set-up-before-0124) before you build an image. |
| **Your Helm chart overwritten.** Files of your own inside an existing `chart/` folder aren't listed as conflicts, so choosing to replace can overwrite them. | Fixed next | Rename your own `chart/` folder before installing, or choose **keep** when asked. |

## 🟠 High

| Issue | Status | Until then |
| --- | --- | --- |
| **Your edits in the commit.** The setup helper adds gunicorn to `requirements.txt` without asking, and its commit takes the whole file, including edits of yours you hadn't committed. The same goes for `package-lock.json`. | Fixed next | Commit or stash your own changes to those two files first. |
| **Interrupted install.** If the install stops part way (disk full, the terminal closed), it can leave some files written and no undo script. | Fixed next | Install in a clean git working tree, so `git status` shows what changed and `git checkout` / `git clean` puts it back. |
| **Repository with no commits.** The setup helper stops with an error. | Fixed next | Make a first commit, then run it again. |
| **Wrong stack detected.** A Java project with a `package.json` (a front end in the same repository) can be detected as Node.js. A Flask app without an `app.py` (its app in `wsgi.py`, `manage.py`, `run.py` or a package) isn't found, and `requirements.txt` files that include others (`-r base.txt`) aren't followed. | Fixed next | Check the detected language, framework and start command on the page before copying the command. |
| **Python image fails to start** with an error about `pkg_resources` (newer setuptools removed it; older gunicorn and other packages still use it). | Fixed next | Add `setuptools<81` to `requirements.txt`. |
| **Databases and settings aren't set up.** The first deploy doesn't create databases or other services, or set your app's settings. An app that needs PostgreSQL, MySQL, MongoDB, Redis or settings such as `DATABASE_URL` or a secret key won't start until you add them where it runs. In our test of 20 unfamiliar repositories, 9 deployed with nothing changed by hand, and most of the rest needed a database. | Open | Set those up on your deploy target first. A check that lists what's missing before you install is in progress. |

## 🟡 Compatibility

| Issue | Status | Until then |
| --- | --- | --- |
| Python projects without a `requirements.txt` (Poetry, uv, Pipenv) aren't supported. | Open | Export one: `poetry export -o requirements.txt`, `uv export --no-hashes -o requirements.txt` or `pipenv requirements > requirements.txt`. |
| pnpm workspaces aren't supported. pnpm, Yarn and Bun projects build with npm: the setup helper creates a `package-lock.json`, so package versions can differ from your own lockfile's. | Open | Check the created `package-lock.json` before committing it. |
| Maven projects split into several modules aren't supported: the image only builds the top-level `pom.xml` and `src`. | Open | None yet. |
| Very old Python apps (3.6-era pinned packages) fail: the image uses Python 3.12. | Open | Update the pinned packages to versions that support Python 3.12. |
| Gradle wrappers older than 8.5 fail on the image's Java 21. | Open | Update the wrapper: `./gradlew wrapper --gradle-version 8.10`. |
| GitHub shows a Node.js 20 deprecation warning for `azure/setup-helm@v4` and `gradle/actions/setup-gradle@v4` in generated workflows. Harmless for now. | Fixed next | Change them to `@v5` in your workflow if you'd like the warning gone. |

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
