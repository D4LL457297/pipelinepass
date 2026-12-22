#!/usr/bin/env bash
# Runs tools/release.sh against a stand-in gh and a real git remote: a release, its verification.json and the
# production branch (what pipelinepass.com deploys) only appear when every check passed on the head of main.
#   tests/release-gate.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; export W; trap 'rm -rf "$W"' EXIT
mkdir -p "$W/stub"
fail() { echo "FAIL: $*"; [ -f "$W/out" ] && cat "$W/out"; [ -f "$W/calls" ] && cat "$W/calls"; exit 1; }
pass() { echo "PASS: $*"; }

# gh stand-in. JOBS = the run's jobs (JSON), MAIN = head of main, TAG = the tag's commit ("" = no tag),
# DRAFTS = ids of draft releases for the tag. Every call is logged; release create keeps a copy of the asset.
cat > "$W/stub/gh" <<'EOF'
#!/usr/bin/env bash
echo "gh $*" >> "$W/calls"
case "$1 $2" in
  "api repos/acme/pp/actions/runs/42/jobs?filter=latest&per_page=100") echo "$JOBS" ;;
  "api repos/acme/pp/commits/main") echo "$MAIN" ;;
  "api repos/acme/pp/git/ref/tags/v1.2.3") [ -n "$TAG" ] || { echo "HTTP 404" >&2; exit 1; }; echo '{}' ;;
  "api repos/acme/pp/commits/v1.2.3") [ -n "$TAG" ] && echo "$TAG" || echo "$CREATED" ;;
  "api repos/acme/pp/releases?per_page=100") printf '[%s]' "$(for i in $DRAFTS; do printf '{"id":%s,"draft":true,"tag_name":"v1.2.3"},' "$i"; done | sed 's/,$//')" ;;
  "api -X") ;;
  "release create") cp verification.json "$W/attached.json" ;;
  "release edit"|"release upload") ;;
  *) echo "unexpected gh $*" >&2; exit 2 ;;
esac
EOF
chmod +x "$W/stub/gh"

# A repository with a remote: main has one commit, VERSION 1.2.3 and its CHANGELOG section.
git init -q --bare "$W/remote.git"
git -c init.defaultBranch=main init -q "$W/repo"
cd "$W/repo"
git config user.email t@example.com; git config user.name t
echo 1.2.3 > VERSION; printf '# Changelog\n\n## 1.2.3 (today)\n\n- A change\n\n## 1.2.2\n\n- Older\n' > CHANGELOG.md
git add -A; git commit -qm one; git remote add origin "$W/remote.git"; git push -q origin HEAD:main
SHA="$(git rev-parse HEAD)"

ok='{"jobs":[{"name":"Every stack","conclusion":"success"},{"name":"Real build and run (node)","conclusion":"success"},{"name":"Publish the verified release","conclusion":null,"status":"in_progress"}]}'
NEEDS_OK='{"generator":{"result":"success"},"runtime":{"result":"success"}}'

run() {  # run EXPECTED_EXIT NEEDS JOBS MAIN TAG DRAFTS
  local code=0
  rm -f "$W/calls" "$W/attached.json"; git --git-dir="$W/remote.git" update-ref -d refs/heads/production
  PATH="$W/stub:$PATH" GITHUB_REPOSITORY=acme/pp GITHUB_SHA="$SHA" GITHUB_RUN_ID=42 GITHUB_SERVER_URL=https://github.com \
    GH_TOKEN=dummy NEEDS="$2" JOBS="$3" MAIN="$4" TAG="$5" DRAFTS="$6" CREATED="$SHA" \
    bash "$ROOT/tools/release.sh" > "$W/out" 2>&1 || code=$?
  touch "$W/calls"
  [ "$code" = "$1" ] || fail "exit $code, expected $1"
}
production() { git --git-dir="$W/remote.git" rev-parse -q --verify refs/heads/production || true; }
nothing_published() {
  ! grep -q '^gh release' "$W/calls" || fail "$1: a release was touched"
  [ -z "$(production)" ] || fail "$1: production was moved"
}

run 1 '{"generator":{"result":"success"},"runtime":{"result":"failure"}}' "$ok" "$SHA" "" ""
grep -q 'required checks did not pass: runtime (failure)' "$W/out" || fail "failed check not named"
nothing_published "a required check failed"
pass "A required check failed: no release, no tag, the website stays where it was"

run 1 '{"generator":{"result":"success"},"runtime":{"result":"cancelled"}}' "$ok" "$SHA" "" ""
nothing_published "a required check was cancelled"
pass "A required check was cancelled: nothing published"

run 1 "$NEEDS_OK" '{"jobs":[{"name":"Every stack","conclusion":"success"},{"name":"Real build and run (java)","conclusion":"failure"},{"name":"Publish the verified release","conclusion":null}]}' "$SHA" "" ""
grep -q 'Real build and run (java) (failure)' "$W/out" || fail "failed job not named"
nothing_published "a job of the run failed"
pass "Any other job of the run failed: nothing published"

run 1 "$NEEDS_OK" '{"jobs":[{"name":"Publish the verified release","conclusion":null}]}' "$SHA" "" ""
nothing_published "no checks could be read"
pass "This run's checks can't be read: nothing published"

