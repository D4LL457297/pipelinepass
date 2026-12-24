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

Expected answers changed after the fact, with the reason:

- `w3tecch/express-typescript-boilerplate` and `gothinkster/node-express-realworld-example-app`: `generic` to
  `express` (23 Dec 2026). Both are Express apps written in TypeScript. They were recorded as `generic` when
  PipelinePass couldn't detect TypeScript Express; since that support (`5d316d6`) it finds Express, which is right.
  Neither changes a first-run result: both still fail for other reasons (failing tests, and an npm install).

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

First run (release 0.15.1): detection 17 of 20, images built 17, containers answering 7, **4 of 20 deployed
with the expected answer** (4 of the 8 that need nothing PipelinePass doesn't provide). Why each of the other 16
failed, from the job logs:

| Cause | Cases | What changed (0.16.0-dev) |
| --- | --- | --- |
| PipelinePass: the project needs Python 3.13+, the image was 3.12 | fastapi-nano | Python follows the project; a choice in Customize |
| PipelinePass: a Quarkus app's jar wasn't where the image looked | quarkus getting-started | The image runs `target/quarkus-app` |
| PipelinePass: entry point not found (Flask on one line in `pyproject.toml`; FastAPI in a package) | flask javascript example, fastapi-nano | Detection rules, with tests |
| PipelinePass: a pom linking Spring Boot in a comment taken as Spring Boot | spring-framework-petclinic | Comments ignored |
| Harness: the image was built from the folder the tests had just changed | flaskr-tdd (its tests emptied the committed SQLite database) | Built from the commit, as a separate CI job is |
| Settings: Django's `ALLOWED_HOSTS` doesn't include the host | healthchecks | Named by the readiness check |
| The project: lockfile rejected by npm 11 (older npm accepts it) | node-express-mongoose-demo | Explained by "Fix an error"; the fix is the project's |
| The project: packages from a private registry with a self-signed certificate | nestjs-realworld | Named by the readiness check |
| The project: its own pytest settings point at a missing `tests/` | fastapi-nano (tests) | None: the project's configuration |
| The project: artifacts Maven Central doesn't have | spring-framework-petclinic (build) | None; also a `.war`, which the readiness check already stops |
| The app: redirects plain HTTP to HTTPS in production (302) | the-example-app.nodejs | None: correct behind HTTPS; counted as a miss, as answered before the run |
| The project: Django 1.10 pinned, which imports `distutils` (removed in Python 3.12) | django-realworld | Stopped by the readiness check, with the upgrade to make |
| A Go app that exits when its `.env` file is missing (the file holds secrets, so it's never in the image) | amitshekhariitbhu, Massad | Stopped before the deploy, with the code change (`_ = godotenv.Load()`, or viper reading the environment). Also true of two earlier cases: bxcodec/go-clean-arch, zhashkevych/todo-app |
| `npm start` runs `pm2 start`, which returns at once (the container stops) | danielfsousa | The page starts the file pm2 names (`node src/index.js`); with `npm start` kept, readiness stops it with that fix. It still needs MongoDB and its settings |
| Settings read with the `config` package from a `config/default.json` that's in `.gitignore` | devconnector | Stopped before the deploy, naming the settings and the fix (`custom-environment-variables.json`). It still needs MongoDB |
| A database, keys or settings PipelinePass doesn't provide | 4 others | Named by the readiness check, as before; MongoDB for CI tests is now available for Node.js and Python |

The 0.16.0-dev runs are on the same 20 after fixes made from them, so they are *not* an independent measure:
they are kept in `results/benchmark-4-after-fixes.md`. The honest test of these fixes is a fifth, unseen batch.

## Benchmark 5: protocol, written before any repository was chosen

Written on 2026-12-24, before choosing a repository. The product is frozen at release **0.16.1** (`1480cc0`): the
first run measures that release, unchanged, and fixes found from it come afterwards.

**Choosing the 20.** Same mix as Benchmark 4: 6 Python, 6 Node.js, 4 Go, 4 Java. For each slot, a GitHub search
fixed in advance, run once, sorted by stars:

| Slots | Search |
| --- | --- |
| 2 Django, 2 FastAPI, 2 Flask | `language:Python topic:<django, fastapi or flask> stars:>100 pushed:>2026-01-01 archived:false` |
| 2 Express, 2 NestJS, 1 Next.js, 1 Fastify | `language:<JavaScript or TypeScript> topic:<express, nestjs, nextjs or fastify> stars:>100 pushed:>2026-01-01 archived:false` (both languages, merged by stars) |
| 2 Gin, 1 Echo, 1 Fiber | `language:Go topic:<gin, echo or fiber> stars:>100 pushed:>2026-01-01 archived:false` |
| 3 Spring Boot, 1 Quarkus | `language:Java topic:<spring-boot or quarkus> stars:>100 pushed:>2026-01-01 archived:false` |

Walking each list from the top, the first repositories that meet all of these are taken, and every one skipped is
written down with the reason:

- It is an application that serves HTTP: not a library, framework, SDK, plugin, CLI, desktop or mobile app, course,
  or list of links.
- It deploys as one app from its root, or from one folder its README names as the server (a full-stack repo with
  `backend/`, say). Not a collection of many separate apps.
- It isn't in an earlier list (`cases.json`, `holdout.json`, `benchmark-3.json`, `benchmark-4.json`).
- Its default branch builds from source in the repository (not only from a published image).

Nothing is skipped for being hard: needing a database, keys, an old runtime or an unusual layout is a reason to
record it in `needs`, not to leave it out.

**Recorded per case before the run** (in `benchmark-5.json`): the pinned commit, the expected detection (language,
framework, start command or build path where it matters), the endpoint to call and the answers that count, and
`needs`: what it requires that PipelinePass doesn't provide. Read from the repository only; PipelinePass isn't run
on it before the benchmark.

**The measures.** The six existing ones, unchanged, plus one new one: **did the readiness check predict the first
run?** The harness records the page's readiness report for each case before anything runs. It predicts a failure
when its verdict is `unsupported` (a stop) or `config` (something required is missing); `review` (warnings only)
and `ready` predict success. Against the first-run result:

| | First run failed | First run succeeded |
| --- | --- | --- |
| **Predicted a failure** | correct warning | false alarm |
| **Predicted success** | missed failure | correct all-clear |

Reported as counts, with the share of failures predicted, the share of warnings that were right, and the share of
all-clears that were right. For each correct warning, whether the report named the actual cause of the failure is
judged by hand from the job logs and written in the results, case by case, as its own count.

The first run is kept unedited in `results/benchmark-5-initial.md`.

**Chosen** on 2026-12-24 (`benchmark-5.json`; the searches and every repository passed over, with the reason, in
`benchmark-5-search/`). Two rules were made precise while choosing, and applied to every slot: a repository "deploys
as one app" when its root builds one application (a root image, or one root package that is the app) or its README
names one folder as the server; "an application" excludes desktop tools and device software. These are larger,
more production-like apps than earlier batches: **18 of 20 need something PipelinePass doesn't provide** (a
database, a secret, a settings file, a start argument or a port of their own), named in `needs`. Only NextChat and
zfile need nothing. So the first-run count will be low by construction; the prediction measure is what this batch
tests most: whether the readiness check says so, and why, before the run.

First run (release 0.16.1, run 51551149476): detection 15 of 20, images built 8, containers answering 0, **0 of 20
deployed** (0 of the 2 that need nothing). The readiness check predicted 17 of the 20 failures, with no false alarms
possible since nothing succeeded. It named the cause that actually stopped the run in 4 cases, warned about it in 5
more, and missed it in 8. Its three missed failures were all "review" verdicts. Causes, case by case, and what this
says about the engine: `results/benchmark-5-analysis.md`.

**From now on Benchmark 5 is a regression suite.** Its results after a fix are kept apart from independent ones: they
show that a known failure stays fixed, not how PipelinePass does on projects it hasn't seen.

## Benchmark 6: the plan

Agreed on 2026-12-24, after Benchmark 5; the full protocol is written, and all 30 repositories and answers frozen,
before any run. Three groups of 10, reported separately: **self-contained apps** (automatic deployment), **apps that
need configuration** (diagnosis and guided setup) and **complex production apps** (compatibility and limits).

Two outcomes per app: **unassisted** (nothing changed by hand) and **guided** (only the instructions PipelinePass gave
before the run are followed). The harness records the first blocker the report names, so "exact blocking cause" is
compared with the job log.

| Measure | Target |
| --- | --- |
| Detection | at least 95% |
| Self-contained first-run success | at least 90% |
| Failures predicted | at least 90% |
| Exact blocking cause identified | at least 80% |
| Guided deployment success | at least 80% |
| False alarms, among successful first runs | under 5% |

Counts are always shown beside percentages: with groups of 10, one app is 10 points.

## Adding cases

Add the repository with the answer you expect *before* running it, and prefer repositories the detection rules
were not written from: the current rules were tuned on this list, so new cases are the honest test.
