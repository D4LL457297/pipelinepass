#!/usr/bin/env bash
# What the one-line install and the setup helper do to files already in your project, for real, in a throwaway
# git repository (no terminal, so the choice comes from PP_EXISTING; a stand-in gh, a local "origin"):
#   stop (default): nothing changes. keep: PipelinePass's files go to .pipelinepass-new/ only.
#   replace: yours are saved, a symlink is replaced rather than written through, and undo.sh puts everything
#   back, including the helper's own edits, while leaving alone a file you changed afterwards.
#   The helper's commit holds only PipelinePass's files; your other staged work stays staged, and it warns
#   before pushing earlier unpushed commits.
#   tests/existing-files.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
STUB="$W/stub"; mkdir -p "$STUB"
fail() { echo "FAIL: $*"; [ -f "$W/out.txt" ] && tail -30 "$W/out.txt"; exit 1; }
pass() { echo "PASS: $*"; }
cat > "$STUB/gh" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  "auth status") exit 0 ;;
  *nameWithOwner*) echo acme/kg-sample ;;
  *defaultBranchRef*) echo main ;;
esac
EOF
chmod +x "$STUB/gh"

# A Python project with a Dockerfile and requirements.txt of its own, and a docker-compose.yml that is a
# symlink to a file outside the project.
fresh() {
  rm -rf "$W/repo" "$W/origin.git" "$W/outside.yml"
  git init -q --bare "$W/origin.git"
  mkdir -p "$W/repo"; cp -R "$ROOT/examples/python/." "$W/repo/"; rm -f "$W/repo/Dockerfile" "$W/repo/.dockerignore"
  printf 'FROM python:3.12\nCMD ["python", "app.py"]\n' > "$W/repo/Dockerfile"
  grep -vi '^gunicorn' "$ROOT/examples/python/requirements.txt" > "$W/repo/requirements.txt" || true  # the helper adds it
  printf 'services: {}\n' > "$W/outside.yml"; ln -s "$W/outside.yml" "$W/repo/docker-compose.yml"
  (cd "$W/repo" && git init -q -b main && git config user.email ci@example.com && git config user.name ci \
    && git remote add origin "$W/origin.git" && git add -A && git commit -qm "my app" && git push -q origin main)
}
snap() { (cd "$W/repo" && find . -path ./.git -prune -o \( -type f -o -type l \) -print0 | sort -z | xargs -0 -I{} sh -c 'if [ -L "{}" ]; then echo "{} -> $(readlink "{}")"; else sha256sum "{}"; fi'); }
node -e "const K=require('$ROOT/gen.js');process.stdout.write(K.install(K.generate({ci:'github',lang:'python',app:'kg-sample',deploy:'none'})))" > "$W/install.sh"
inst() { (cd "$W/repo" && PP_NO_RUN=1 setsid bash < "$W/install.sh" > "$W/out.txt" 2>&1); }

# ---- stop (no terminal, no choice): nothing changes
fresh; BEFORE="$(snap)"
PP_EXISTING='' inst && fail "stop: exited 0"
[ "$(snap)" = "$BEFORE" ] || fail "stop: the folder changed"
grep -q '^  ~ Dockerfile (+' "$W/out.txt" && grep -q '^  ~ docker-compose.yml (' "$W/out.txt" || fail "stop: the differing files weren't listed"
pass "stop: lists the files that differ, changes nothing"

# ---- keep: only .pipelinepass-new/ appears
PP_EXISTING=keep inst || fail "keep: failed"
[ "$(snap | grep -v '^[0-9a-f]*  ./.pipelinepass-new/')" = "$BEFORE" ] || fail "keep: changed something outside .pipelinepass-new/"
[ -f "$W/repo/.pipelinepass-new/.github/workflows/ci.yml" ] && [ "$(cat "$W/repo/.pipelinepass-new/.gitignore")" = '*' ] || fail "keep: .pipelinepass-new/ incomplete or not ignored"
[ -z "$(cd "$W/repo" && git status --porcelain)" ] || fail "keep: git sees new files"
pass "keep: PipelinePass's files only in .pipelinepass-new/ (ignored by git), yours untouched"

