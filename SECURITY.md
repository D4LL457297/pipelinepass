# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue, pull request or discussion.

Use GitHub's private reporting: open the [Security tab](https://github.com/D4LL457297/pipelinepass/security) of this repository and choose **Report a vulnerability**. Only the maintainer sees the report.

Include what you can of:

- what is affected (see the list below) and which version or commit
- the steps to reproduce it, or a proof of concept
- what an attacker could do with it

Please give us a reasonable time to fix the problem before you share it publicly. Once it is fixed, the release notes credit you if you'd like.

## What's covered

- **pipelinepass.com**: the site, and the Worker behind it (`worker/index.js`)
- **The one-line install command** and the script it downloads
- **The setup helper** (`pipelinepass-up.sh`), which runs with your cloud and Git credentials
- **The files PipelinePass generates**: pipelines, Dockerfiles, Helm charts and deploy scripts. A generated file that leaks a secret, grants more access than it needs, or can be made to run untrusted code is a vulnerability.

Problems in the tools the generated files use (GitHub Actions, Docker, Helm, a cloud provider's CLI) belong with those projects, but tell us too if PipelinePass uses them in an unsafe way.

## Supported versions

Only the latest release, the one running on pipelinepass.com, gets security fixes. Files you generated earlier are yours: when a fix changes what PipelinePass generates, the release notes say so, so you can generate them again.

## What PipelinePass touches

[pipelinepass.com/security](https://pipelinepass.com/security) lists everything the install command and the setup helper read, write, create and delete, in your project and in your cloud account.
