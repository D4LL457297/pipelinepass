#!/usr/bin/env bash
# Publishes a release only after verification. The last job of verify.yml on a push to main runs this:
#   1. every required check of this run passed (NEEDS, plus every other job of the run, read back from the API)
#   2. the commit is still the head of main, and is the commit that was checked out and tested
#   3. the GitHub Release vVERSION is created as a draft with verification.json (this run, its commit, success)
#      attached, and only then published, so the tag and the release never exist without a passing result
#   4. the production branch is moved to this commit: Cloudflare deploys pipelinepass.com from it, so the website
#      only ever runs a verified release, and the page's "Verified release" badge reads the file from step 3
# If a check failed, nothing is published and the website stays on the last verified release.
#   NEEDS='{"generator":{"result":"success"},...}' tools/release.sh
# Needs GH_TOKEN with contents: write and actions: read, and a checkout of GITHUB_SHA that can push.
set -euo pipefail
R="$GITHUB_REPOSITORY"; sha="$GITHUB_SHA"; run="$GITHUB_SERVER_URL/$R/actions/runs/$GITHUB_RUN_ID"
stop() { echo "::error::Not published: $*"; exit 1; }

# 1. Every required check passed.
bad="$(jq -r 'to_entries[] | select(.value.result != "success") | "\(.key) (\(.value.result))"' <<< "$NEEDS")"
[ -z "$bad" ] || stop "required checks did not pass: $(tr '\n' ' ' <<< "$bad")"
jobs="$(gh api "repos/$R/actions/runs/$GITHUB_RUN_ID/jobs?filter=latest&per_page=100")"
others="$(jq --arg me "${RELEASE_JOB:-Publish the verified release}" '[.jobs[] | select(.name != $me)]' <<< "$jobs")"
[ "$(jq length <<< "$others")" -gt 0 ] || stop "could not read this run's checks"
bad="$(jq -r '.[] | select(.conclusion != "success") | "\(.name) (\(.conclusion // .status))"' <<< "$others")"
[ -z "$bad" ] || stop "checks in this run did not pass: $(tr '\n' ' ' <<< "$bad")"
echo "All $(jq length <<< "$others") checks of this run passed."

# 2. The commit matches: what was tested is what is checked out, and it is still the head of main.
[ "$(git rev-parse HEAD)" = "$sha" ] || stop "the checkout is $(git rev-parse HEAD), not the tested commit $sha"
head="$(gh api "repos/$R/commits/main" -H 'Accept: application/vnd.github.sha')"
if [ "$head" != "$sha" ]; then
  echo "main has moved on to $head; that commit's own verification decides its release. Nothing published for $sha."
  exit 0
fi

# 3. Publish the release with its verification attached.
v="$(tr -d '[:space:]' < VERSION)"; tag="v$v"
# Only a plain MAJOR.MINOR.PATCH is released: dev's 0.14.0-dev (shown in its footer) never becomes a tag
[[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || stop "VERSION is $v: set it to the release number (MAJOR.MINOR.PATCH) to release"
printf '{"version":"%s","sha":"%s","conclusion":"success","url":"%s","at":"%s"}\n' \
  "$v" "$sha" "$run" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > verification.json
if gh api "repos/$R/git/ref/tags/$tag" >/dev/null 2>&1; then
  tagged="$(gh api "repos/$R/commits/$tag" -H 'Accept: application/vnd.github.sha')"
  [ "$tagged" = "$sha" ] || stop "$tag is already released at $tagged. Bump VERSION to release $sha"
  echo "$tag is this commit already (a re-run): refreshing its verification.json"
  gh release upload "$tag" verification.json --clobber -R "$R"
else
  # A draft left by an earlier attempt that stopped halfway is removed, so the release is made in one piece.
  for id in $(gh api "repos/$R/releases?per_page=100" | jq -r --arg t "$tag" '.[] | select(.draft and .tag_name == $t) | .id'); do
    gh api -X DELETE "repos/$R/releases/$id" >/dev/null
  done
  awk -v v="$v" '$0 ~ "^## "v"( |$)" {on=1; next} /^## / {on=0} on' CHANGELOG.md > notes.md
  [ -s notes.md ] || stop "CHANGELOG.md has no '## $v' section"
  gh release create "$tag" verification.json --draft --target "$sha" --title "$tag (beta)" --notes-file notes.md -R "$R"
  gh release edit "$tag" --draft=false -R "$R"
  tagged="$(gh api "repos/$R/commits/$tag" -H 'Accept: application/vnd.github.sha')"
  [ "$tagged" = "$sha" ] || stop "$tag points at $tagged, not $sha"
  echo "Released $tag ($sha) with its verification"
fi
cat verification.json

# 4. Update the website: production only moves forward, and only to a verified release.
git push origin "$sha:refs/heads/production"
echo "production is now $sha: Cloudflare deploys it to pipelinepass.com"