# ---- replace, then the helper, then undo
fresh; BEFORE="$(snap)"
PP_EXISTING=replace inst || fail "replace: failed"
B="$(cd "$W/repo" && echo .pipelinepass-backup/*/)"; B="${B%/}"
grep -q '^PipelinePass: [0-9]* files added, 2 replaced, 0 already up to date.$' "$W/out.txt" || fail "replace: summary wrong"
grep -qF "To undo these file changes: bash $B/undo.sh" "$W/out.txt" || fail "replace: undo command not shown"
if [ -L "$W/repo/docker-compose.yml" ] || ! grep -q 'services:' "$W/repo/docker-compose.yml"; then fail "replace: docker-compose.yml not replaced"; fi
[ "$(cat "$W/outside.yml")" = 'services: {}' ] || fail "replace: wrote through the symlink to a file outside the project"
[ "$(cd "$W/repo" && git status --porcelain --ignored -- .pipelinepass-backup)" = '!! .pipelinepass-backup/' ] || fail "replace: git doesn't ignore the backup folder"
pass "replace: yours saved, a symlink replaced (not written through), backup ignored by git"

# The helper adds gunicorn to requirements.txt, then commits. Set up: an unrelated staged change and an
# earlier commit that isn't pushed yet.
(cd "$W/repo" && echo "notes" > NOTES.md && git add NOTES.md && git commit -qm "unpushed work" \
  && echo "todo" > TODO.md && git add TODO.md)
(cd "$W/repo" && PATH="$STUB:$PATH" PP_YES=1 PP_UNDO_DIR="$W/repo/$B" bash ./pipelinepass-up.sh </dev/null > "$W/out.txt" 2>&1) || fail "helper failed"
grep -q '^gunicorn$' "$W/repo/requirements.txt" || fail "helper: gunicorn not added"
grep -q "main has 1 earlier commit(s) that aren't on origin yet: pushing sends them too" "$W/out.txt" || fail "helper: no warning about the earlier unpushed commit"
grep -q "Your other changes, staged or not, stay as they are and won.t be part of this commit" "$W/out.txt" || fail "helper: didn't say other staged changes stay out"
(cd "$W/repo" && git show --name-only --format= HEAD) > "$W/committed"
grep -qx TODO.md "$W/committed" && fail "helper: committed your unrelated staged file"
grep -qx .github/workflows/ci.yml "$W/committed" && grep -qx requirements.txt "$W/committed" || fail "helper: PipelinePass files or requirements.txt not committed"
grep -q '^\.pipelinepass-backup' "$W/committed" && fail "helper: committed the backup folder"
[ "$(cd "$W/repo" && git diff --cached --name-only)" = TODO.md ] || fail "helper: your staged TODO.md isn't staged any more"
[ "$(git -C "$W/origin.git" rev-parse main)" = "$(cd "$W/repo" && git rev-parse HEAD)" ] || fail "helper: not pushed"
pass "helper: commits only PipelinePass's files, leaves your staged work staged, warns about earlier unpushed commits"

# You edit PREFLIGHT.md afterwards; undo must keep that edit.
echo "my notes" >> "$W/repo/PREFLIGHT.md"
(cd "$W/repo" && bash "$B/undo.sh" --dry-run > "$W/out.txt" 2>&1) || fail "undo --dry-run failed"
grep -q '^  would ' "$W/out.txt" && grep -q 'Dry run: nothing was changed.' "$W/out.txt" || fail "undo --dry-run output"
[ -f "$W/repo/.github/workflows/ci.yml" ] || fail "undo --dry-run changed something"
(cd "$W/repo" && bash "$B/undo.sh" > "$W/out.txt" 2>&1) || fail "undo failed"
grep -q '^  kept PREFLIGHT.md: it changed after PipelinePass wrote it$' "$W/out.txt" || fail "undo: your edited PREFLIGHT.md wasn't kept"
grep -q 'my notes' "$W/repo/PREFLIGHT.md" || fail "undo: your edit to PREFLIGHT.md was lost"
AFTER="$(snap | grep -v -e ' ./PREFLIGHT.md$' -e '\./\.pipelinepass-backup/' -e ' ./NOTES.md$' -e ' ./TODO.md$')"
[ "$AFTER" = "$BEFORE" ] || { diff <(echo "$BEFORE") <(echo "$AFTER"); fail "undo: files not back as they were"; }
[ "$(readlink "$W/repo/docker-compose.yml")" = "$W/outside.yml" ] || fail "undo: the symlink wasn't restored"
[ ! -d "$W/repo/.github" ] || fail "undo: left the empty .github folder"
grep -q 'gunicorn' "$W/repo/requirements.txt" && fail "undo: the helper's change to requirements.txt wasn't undone"
pass "undo: puts back your Dockerfile, symlink and requirements.txt, removes what was added, keeps a file you edited"
