# Benchmark 5: what the first run shows

The first run is `benchmark-5-initial.md`, unedited: realworld run 51551149476 on `f2fdb33`, which is release 0.16.1
with only the harness changed. The causes below come from each case's job log. The readiness report for each case
is the one the harness saved before the run. For the full lists of what it flagged, the same detection was run again
locally afterwards: same code, same pinned commits, and the same verdict in every case.

## The numbers

| Measure | Benchmark 5 (fresh, 20) | Benchmark 4 first run (fresh, 20) |
| --- | --- | --- |
| Detection matches the expected answer | 15 (75%) | 17 (85%) |
| Image builds | 8 (40%) | 17 (85%) |
| Container answers HTTP at all | 0 | 7 |
| **First-run success** | **0** | 4 |
| ... of the apps that need nothing PipelinePass doesn't provide | 0 of 2 | 4 of 8 |

The readiness check, against the first run:

| | First run failed | First run succeeded |
| --- | --- | --- |
| **Predicted a failure** | 17 correct warnings | 0 false alarms |
| **Predicted success** | 3 missed failures | 0 correct all-clears |

**How to read the prediction numbers.** All 20 first runs failed, so this batch can't show a false alarm. "17 of 17
warnings were right" says nothing about how often the check warns when it shouldn't. What it does show is the miss
rate: the check predicted 17 of the 20 failures (85%). The verdict alone also overstates how well it understood the
apps: most "config" verdicts came from a database connection, which nearly every one of these apps has.

## Did the report name the actual cause?

"Actual cause" means what stopped the first run, whether the image build, the container start or the endpoint, as the
job log shows it. The app's own tests also failed in 16 of 20 cases; those are listed separately below.

| Case | Verdict | What stopped the first run | Named by the report? |
| --- | --- | --- | --- |
| bookorbit | unsupported | a pnpm workspace: `pnpm` not found, no build script at the root | **Yes, as the stop** (pnpm workspace) |
| eladmin | unsupported | multi-module Maven: the image's `COPY src` found no root `src/` | **Yes, as the stop** (Multi-module Maven) |
| litemall | unsupported | multi-module Maven, the same | **Yes, as the stop** |
| zfile | unsupported | Java 25: `release version 25 not supported` on the Java 21 image (*) | **Yes, as the stop** (Java 25) |
| sentry | config | `No module named 'sentry'`: the package is under `src/` | Warned only (src layout). The verdict came from its databases |
| Douyin_TikTok_Download_API | config | wrong start command (`main:app`; its app is a factory in `src/dtk`) | Warned only (Startup command, src layout) |
| paperless-ngx | config | a dependency only on a custom index (`sqlite-vec==…+paperless.3`, in uv.lock) | Warned only (Lockfile not used) |
| simple-login | config | a dependency from a custom source (`sl-pgp`, in uv.lock) | Warned only (Lockfile not used) |
| mean | config | `npm install --package-lock-only` failed (ERESOLVE): no npm lockfile, Yarn's ignored | Warned only (npm, not Yarn) |
| superset | config | dependency conflict: installed from pyproject.toml without the pins in `requirements/base.txt` | No |
| habitica | unsupported | `npm ci` exit 127: its postinstall runs `git` and `gulp`, which the image doesn't have | No. It stopped on Node.js 26, a real but different problem |
| ghostfolio | config | `npm ci` failed in postinstall (`prisma generate`), which runs before the source is copied in (**) | No |
| alist | config | needs the `server` argument: without it, it prints help and exits | No |
| gin-vue-admin/server | config | listens on 8888 (config.yaml), not PORT | No |
| fiber-go-template | config | listens on SERVER_HOST:SERVER_PORT, not PORT | No. It listed 19 settings missing from .env.example, but not these two |
| go-scaffold | config | build: generated gRPC code (`api/v1`) is not committed | No |
| geopulse | config | multi-module Maven (as eladmin) | **No: the check exists but never saw the file** (below) |

Of the 17 correct warnings: **4 named the cause as the reason for the verdict, 5 warned about it without
making it the reason, and 8 didn't name it.** Seen another way, the report gave the reason that actually stopped the run
in 4 of the 20 cases.

The 3 missed failures (verdict "review", warnings only):

| Case | What stopped the first run | Warned about? |
| --- | --- | --- |
| HivisionIDPhotos | taken as Flask; the FastAPI app (`deploy_api:app`) needs packages in `requirements-app.txt` | Yes, warning only (Startup command) |
| NextChat | `next.config.mjs` imports `webpack`, a dev dependency the production image leaves out; its lint crashed under npm-resolved versions | Partly (npm, not Yarn) |
| Palmr | the root package.json isn't an app; its `prepare` script needs `git` | Partly (Startup command, npm, not pnpm) |

(*) zfile's first attempt never got that far: Docker Hub refused the image pull (403 on the token request), which is
infrastructure. That one job was re-run once to find the real cause; the initial result is kept as it was.
(**) The log is cut to its last lines: it shows `prisma generate` failing during `npm ci`, and the Dockerfile runs
`npm ci` before `COPY . .`. That the schema was missing is inferred, not seen.

## What this says about the readiness engine

1. **Its stops are reliable when they fire.** Every "unsupported" stop named a real problem that would have broken the
   run: pnpm workspace, multi-module Maven twice, Java 25, Node.js 26. In 4 of those 5 cases it was the problem that
   actually broke the run.
2. **Its "config" verdict is mostly about databases.** That was right as a prediction here, because these apps do need
   their databases. But none of the 12 "config" cases got far enough to fail on a database: each broke on something
   else first, which the report warned about in 5 and didn't mention in 7.
3. **The largest blind spot is how the app starts:** a port of its own from a config file (gin-vue-admin, fiber; and
   eladmin, mean, go-scaffold behind their build failures), a required start argument (alist, go-scaffold), and
   build steps that need more than the lockfile (postinstall scripts that need git, gulp or the source).
4. **A scan-limit bug:** the report reads at most 700 files, in alphabetical order. In geopulse, the backend's
   sources use up the budget before the root `pom.xml` (file 813), so the multi-module stop never ran. Root
   manifests should be read first. Other large repositories may have lost root files the same way; this was only
   checked for geopulse.

## Other causes, for later

These are not fixed: development is frozen for this benchmark. They are candidates, each to be measured on repositories
outside this batch before it counts:

- Python: dependencies only available through uv.lock's sources or a custom index (2); pins kept in
  `requirements/*.txt` beside a pyproject (1); the start command for src layouts and app factories (3 detection
  misses: paperless, Douyin, superset).
- Node.js: `npm ci` running before the source is copied, so a postinstall can't use it (1, inferred), and an image
  without git (2); Next.js config importing dev dependencies at run time (1).
- Go and Java: the port from the app's own config file, not PORT (2 seen, 3 more behind earlier failures); start
  subcommands (2); generated code not in the repository (1).
- Tests: 16 of 20 failed. Two Go apps failed `go vet` (run by `go test`) on their own code; most others need their
  database or a tool the CI image doesn't have.
