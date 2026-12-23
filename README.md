# PipelinePass (beta)

Your CI/CD pipeline, set up in minutes. Pick a CI platform, language, registry and deploy target, and get the CI file, Dockerfile, deploy files, local docker compose environment and a preflight checklist of everything to set up before the first push.

Deploy targets: Kubernetes (Helm), AWS ECS (Fargate), Google Cloud Run, Fly.io, Render, your own VM over SSH (Docker Compose), or image only.

Everything runs in the browser. Nothing is uploaded.

## Known issues

What doesn't work yet, and what to do about it until it does: [KNOWN_ISSUES.md](KNOWN_ISSUES.md).

## Layout

| Path | What it is |
| --- | --- |
| `src/index.src.html` | Page source: edit this, then build |
| `index.html` | The built site Cloudflare serves (static, no build step on Cloudflare) |
| `tools/build.py` | Builds `index.html` from the source (and `build/claude-page.html`, a single-file copy) |
| `gen.js` | The generator engine: pure functions, runs in the browser and in Node. `verification()` says how each stack is tested; keep it in step with `verify.yml` |
| `tools/up.tpl.sh` | Template for `pipelinepass-up.sh`, the setup helper every stack gets (CI secrets, deploy account, pull secret, Traefik, cert-manager, metrics-server, ECS/Cloud Run/Fly/Render/VM setup, Jenkins job, first push). `#@if` lines pick the steps per stack; `build.py` copies it into `gen.js` |
| `worker/index.js`, `lib/gen.mjs`, `wrangler.jsonc` | Cloudflare Worker behind the one-line install: `curl -fsSL "https://pipelinepass.com/i?ci=github&lang=python" \| bash`. `lib/gen.mjs` is built from `gen.js` |
| `.assetsignore` | Source and tooling files that are not served |
| `errors.js` | The error library and log matcher behind "Fix an error" (paste a whole log: it finds the failing lines and the fix) |
| `tools/test-install-url.mjs` | Checks that the script "View the script" shows (and hashes) is byte for byte what `/i` serves |
| `assets/vendor/` | JSZip for the zip download, served from pipelinepass.com instead of a CDN |
| `tools/test-errors.js`, `tools/logs/` | Sample CI logs and the check that each one matches the right fix, or none |
| `errors/`, `sitemap.xml` | One page per error, built by `node tools/build-pages.js` (rerun after editing `errors.js`) |
| `tools/validate.js` | Checks every stack the generator can produce: YAML parses, shell lines parse, Helm templates render |
| `tools/emit.js` | Writes generated files for the real-runner checks |
| `tests/deploy-scripts.sh` | Runs the generated ECS, Cloud Run and Render deploy scripts against stand-in `aws`, `gcloud` and `curl` commands |
| `tests/oidc-setup.sh` | Runs the setup helper for GitHub + ECS and GitHub + Cloud Run against stand-in `aws`, `gcloud` and `gh`: the OIDC trust accepts only the repository, no key is created, old keys are removed; production approval is only reported once read back from GitHub, and a refusal keeps production blocked |
| `tools/test-warnings.mjs` | In a real browser: the security and known-issues warnings, and the upgrade link, are beside the install command in Quick start and Customize, for the dry run and the install, and are the same component in both. A release requirement |
| `tests/test-db.mjs` | The temporary PostgreSQL, MySQL, Redis and MongoDB for CI tests, run for real: for GitHub, GitLab, Bitbucket and Jenkins, the generated test job is started the way each one starts it, against the real services and Node.js and Python sample apps whose tests need them (alone and together) and the database migration. Also checks the tests fail without it, the files hold no database when it's off, and Jenkins leaves no container or network behind. Isolation: GitHub's ports answer on 127.0.0.1 only, Jenkins' services can't be reached from Docker's default network, the MySQL `app` account can't touch other databases, and the MongoDB `app` account can't manage users or the server (and there's no anonymous access). The MySQL and Redis services also run, as generated, on a real GitHub runner (`test-services-github`) |
| `tools/test-readiness.mjs` | In a real browser: after a folder drop, the readiness table names the database, missing settings, cloud-dependent tests, a port written in the code, several Go programs to choose from and a missing lockfile, in Quick start and Customize, recommends (never switches on) temporary PostgreSQL, MySQL or Redis for the CI tests, and never opens `.env` files. A release requirement |
| `tests/image-secrets.sh` | Every generated `.dockerignore` keeps `.env`, `.env.*` and nested environment files out; the one-line install adds those rules to your own `.dockerignore` only after asking; then, with Docker, real images for each language built with dummy credentials planted, every layer searched for them. A release requirement |
| `tests/install-dry-run.sh` | Runs the one-line command's `--dry-run` for a few stacks against stand-in `gh`, `aws` and `gcloud`: the folder stays byte for byte the same and no change reaches GitHub or the cloud |
| `tests/existing-files.sh` | Runs the one-line install and the setup helper for real in a throwaway git repository: stop, keep and replace for files that already exist, symlinks never written through, undo restores everything but a file you edited, and the helper's commit holds only PipelinePass's files |
| `tests/file-safety.sh` | Twelve scenarios for a project that already has things in it, run for real with the questions answered through a terminal and every file and git's state compared byte for byte: an existing Dockerfile, CI workflow, Helm chart and `.env`, uncommitted and staged work, an interrupted install (a failed write and a kill), running it twice, undo after your own edits, the dry run, declining each question, and missing permissions (a read-only folder, a commit hook that rejects, a push without access) |
| `tests/approval-gate.sh` | Runs the production job's approval check from generated GitHub workflows against a stand-in `gh`: production only goes ahead with a required reviewer, or with `PRODUCTION_WITHOUT_APPROVAL=true` |
| `tests/release-gate.sh` | Runs `tools/release.sh` (the last job of verify.yml on `main`) against a stand-in `gh` and a real git remote: a release, its `verification.json` and the `production` branch only appear when every check passed on the head of `main` |
| `tests/no-tests.sh` | Runs each language's and framework's generated test step for real on the sample app with its tests removed: a warning by default, a failure with Require tests, a pass with tests, a failure for a failing test |
| `tools/test-first-deploy.mjs` | First-deployment failures found in real projects (Benchmark 4), each as a rule: the Python version in every generated file, Quarkus in the Maven image, the Go test step, Django's `ALLOWED_HOSTS` and packages from another registry in the readiness check |
| `tools/test-verified.mjs` | Checks that the release check on the page shows the deployed release's own verify run, or says it's unavailable |
| `tests/e2e-ssh.sh` | Deploys a generated stack to a stand-in VM over SSH (Docker Compose), rolls back a crashing image, and refuses a wrong host key |
| `examples/` | Tiny sample apps the checks build and run: one per language (Node, Python, Go, Java), and one per other framework (`node-next`, `node-nest`, `python-fastapi`, `python-django`, `python-generic`, `go-custom`, `java-gradle`, `java-quarkus`; `python-pyver` requires Python 3.13 and runs on the 3.14 the page detects; `node-generic` uses `examples/node`) |
| `examples/try/` | The page's four example projects, built into the page. CI runs `ready` ("Ready to deploy") through the generated pipeline on every push: the test step, the image, and an HTTP 200 from the running container |
| `.github/workflows/verify.yml` | Runs all of the above on every push |

