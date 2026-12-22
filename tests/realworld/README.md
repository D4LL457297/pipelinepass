# Real-world check

PipelinePass run on public repositories, the way a user would use it, to measure two things:

- **Detection**: does dropping the folder on the page pick the right language, framework, start command and
  Go build path? The page's own detection code (`index.html`, `window.ppDetect`) reads each checkout.
- **First deploy**: with what was detected and nothing changed by hand, does the first push go green and the
  app come up? The project is prepared as the setup helper does (`package-lock.json`, gunicorn/uvicorn), the
  generated test step runs in the generated CI image, the generated Dockerfile is built, and the container,
  started with `PORT` set as the Helm chart does, must answer HTTP below 500.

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

## Adding cases

Add the repository with the answer you expect *before* running it, and prefer repositories the detection rules
were not written from: the current rules were tuned on this list, so new cases are the honest test.
