# Real-world check

PipelinePass run on public repositories, the way a user would use it. Each stage is measured on its own:

- **Detection**: does dropping the folder on the page pick the right language, framework, start command and
  Go build path? The page's own detection code (`index.html`, `window.ppDetect`) reads each checkout.
- **Image builds**: the project is prepared as the setup helper does (`package-lock.json`, gunicorn/uvicorn) and
  the generated Dockerfile is built.
- **Container starts**: started with `PORT` set as the Helm chart does, it answers HTTP at all.
- **Expected endpoint answers correctly**: each case names, before the run, the path to call and the status codes
  that count as correct (`"endpoint": {"path": "/", "status": [200]}`). A 404 or 401 is not a success. Lists made
  before this rule (`cases.json`, `holdout.json`, `benchmark-3.json`) use `GET /` answering 2xx, and the summary
  says so; every new list must define its endpoints, or the run stops.
- **Application tests**: the generated test step in the generated CI image: tests pass, there are no tests (a
  warning in CI), or they fail. "No tests" is counted separately, never as passing.
- **First-run pipeline and container success**: all of the above with nothing changed by hand: tests pass or
  there are none, the image builds, the endpoint answers correctly.
- **Infrastructure deployment** is not measured: the container runs on the runner, nothing is deployed.

`cases.json` lists each repository at a pinned commit, the expected detection, the layout that makes it
interesting, and what it needs that no generator can supply (a database, API keys, start flags). Monorepo roots
are included on purpose: the right answer there is "drop the app's own folder".

## Running it

On GitHub's runners (no proxy, the same machines a user's pipeline gets): the **realworld** workflow, by hand
from the Actions tab, or on any change to this folder on `dev`. Its summary is the success-rate table.

Locally (needs git, docker and Playwright's Chromium):

```bash
node tests/realworld/run.mjs /tmp/rw            # every case
RW_DETECT_ONLY=1 node tests/realworld/run.mjs /tmp/rw   # detection only, in seconds
node tests/realworld/summary.mjs /tmp/rw/results.json
```

Behind an intercepting proxy, set `PP_CA` (a CA bundle) and `PP_JKS` (a Java trust store) for the test step.
Image builds there can still fail on downloads that the build doesn't trust; GitHub's runners are the reference.

## The holdout batch

`holdout.json` holds 20 repositories chosen after the rules above were written, with their expected answers
recorded before the first run. That run, with the generator frozen, is kept unedited in
`results/holdout-1-initial.md`: it is the honest measure. Fixes made from it are measured again in later
`results/` files, but those cases count as tuned from then on, so the next honest measure needs new ones.

## Benchmark 3

`benchmark-3.json` is a second fresh batch of 20 (6 Python, 6 Node.js, 4 Go, 4 Java), chosen and answered on
2026-12-22, before any run, with the generator frozen at release 0.13.0 (`206a0f6`). It leans on unconventional
layouts: samples inside large monorepos (`"sparse": true` checks out only that folder), projects with their own
Dockerfiles, a pyproject-only app, both Maven and Gradle in one folder, and 10 of 20 that need a database or
settings. Its first run is kept unedited in `results/benchmark-3-initial.md`.

## Benchmark 4

`benchmark-4.json` is a third fresh batch of 20 (6 Python, 6 Node.js, 4 Go, 4 Java), chosen and answered on
2026-12-23 before any run, with the generator frozen at release 0.15.1 (`390d747`). None of its repositories (or
folders) is in an earlier list. It is the first list with its endpoints defined per case: the path to call and the
answers that count, written down with the rest. Two apps have only authenticated routes, so their expected answer
is the 401 of their login check, stated in the case. 12 of 20 need a database, keys, settings or a runtime
PipelinePass doesn't provide; they are named in `needs`. Its first run is kept unedited in
`results/benchmark-4-initial.md`.

## Adding cases

Add the repository with the answer you expect *before* running it, and prefer repositories the detection rules
were not written from: the current rules were tuned on this list, so new cases are the honest test.
