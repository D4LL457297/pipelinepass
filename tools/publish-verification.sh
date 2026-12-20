#!/usr/bin/env bash
# Attaches verification.json to the GitHub Release vVERSION: which verify.yml run checked that release's commit,
# and whether it passed. pipelinepass.com reads this file (a release download, not the rate-limited API) for the
# release check under "How this stack is tested".
#   tools/publish-verification.sh                       newest finished verify.yml run of the release's commit
#   tools/publish-verification.sh CONCLUSION RUN_URL     this run's own result (the last job of verify.yml)
# Needs GH_TOKEN with contents: write (and actions: read for the first form).
set -euo pipefail
v="$(tr -d '[:space:]' < VERSION)"; tag="v$v"
for _ in $(seq 1 20); do gh api "repos/$GITHUB_REPOSITORY/releases/tags/$tag" >/dev/null 2>&1 && break; echo "waiting for release $tag"; sleep 15; done
gh api "repos/$GITHUB_REPOSITORY/releases/tags/$tag" >/dev/null 2>&1 || { echo "No release $tag, nothing to attach"; exit 0; }
sha="$(gh api "repos/$GITHUB_REPOSITORY/commits/$tag" -H 'Accept: application/vnd.github.sha')"
if [ "$#" -eq 2 ]; then
  conclusion="$1"; url="$2"; at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
else
  run="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/verify.yml/runs?head_sha=$sha&status=completed&per_page=20" \
    --jq '[.workflow_runs[]] | sort_by(.updated_at) | last // empty | [.conclusion, .html_url, .updated_at] | @tsv')"
  [ -n "$run" ] || { echo "No finished verify.yml run for $sha yet"; exit 0; }
  IFS=$'\t' read -r conclusion url at <<< "$run"
fi
[ "$(git rev-parse HEAD)" = "$sha" ] || { echo "HEAD is not $tag ($sha): leaving its verification alone"; exit 0; }
printf '{"version":"%s","sha":"%s","conclusion":"%s","url":"%s","at":"%s"}\n' "$v" "$sha" "$conclusion" "$url" "$at" > verification.json
cat verification.json
gh release upload "$tag" verification.json --clobber -R "$GITHUB_REPOSITORY"
