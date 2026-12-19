# Changelog

Versions follow `MAJOR.MINOR.PATCH`. While PipelinePass is in beta the major version stays `0`:
new features bump the middle number, fixes bump the last one. Every release is a git tag and a
GitHub Release; the live site shows its version in the footer.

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