## Change the site

```sh
# edit src/index.src.html, gen.js, errors.js or tools/up.tpl.sh, then:
python3 tools/build.py
node tools/build-pages.js
```

Commit and push: Cloudflare deploys `main` automatically.

## Run locally

```sh
python3 -m http.server   # then open http://localhost:8000
```

## Checks

```sh
cd tools && npm install
(cd tpl && go build -o /tmp/tpl .)
TPL=/tmp/tpl node validate.js
node test-errors.js
node test-install-url.mjs
```

On every push, `verify.yml` also lints the generated GitHub workflows (actionlint) and Dockerfiles (hadolint), then for each language runs the generated test commands, builds the generated Dockerfile, checks the image runs as a numeric non-root user, checks the container answers on its port, runs the Trivy gate, and deploys the generated Helm chart (with Ingress and autoscaling) to a throwaway kind cluster and calls the app through its Service. It also runs `tests/deploy-scripts.sh`, `tests/oidc-setup.sh`, `tests/install-dry-run.sh` and `tests/e2e-ssh.sh` for the non-Kubernetes targets.

## Deploy

Cloudflare → Workers & Pages → this repo (Workers Builds). No build command. Cloudflare Workers Builds reads `wrangler.jsonc`: static files from the root, `worker/index.js` answers `/i`.

## Found a failure the generator doesn't handle?

Open an issue with the stack you picked and the error. Every fix becomes another entry on the site's "failures you won't hit" list.

## Branches and releases

- `dev`: all work lands here first. The verify workflow runs on every push, and Cloudflare builds a preview
  link for the branch, so changes can be checked before they reach pipelinepass.com.
- `main`: releases. A release is: bump `VERSION` and add its `CHANGELOG.md` section on `dev`, then merge `dev`
  into `main` once it has been checked on the preview. Nothing is published by the push itself: verify.yml runs
  on `main`, and only if every job passed does its last job (`tools/release.sh`) confirm the commit is still the
  head of `main`, tag `vX.Y.Z`, publish the GitHub Release with those notes and `verification.json`, and move
  `production` to it.
- `production`: what pipelinepass.com runs. Only `tools/release.sh` moves it, by fast-forward, to a verified
  release. Cloudflare Workers Builds deploys this branch as production (Settings → Build → Branch control).
- Versions are `0.x.y` while in beta: new features bump the minor number, fixes bump the patch number.

## License

[MIT](LICENSE). The files PipelinePass generates into your project (pipelines, Dockerfiles, Helm charts, deploy scripts) are yours: use, change and share them with no conditions, no notice needed.

To report a security problem, see [SECURITY.md](SECURITY.md).
