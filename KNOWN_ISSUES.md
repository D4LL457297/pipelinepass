# Known issues

What doesn't work yet in the live version (**0.12.2**), and what to do about it. **Fixed next** means the fix is
done and tested, and ships in the next release. **Open** means it isn't fixed yet.

Found something that isn't here? [Open an issue](https://github.com/D4LL457297/pipelinepass/issues). For a
security problem, see [SECURITY.md](SECURITY.md) instead.

## Your existing files

| Issue | Status | Until then |
| --- | --- | --- |
| Files of your own inside an existing `chart/` folder aren't listed as conflicts, so choosing to replace can overwrite them. | Fixed next | Rename your own `chart/` folder before installing, or choose **keep** when asked. |
| `.env.production` and other `.env.*` files that git doesn't ignore can be copied into the Docker image (`.env` itself is excluded). | Fixed next | Add `.env.*` to `.dockerignore`, or keep those files out of the project folder. |
| The setup helper adds gunicorn to `requirements.txt` without asking, and its commit takes the whole file, including edits of yours you hadn't committed. The same goes for `package-lock.json`. | Fixed next | Commit or stash your own changes to those two files first. |
| If the install is interrupted part way (disk full, the terminal closed), it can leave some files written and no undo script. | Fixed next | Install in a clean git working tree, so `git status` shows what changed and `git checkout` / `git clean` puts it back. |
| The setup helper stops with an error in a repository that has no commits yet. | Fixed next | Make a first commit, then run it again. |

## Detection

| Issue | Status | Until then |
| --- | --- | --- |
| A Java project with a `package.json` (a front end in the same repository) can be detected as Node.js. | Fixed next | Check the detected language on the page and pick Java. |
| A Flask app without an `app.py` (its app in `wsgi.py`, `manage.py`, `run.py` or a package) isn't found, and `requirements.txt` files that include others (`-r base.txt`) aren't followed. | Fixed next | Check the detected framework and start command before copying the command. |

## Builds and first deploys

| Issue | Status | Until then |
| --- | --- | --- |
| Some Python images stop at start with an error about `pkg_resources` (newer setuptools removed it; older gunicorn and other packages still use it). | Fixed next | Add `setuptools<81` to `requirements.txt`. |
| The first deploy doesn't create databases or other services, or set your app's settings. An app that needs PostgreSQL, MySQL, MongoDB, Redis or settings such as `DATABASE_URL` or a secret key won't start until you add them where it runs. In our test of 20 unfamiliar repositories, 9 deployed with nothing changed by hand, and most of the rest needed a database. | Open | Set those up on your deploy target first. A check that lists what's missing before you install is in progress. |
| Python projects without a `requirements.txt` (Poetry, uv, Pipenv) aren't supported. | Open | Export one: `poetry export -o requirements.txt`, `uv export --no-hashes -o requirements.txt` or `pipenv requirements > requirements.txt`. |
| Maven projects split into several modules aren't supported: the image only builds the top-level `pom.xml` and `src`. | Open | None yet. |
| Very old Python apps (3.6-era pinned packages) fail: the image uses Python 3.12. | Open | Update the pinned packages to versions that support Python 3.12. |
| pnpm workspaces aren't supported. pnpm, Yarn and Bun projects build with npm: the setup helper creates a `package-lock.json`, so package versions can differ from your own lockfile's. | Open | Check the created `package-lock.json` before committing it. |
| Gradle wrappers older than 8.5 fail on the image's Java 21. | Open | Update the wrapper: `./gradlew wrapper --gradle-version 8.10`. |

## Generated pipelines

| Issue | Status | Until then |
| --- | --- | --- |
| GitHub shows a Node.js 20 deprecation warning for `azure/setup-helm@v4` and `gradle/actions/setup-gradle@v4` in generated workflows. Harmless for now. | Fixed next | Change them to `@v5` in your workflow if you'd like the warning gone. |