run 0 "$NEEDS_OK" "$ok" 0123456789012345678901234567890123456789 "" ""
grep -q 'main has moved on' "$W/out" || fail "no reason given when main moved"
nothing_published "main moved on"
pass "main moved on since this commit: its own run decides, nothing published for this one"

run 0 "$NEEDS_OK" "$ok" "$SHA" "" ""
grep '^gh release' "$W/calls" | grep -n '' > "$W/order"
grep -q '^1:gh release create v1.2.3 verification.json --draft --target '"$SHA"' --title v1.2.3 (beta) --notes-file notes.md' "$W/order" || fail "not created as a draft with verification.json"
grep -q '^2:gh release edit v1.2.3 --draft=false' "$W/order" || fail "not published after the file was attached"
jq -e --arg s "$SHA" '.version=="1.2.3" and .sha==$s and .conclusion=="success" and .url=="https://github.com/acme/pp/actions/runs/42"' "$W/attached.json" >/dev/null \
  || fail "verification.json: $(cat "$W/attached.json")"
grep -qx -- '- A change' notes.md || fail "release notes are not the 1.2.3 section"
! grep -q Older notes.md || fail "release notes include the older section"
[ "$(production)" = "$SHA" ] || fail "production was not moved to the release"
pass "Every check passed on the head of main: release created as a draft with verification.json, then published, then production moved to it"

run 0 "$NEEDS_OK" "$ok" "$SHA" "" "7 8"
for id in 7 8; do grep -q "gh api -X DELETE repos/acme/pp/releases/$id" "$W/calls" || fail "half-made draft $id not removed"; done
pass "Drafts left by an attempt that stopped halfway are removed first"

run 0 "$NEEDS_OK" "$ok" "$SHA" "$SHA" ""
grep -q 'gh release upload v1.2.3 verification.json --clobber' "$W/calls" || fail "re-run did not refresh verification.json"
! grep -q 'gh release create' "$W/calls" || fail "re-run created the release again"
[ "$(production)" = "$SHA" ] || fail "re-run did not move production"
pass "A re-run of the released commit refreshes its verification.json and production"

run 1 "$NEEDS_OK" "$ok" "$SHA" 0123456789012345678901234567890123456789 ""
grep -q 'Bump VERSION' "$W/out" || fail "no reason given for an already-released version"
nothing_published "version already released at another commit"
pass "VERSION already released at another commit: nothing published, the website stays on that release"

echo 1.2.4-dev > VERSION; git commit -qam dev; SHA0="$SHA"; SHA="$(git rev-parse HEAD)"; git push -q origin HEAD:main
run 1 "$NEEDS_OK" "$ok" "$SHA" "" ""
grep -q 'VERSION is 1.2.4-dev: set it to the release number' "$W/out" || fail "a -dev VERSION was not refused with a reason"
nothing_published "a -dev VERSION"
git reset -q --hard "$SHA0"; git --git-dir="$W/remote.git" update-ref refs/heads/main "$SHA0"; SHA="$SHA0"
pass "A -dev VERSION (dev's footer label) is never released: nothing published, production stays"

# production only moves forward: a branch that went elsewhere is not overwritten.
git checkout -q --orphan other; git commit -qm other --allow-empty; git push -q "$W/remote.git" HEAD:refs/heads/production; git checkout -q main
code=0
PATH="$W/stub:$PATH" GITHUB_REPOSITORY=acme/pp GITHUB_SHA="$SHA" GITHUB_RUN_ID=42 GITHUB_SERVER_URL=https://github.com \
  GH_TOKEN=dummy NEEDS="$NEEDS_OK" JOBS="$ok" MAIN="$SHA" TAG="$SHA" DRAFTS="" CREATED="$SHA" \
  bash "$ROOT/tools/release.sh" > "$W/out" 2>&1 || code=$?
[ "$code" != 0 ] || fail "production was overwritten"
[ "$(production)" != "$SHA" ] || fail "production was overwritten"
pass "production is never rewound or overwritten, only fast-forwarded"

# The workflow runs the gate after every required job, on main only, with the permissions it needs.
node -e "
  const y=require('$ROOT/tools/node_modules/js-yaml').load(require('fs').readFileSync('$ROOT/.github/workflows/verify.yml','utf8'));
  const r=y.jobs.release, others=Object.keys(y.jobs).filter(k=>k!=='release');
  const miss=others.filter(k=>!r.needs.includes(k));
  if (miss.length) throw new Error('release does not wait for: '+miss.join(', '));
  if (!/refs\/heads\/main/.test(r.if) || !/push/.test(r.if)) throw new Error('release is not limited to pushes to main: '+r.if);
  if (r.permissions.contents!=='write' || r.permissions.actions!=='read') throw new Error('permissions');
  if (r.name!=='Publish the verified release') throw new Error('name must match RELEASE_JOB in tools/release.sh');
  if (!r.steps.some(s=>/tools\/release\.sh/.test(s.run||''))) throw new Error('release.sh not run');
  const fs=require('fs');
  for (const f of fs.readdirSync('$ROOT/.github/workflows')) {
    const w=fs.readFileSync('$ROOT/.github/workflows/'+f,'utf8');
    if (f!=='verify.yml' && /release create|refs\/heads\/production/.test(w)) throw new Error(f+' publishes outside the gate');
  }
" || fail "verify.yml"
pass "verify.yml publishes only from its last job, after every other job, on pushes to main"
