#!/usr/bin/env bash
# What PipelinePass does to a project that already has things in it, end to end: the one-line install and the
# setup helper run for real in throwaway git repositories (a stand-in for gh, a local "origin"), answering the
# questions through a real terminal where a person would. Every scenario checks the files byte for byte and
# git's state (HEAD, index, status, the remote) before and after. The bar: no data lost, no commit you didn't
# approve, no file replaced without your answer.
#   1  existing Dockerfile          replaced only after you answer r; Enter, anything else or no terminal stops
#   2  existing CI workflow         kept unless you agree; your other workflows are never touched
#   3  existing Helm chart          its files are listed as conflicts before anything changes
#   4  existing .env                never changed, committed or copied into the image
#   5  uncommitted changes          stay in your working tree and out of the commit
#   6  staged files                 stay staged and out of the commit
#   7  interrupted install          says how to recover; undo or a rerun puts it right
#   8  running it twice             the second run changes nothing
#   9  undo after your edits        your edits are kept
#   10 dry run                      changes nothing in the folder, in git or in GitHub
#   11 declining                    keep, stop, no to gunicorn, no to the commit: your files stay as they were
#   12 missing permissions          stops before changing anything and says what to fix; a failed commit or
#                                   push is reported, never hidden
#   tests/file-safety.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; chmod 755 "$W"
trap 'chmod -R u+w "$W" 2>/dev/null; rm -rf "$W"' EXIT
R="$W/repo"; O="$W/origin.git"; STUB="$W/stub"; LOG="$W/gh.log"; mkdir -p "$STUB"
fail() { echo "FAIL: $*"; [ -f "$W/out.txt" ] && tail -30 "$W/out.txt"; exit 1; }
pass() { echo "PASS: $*"; }
cat > "$STUB/gh" <<EOF
#!/usr/bin/env bash
echo "gh \$*" >> "$LOG"
case "\$*" in
  "auth status") exit 0 ;;
  *nameWithOwner*) echo acme/kg-sample ;;
  *defaultBranchRef*) echo main ;;
esac
EOF
chmod +x "$STUB/gh"
mk() { node -e "const K=require('$ROOT/gen.js');process.stdout.write(K.install(K.generate($1)))"; }
mk "{ci:'github',lang:'python',app:'kg-sample',deploy:'none'}" > "$W/plain.sh"
mk "{ci:'github',lang:'python',app:'kg-sample',deploy:'helm'}" > "$W/helm.sh"
chmod 644 "$W"/*.sh

# A Python app with its own Dockerfile, requirements.txt without gunicorn, a CI workflow and a deploy workflow,
# a .env with a secret that git ignores, a .env.production that git doesn't, committed and pushed.
fresh() {
  rm -rf "$R" "$O"; git init -q --bare "$O"; mkdir -p "$R"
  cp -R "$ROOT/examples/python/." "$R/"; rm -f "$R/Dockerfile" "$R/.dockerignore"
  printf 'FROM python:3.12\nCMD ["python", "app.py"]\n' > "$R/Dockerfile"
  printf 'flask==3.1.0\n' > "$R/requirements.txt"
  mkdir -p "$R/.github/workflows"
  printf 'name: mine\non: push\njobs: {t: {runs-on: ubuntu-latest, steps: [{run: make test}]}}\n' > "$R/.github/workflows/ci.yml"
  printf 'name: deploy\non: workflow_dispatch\njobs: {d: {runs-on: ubuntu-latest, steps: [{run: make deploy}]}}\n' > "$R/.github/workflows/deploy.yml"
  printf '.env\n' > "$R/.gitignore"
  (cd "$R" && git init -q -b main && git config user.email ci@example.com && git config user.name ci \
    && git remote add origin "$O" && git add -A && git commit -qm "my app" && git push -q origin main 2>/dev/null)
  printf 'SECRET_KEY=do-not-leak\n' > "$R/.env"; printf 'DB_PASSWORD=prod-only\n' > "$R/.env.production"
}
# Everything a person could lose or be surprised by: every file (content, mode, link target), HEAD, the index,
# the working tree's status, and the remote.
snap() {
  (cd "$R" && find . -path ./.git -prune -o \( -type f -o -type l \) -print0 | sort -z | while IFS= read -r -d '' f; do
    if [ -L "$f" ]; then echo "$f -> $(readlink "$f")"; else echo "$(sha256sum < "$f" | cut -c1-16) $(stat -c %a "$f") $f"; fi
  done
  echo "HEAD $(git rev-parse HEAD)"; echo "index $(git ls-files -s | sha256sum | cut -c1-16)"
  git status --porcelain=v1 --untracked-files=all --ignored; echo "origin $(git -C "$O" rev-parse main)")
}
# The same, leaving out the backup folder: undo keeps it, so your earlier files stay at hand.
nobak() { snap | grep -v -e ' ./.pipelinepass-backup/' -e '^!! .pipelinepass-backup/'; }
same() { local now; now="$(snap)"; [ "$now" = "$1" ] || { diff <(echo "$1") <(echo "$now") | head -20; fail "$2"; }; }
# The install with no terminal (the choice from PP_EXISTING), or through a terminal answering $2.
inst() { (cd "$R" && PP_NO_RUN=1 setsid bash "$W/$1" "${@:2}" > "$W/out.txt" 2>&1); }
inst_tty() { (cd "$R" && printf '%b' "$2" | PP_NO_RUN=1 script -qec "bash $W/$1" /dev/null > "$W/out.txt" 2>&1); }
helper() { (cd "$R" && PATH="$STUB:$PATH" PP_YES=1 PP_UNDO_DIR="$(cd "$R" && ls -d "$PWD"/.pipelinepass-backup/*/ | tail -1)" bash ./pipelinepass-up.sh </dev/null > "$W/out.txt" 2>&1); }
helper_tty() { (cd "$R" && printf '%b' "$1" | PATH="$STUB:$PATH" PP_UNDO_DIR="$(cd "$R" && ls -d "$PWD"/.pipelinepass-backup/*/ | tail -1)" script -qec "bash ./pipelinepass-up.sh" /dev/null > "$W/out.txt" 2>&1); }
backup() { (cd "$R" && ls -d .pipelinepass-backup/*/ | tail -1 | sed 's#/$##'); }
committed() { (cd "$R" && git show --name-only --format= HEAD); }

# ---- 1. Existing Dockerfile: replaced only with an explicit r
fresh; B0="$(snap)"
inst plain.sh && fail "1: no terminal: exited 0"
same "$B0" "1: no terminal: something changed"
grep -q '^  ~ Dockerfile (+' "$W/out.txt" || fail "1: the Dockerfile wasn't listed"
for a in '\n' 'y\n' 'yes\n' 'S\n' 'x\n' ''; do
  inst_tty plain.sh "$a" && fail "1: answer '$a' went ahead"
  same "$B0" "1: answer '$a' changed something"
done
inst_tty plain.sh 'r\n' || fail "1: r failed"
grep -q 'FROM python:3.12-slim\|^FROM .* AS ' "$R/Dockerfile" || fail "1: r didn't replace the Dockerfile"
cmp -s "$R/$(backup)/files/Dockerfile" <(printf 'FROM python:3.12\nCMD ["python", "app.py"]\n') || fail "1: your Dockerfile isn't in the backup"
pass "1  existing Dockerfile: no terminal, Enter, y, S, anything else or end of input stop with nothing changed; only r replaces it, and yours is saved"

# ---- 2. Existing CI workflow
fresh; B0="$(snap)"
inst plain.sh && fail "2: no terminal: went ahead"; grep -q '^  ~ .github/workflows/ci.yml' "$W/out.txt" || fail "2: your ci.yml wasn't listed"
grep -q "Note: your workflow .github/workflows/deploy.yml stays as it is" "$W/out.txt" || fail "2: no note about your other workflow"
same "$B0" "2: stop changed something"
PP_EXISTING=keep inst plain.sh || fail "2: keep failed"
[ -z "$(diff <(echo "$B0" | grep -v '^!! ') <(snap | grep -v -e ' ./.pipelinepass-new/' -e '^!! '))" ] || fail "2: keep changed something of yours"
DEPLOY="$(sha256sum < "$R/.github/workflows/deploy.yml")"
PP_EXISTING=replace inst plain.sh || fail "2: replace failed"
cmp -s "$R/$(backup)/files/.github/workflows/ci.yml" <(git -C "$R" show HEAD:.github/workflows/ci.yml) || fail "2: your ci.yml isn't in the backup"
[ "$(sha256sum < "$R/.github/workflows/deploy.yml")" = "$DEPLOY" ] || fail "2: your deploy.yml changed"
grep -qx 'replaced .github/workflows/ci.yml' "$R/$(backup)/manifest" && ! grep -q deploy.yml "$R/$(backup)/manifest" || fail "2: manifest wrong"
pass "2  existing CI workflow: listed, kept on stop and keep, saved before an approved replace; your other workflows are never touched (and you're told they keep running)"

# ---- 3. Existing Helm chart
fresh
mkdir -p "$R/chart/templates" "$R/helm/legacy"
printf 'apiVersion: v2\nname: mine\nversion: 1.0.0\n' > "$R/chart/Chart.yaml"
printf 'kind: ConfigMap\n' > "$R/chart/templates/configmap.yaml"
printf 'apiVersion: v2\nname: legacy\nversion: 0.1.0\n' > "$R/helm/legacy/Chart.yaml"
(cd "$R" && git add -A && git commit -qm chart && git push -q origin main 2>/dev/null); B0="$(snap)"
# (The helper's part of this dry run stops where it needs kubectl; the file listing comes first.)
(cd "$R" && PATH="$STUB:$PATH" setsid bash "$W/helm.sh" --dry-run > "$W/out.txt" 2>&1) || true
grep -q '^  ~ chart/Chart.yaml (already here and different' "$W/out.txt" && grep -q '^  ! chart/templates/configmap.yaml (yours' "$W/out.txt" || fail "3: dry run didn't list the chart conflicts"
grep -q 'Note: your Helm chart in helm/legacy stays as it is' "$W/out.txt" || fail "3: dry run didn't mention your other chart"
same "$B0" "3: dry run changed something"
inst helm.sh && fail "3: no terminal: went ahead"
grep -q '^  ! chart/templates/configmap.yaml' "$W/out.txt" && grep -q '^  ~ chart/Chart.yaml' "$W/out.txt" || fail "3: conflicts not listed before asking"
same "$B0" "3: stop changed something"
PP_EXISTING=replace inst helm.sh || fail "3: replace failed"
[ ! -e "$R/chart/templates/configmap.yaml" ] && grep -qx 'moved chart/templates/configmap.yaml' "$R/$(backup)/manifest" || fail "3: your template wasn't moved aside"
grep -q ' 1 of yours moved to the backup' "$W/out.txt" || fail "3: summary didn't say a file was moved"
[ "$(cat "$R/helm/legacy/Chart.yaml")" = "$(printf 'apiVersion: v2\nname: legacy\nversion: 0.1.0')" ] || fail "3: your other chart changed"
(cd "$R" && bash "$(backup)/undo.sh" > "$W/out.txt" 2>&1) || fail "3: undo failed"
[ "$(nobak)" = "$B0" ] || { diff <(echo "$B0") <(nobak); fail "3: undo didn't put the chart back exactly"; }
pass "3  existing Helm chart: a differing file and a template of yours in chart/ are listed before anything changes (dry run too); replacing moves your template aside rather than deploying it with ours; your other chart is untouched; undo restores it all"

# ---- 4, 5, 6. .env, uncommitted and staged changes, through the install and the helper's commit and push
fresh
(cd "$R" && echo "# my unfinished work" >> app.py \
  && echo "requests" >> requirements.txt \
  && echo "notes" > NOTES.md \
  && echo "todo" > TODO.md && git add TODO.md \
  && echo "staged" > STAGED.md && git add STAGED.md && echo "and then more" >> STAGED.md)
HEADREQ="$(git -C "$R" show HEAD:requirements.txt)"; ENV0="$(sha256sum < "$R/.env")"; ENVP0="$(sha256sum < "$R/.env.production")"
APP0="$(sha256sum < "$R/app.py")"; STG0="$(git -C "$R" show :STAGED.md)"; OLD="$(git -C "$R" rev-parse HEAD)"
PP_EXISTING=replace inst plain.sh || fail "4-6: install failed"
helper || fail "4-6: helper failed"
grep -q '^    requirements.txt (only the gunicorn line)$' "$W/out.txt" || fail "5: the commit list didn't say only the gunicorn line"
[ "$(git -C "$R" rev-list --count "$OLD..HEAD")" = 1 ] || fail "4-6: not exactly one commit"
[ "$(git -C "$O" rev-parse main)" = "$(git -C "$R" rev-parse HEAD)" ] || fail "4-6: not pushed"
committed > "$W/committed"
for f in .env .env.production app.py NOTES.md TODO.md STAGED.md; do grep -qxF "$f" "$W/committed" && fail "4-6: committed $f"; done
grep -q '^\.pipelinepass-' "$W/committed" && fail "4-6: committed the backup folder"
[ "$(git -C "$R" show HEAD:requirements.txt)" = "$(printf '%s\n\ngunicorn' "$HEADREQ")" ] || fail "5: requirements.txt in the commit isn't HEAD plus gunicorn"
[ "$(sha256sum < "$R/.env")" = "$ENV0" ] && [ "$(sha256sum < "$R/.env.production")" = "$ENVP0" ] || fail "4: a .env file changed"
grep -qx '.env' "$R/.dockerignore" && grep -qx '.env.\*' "$R/.dockerignore" && grep -qx '!.env.example' "$R/.dockerignore" || fail "4: .dockerignore doesn't keep every .env file out of the image"
pass "4  existing .env: .env and .env.production unchanged, not committed, not pushed, and kept out of the image by .dockerignore"
[ "$(sha256sum < "$R/app.py")" = "$APP0" ] && [ -f "$R/NOTES.md" ] || fail "5: uncommitted work changed"
grep -qx requests "$R/requirements.txt" && grep -qx gunicorn "$R/requirements.txt" || fail "5: requirements.txt in your folder lost a line"
(cd "$R" && git status --porcelain) > "$W/st"
grep -qx ' M app.py' "$W/st" && grep -qx ' M requirements.txt' "$W/st" && grep -qx '?? NOTES.md' "$W/st" || { cat "$W/st"; fail "5: your uncommitted changes don't show as uncommitted any more"; }
[ "$(git -C "$R" diff -- requirements.txt | grep '^[-+][^-+]')" = '+requests' ] || fail "5: requirements.txt's uncommitted change isn't exactly yours"
pass "5  uncommitted changes: app.py, NOTES.md and your new line in requirements.txt stay uncommitted; only the gunicorn line was committed"
grep -qx 'A  TODO.md' "$W/st" && grep -qx 'AM STAGED.md' "$W/st" || { cat "$W/st"; fail "6: staged files aren't staged as before"; }
[ "$(git -C "$R" show :STAGED.md)" = "$STG0" ] || fail "6: the staged version of STAGED.md changed"
[ -z "$(git -C "$R" diff --cached --name-only -- .github Dockerfile .dockerignore PREFLIGHT.md requirements.txt)" ] || fail "6: PipelinePass's files left staged"
pass "6  staged files: TODO.md and STAGED.md stay staged exactly as they were (STAGED.md keeps its unstaged edit too), and aren't in the commit"

# A repository with no commits yet: only PipelinePass's files go in the first commit, and it says so.
rm -rf "$W/new" "$W/new.git"; git init -q --bare "$W/new.git"; mkdir -p "$W/new"
(cd "$W/new" && printf 'flask==3.1.0\n' > requirements.txt && cp "$ROOT/examples/python/app.py" . && echo wip > NOTES.md \
  && git init -q -b main && git config user.email ci@example.com && git config user.name ci && git remote add origin "$W/new.git" && git add NOTES.md \
  && PP_EXISTING=replace PP_NO_RUN=1 setsid bash "$W/plain.sh" > "$W/out.txt" 2>&1 \
  && PATH="$STUB:$PATH" PP_YES=1 bash ./pipelinepass-up.sh </dev/null > "$W/out.txt" 2>&1) || fail "6: a repository with no commits: the helper failed"
grep -q "This repository has no commits yet" "$W/out.txt" || fail "6: no warning that the app itself isn't committed"
[ "$(git -C "$W/new" show --name-only --format= HEAD | sort | tr '\n' ' ')" = ".dockerignore .env.example .github/workflows/ci.yml Dockerfile PREFLIGHT.md docker-compose.yml pipelinepass-up.sh requirements.txt " ] || fail "6: a repository with no commits: the first commit holds something else"
[ "$(git -C "$W/new" status --porcelain | tr '\n' ' ')" = "A  NOTES.md ?? app.py " ] || fail "6: a repository with no commits: your staged and untracked files changed"
pass "6b a repository with no commits yet: the first commit holds only PipelinePass's files and requirements.txt (listed first), NOTES.md stays staged, and it warns that your app isn't committed"

# Dependency files git doesn't have yet. Yours (one this run didn't create) only go in the commit if you say so;
# one git ignores is reported, since CI can't build without it; one the helper just created is its own to commit.
depr() {  # a committed app whose dependency file isn't in git: $1 = python|node, $2 = untracked|ignored|none
  rm -rf "$W/dep" "$W/dep.git"; git init -q --bare "$W/dep.git"; mkdir -p "$W/dep"; cp -R "$ROOT/examples/$1/." "$W/dep/"
  rm -f "$W/dep/Dockerfile" "$W/dep/.dockerignore"
  [ "$1" = python ] && printf 'flask==3.1.0\ngunicorn\n' > "$W/dep/requirements.txt"
  local f; f="$([ "$1" = python ] && echo requirements.txt || echo package-lock.json)"
  (cd "$W/dep" && git init -q -b main && git config user.email ci@example.com && git config user.name ci && git remote add origin "$W/dep.git" \
    && { [ "$2" = ignored ] && echo "$f" > .gitignore || true; } && { [ "$2" = none ] && rm -f "$f" || true; } \
    && git add -A && git rm -q --cached --ignore-unmatch -- "$f" && git commit -qm app && git push -q origin main 2>/dev/null)
  mk "{ci:'github',lang:'$1',app:'kg-sample',deploy:'none'}" > "$W/dep.sh"
  (cd "$W/dep" && PP_EXISTING=replace PP_NO_RUN=1 setsid bash "$W/dep.sh" > "$W/out.txt" 2>&1) || fail "dependency files: install failed"
}
dephelper() { (cd "$W/dep" && printf '%b' "$1" | PATH="$STUB:$PATH" script -qec "bash ./pipelinepass-up.sh" /dev/null > "$W/out.txt" 2>&1); }
depcommit() { git -C "$W/dep" show --name-only --format= HEAD; }

depr python untracked; R0="$(sha256sum < "$W/dep/requirements.txt")"
dephelper 'n\ny\n' || fail "6c: helper failed"
grep -q "Your requirements.txt isn't in git yet, and CI needs it to build. Include it, as it is, in this commit?" "$W/out.txt" || fail "6c: didn't ask about your untracked requirements.txt"
depcommit | grep -qx requirements.txt && fail "6c: committed requirements.txt after you said no"
grep -q 'Commit requirements.txt yourself (git add requirements.txt): CI can.t build without it.' "$W/out.txt" || fail "6c: no to-do after you said no"
[ "$(sha256sum < "$W/dep/requirements.txt")" = "$R0" ] && [ "$(git -C "$W/dep" status --porcelain -- requirements.txt)" = '?? requirements.txt' ] || fail "6c: requirements.txt changed or isn't untracked any more"
depr python untracked; dephelper 'y\ny\n' || fail "6c: helper failed (yes)"
depcommit | grep -qx requirements.txt && [ "$(git -C "$W/dep" show HEAD:requirements.txt | sha256sum)" = "$R0" ] || fail "6c: saying yes didn't commit requirements.txt as it is"
grep -q '^    requirements.txt (yours, as it is: you agreed to include it)' "$W/out.txt" || fail "6c: the commit list doesn't say requirements.txt is yours"
pass "6c your untracked requirements.txt: asked first; no keeps it out of the commit, untracked and unchanged, with a to-do; yes commits it as it is"

depr node untracked; L0="$(sha256sum < "$W/dep/package-lock.json")"
dephelper 'n\ny\n' || fail "6d: helper failed"
grep -q "Your package-lock.json isn't in git yet" "$W/out.txt" || fail "6d: didn't ask about your untracked package-lock.json"
depcommit | grep -qx package-lock.json && fail "6d: committed your package-lock.json after you said no"
[ "$(sha256sum < "$W/dep/package-lock.json")" = "$L0" ] && [ "$(git -C "$W/dep" status --porcelain -- package-lock.json)" = '?? package-lock.json' ] || fail "6d: package-lock.json changed or isn't untracked any more"
pass "6d your untracked package-lock.json: asked first; no keeps it out of the commit, untracked and unchanged"

depr python ignored; dephelper 'y\n' || fail "6e: helper failed"
grep -q 'requirements.txt is ignored by git (see .gitignore), so CI won.t have it and the build fails' "$W/out.txt" || fail "6e: an ignored requirements.txt wasn't reported"
depcommit | grep -qx requirements.txt && fail "6e: committed an ignored requirements.txt"
[ "$(cat "$W/dep/.gitignore")" = requirements.txt ] || fail "6e: .gitignore changed"
pass "6e an ignored requirements.txt: reported as a to-do, not committed, .gitignore untouched"

if command -v npm >/dev/null; then
  depr node none; dephelper 'y\n' || fail "6f: helper failed"
  grep -q "isn't in git yet" "$W/out.txt" && fail "6f: asked about the package-lock.json it created itself"
  depcommit | grep -qx package-lock.json || fail "6f: the package-lock.json it created isn't in the commit"
  pass "6f a package-lock.json the helper creates is its own: committed without asking, and listed"
fi

# 6g: npm can't create the lockfile (a peer dependency conflict): stop and say which packages disagree, never force it
mkdir -p "$W/npmstub"; cat > "$W/npmstub/npm" <<'EOF2'
#!/usr/bin/env bash
echo "npm $*" >> "$W_NPMLOG"
case "$*" in *legacy-peer-deps*|*--force*) exit 0 ;; esac
cat >&2 <<'E'
npm error code ERESOLVE
npm error ERESOLVE unable to resolve dependency tree
npm error
npm error While resolving: cats-app@1.0.0
npm error Found: typescript@5.9.3
npm error node_modules/typescript
npm error   dev typescript@"5.9.3" from the root project
npm error
npm error Could not resolve dependency:
npm error peer typescript@">=6.0.0" from @nestjs/schematics@11.1.0
npm error node_modules/@nestjs/schematics
npm error   dev @nestjs/schematics@"^11.1.0" from the root project
npm error
npm error Fix the upstream dependency conflict, or retry
npm error this command with --force or --legacy-peer-deps
E
exit 1
EOF2
chmod +x "$W/npmstub/npm"
depr node none; export W_NPMLOG="$W/npm.log"; : > "$W_NPMLOG"; H0="$(git -C "$W/dep" rev-parse HEAD)"
(cd "$W/dep" && printf 'y\n' | PATH="$W/npmstub:$STUB:$PATH" script -qec "bash ./pipelinepass-up.sh" /dev/null > "$W/out.txt" 2>&1) && fail "6g: helper went on after npm failed"
grep -q "npm couldn't create package-lock.json: some of your dependencies ask for versions of the same package" "$W/out.txt" || fail "6g: no explanation of the conflict"
grep -q 'Found: typescript@5.9.3' "$W/out.txt" && grep -q 'peer typescript@">=6.0.0" from @nestjs/schematics@11.1.0' "$W/out.txt" || fail "6g: the packages that disagree aren't named"
grep -q "doesn't use --legacy-peer-deps or --force" "$W/out.txt" || fail "6g: doesn't say it won't force the install"
grep -qE 'legacy-peer-deps|--force' "$W_NPMLOG" && fail "6g: npm was run with --legacy-peer-deps or --force"
[ ! -e "$W/dep/package-lock.json" ] && [ "$(git -C "$W/dep" rev-parse HEAD)" = "$H0" ] || fail "6g: a lockfile or a commit was made"
pass "6g npm can't create package-lock.json (peer conflict): stops, names the packages that disagree, never forces it, commits nothing"

# 6h: a Python project with only pyproject.toml: the helper goes on, never edits pyproject.toml, commits nothing of
# yours, and a Poetry 1 pyproject.toml (no [project] table) stops with the export command
depr python untracked; rm -f "$W/dep/requirements.txt"
printf '[project]\nname = "kg-sample"\nversion = "1.0.0"\ndependencies = ["flask"]\n' > "$W/dep/pyproject.toml"; : > "$W/dep/uv.lock"
(cd "$W/dep" && git add pyproject.toml uv.lock && git commit -qm pyproject && git push -q origin main 2>/dev/null); P0="$(sha256sum < "$W/dep/pyproject.toml")"
dephelper 'y\n' || fail "6h: helper failed on a pyproject.toml project"
grep -q 'pyproject.toml is there: the build installs the dependencies its \[project\] table lists' "$W/out.txt" || fail "6h: didn't say it installs from pyproject.toml"
grep -q 'The image adds gunicorn when it builds' "$W/out.txt" || fail "6h: didn't say the image adds gunicorn"
grep -q "Your lockfile isn't used" "$W/out.txt" || fail "6h: didn't say uv.lock isn't used"
[ "$(sha256sum < "$W/dep/pyproject.toml")" = "$P0" ] && [ ! -e "$W/dep/requirements.txt" ] || fail "6h: pyproject.toml changed or a requirements.txt appeared"
depcommit | grep -qxE 'pyproject.toml|uv.lock|requirements.txt' && fail "6h: committed a file of yours"
depcommit | grep -qx Dockerfile || fail "6h: PipelinePass's files weren't committed"
depr python untracked; rm -f "$W/dep/requirements.txt"; printf '[tool.poetry]\nname = "kg"\n' > "$W/dep/pyproject.toml"
dephelper 'y\n' && fail "6h: went on with a Poetry 1 pyproject.toml"
grep -q 'pyproject.toml has no \[project\] table' "$W/out.txt" && grep -q 'poetry export -f requirements.txt' "$W/out.txt" || fail "6h: Poetry 1 stop doesn't say how to export"
pass "6h pyproject.toml only: the helper goes on without editing it (gunicorn comes from the image, a lockfile it won't use is named); Poetry 1 stops with the export command"

# ---- 8. Running it twice
B1="$(snap)"; N="$(ls "$R/.pipelinepass-backup" | wc -l)"
inst plain.sh || fail "8: second install failed"
grep -q 'files are already here and up to date. Nothing was changed.' "$W/out.txt" || fail "8: second install didn't say nothing changed"
helper || fail "8: second helper failed"
grep -q 'Files are already committed' "$W/out.txt" || fail "8: second helper didn't see the commit"
same "$B1" "8: running both again changed something"
[ "$(ls "$R/.pipelinepass-backup" | wc -l)" = "$N" ] && [ "$(grep -cx gunicorn "$R/requirements.txt")" = 1 ] || fail "8: a second backup or a second gunicorn line"
pass "8  running it twice: the second install and helper change nothing (no new commit, backup or gunicorn line)"

# ---- 9. Undo after your own edits
echo "# tuned by me" >> "$R/Dockerfile"; echo "flask-cors" >> "$R/requirements.txt"; echo "my notes" >> "$R/PREFLIGHT.md"
DF="$(cat "$R/Dockerfile")"; RQ="$(cat "$R/requirements.txt")"; PF="$(cat "$R/PREFLIGHT.md")"; BK="$(backup)"
(cd "$R" && bash "$BK/undo.sh" > "$W/out.txt" 2>&1) || fail "9: undo failed"
for f in Dockerfile requirements.txt PREFLIGHT.md; do grep -qx "  kept $f: it changed after PipelinePass wrote it" "$W/out.txt" || fail "9: $f not reported as kept"; done
[ "$(cat "$R/Dockerfile")" = "$DF" ] && [ "$(cat "$R/requirements.txt")" = "$RQ" ] && [ "$(cat "$R/PREFLIGHT.md")" = "$PF" ] || fail "9: an edit of yours was lost"
cmp -s "$R/$BK/files/Dockerfile" <(printf 'FROM python:3.12\nCMD ["python", "app.py"]\n') || fail "9: your original Dockerfile is gone from the backup"
[ ! -e "$R/docker-compose.yml" ] && [ ! -e "$R/.env.example" ] || fail "9: files you didn't touch weren't undone"
[ "$(sha256sum < "$R/.env")" = "$ENV0" ] && [ "$(sha256sum < "$R/app.py")" = "$APP0" ] || fail "9: undo touched files that aren't PipelinePass's"
pass "9  undo after your edits: your edited Dockerfile, requirements.txt and PREFLIGHT.md are kept and listed, the originals stay in the backup, the rest is undone"

# ---- 7. Interrupted install: a write fails part way (disk full), or the process is killed outright
fresh; B0="$(snap)"
mkdir -p "$W/bin"; cat > "$W/bin/cp" <<EOF
#!/usr/bin/env bash
# The install's own write of docker-compose.yml fails (or, with KILL set, the install is killed at that moment).
if [ "\${*: -1}" = docker-compose.yml ]; then [ -n "\${KILL:-}" ] && kill -KILL "\$PPID"; echo "cp: No space left on device" >&2; exit 1; fi
exec /bin/cp "\$@"
EOF
chmod +x "$W/bin/cp"
(cd "$R" && PATH="$W/bin:$PATH" PP_EXISTING=replace PP_NO_RUN=1 setsid bash "$W/plain.sh" > "$W/out.txt" 2>&1) && fail "7: a failed write exited 0"
grep -q "PipelinePass stopped before it finished writing files. Run the same command again to finish, or put everything back with: bash .pipelinepass-backup/.*/undo.sh" "$W/out.txt" || fail "7: no recovery instructions"
BK="$(backup)"; [ -f "$R/$BK/undo.sh" ] && [ -f "$R/$BK/incomplete" ] || fail "7: no undo.sh, or not marked incomplete"
(cd "$R" && bash "$BK/undo.sh" > "$W/out.txt" 2>&1) || fail "7: undo after the failed write failed"
grep -q kept "$W/out.txt" && fail "7: undo kept something after the failed write"
[ "$(nobak)" = "$B0" ] || { diff <(echo "$B0") <(nobak); fail "7: undo after the failed write didn't restore everything"; }
pass "7a interrupted install (a write fails): it says how to recover, and undo restores everything exactly"
fresh; B0="$(snap)"
(cd "$R" && KILL=1 PATH="$W/bin:$PATH" PP_EXISTING=replace PP_NO_RUN=1 setsid bash "$W/plain.sh" > "$W/out.txt" 2>&1) && fail "7: killed install exited 0"
PP_EXISTING=replace inst plain.sh || fail "7: rerun after the kill failed"
grep -q "Note: an earlier PipelinePass install was interrupted. This run finishes it" "$W/out.txt" || fail "7: rerun didn't mention the interrupted install"
grep -q "The interrupted install's backup stays in" "$W/out.txt" || fail "7: rerun didn't say where the first backup is"
for f in .github/workflows/ci.yml Dockerfile .dockerignore docker-compose.yml .env.example PREFLIGHT.md pipelinepass-up.sh; do [ -s "$R/$f" ] || fail "7: rerun didn't finish $f"; done
ls "$R"/.pipelinepass-backup/*/incomplete >/dev/null 2>&1 && fail "7: still marked incomplete after the rerun"
for b in $(cd "$R" && ls -d .pipelinepass-backup/*/ | sort -r); do (cd "$R" && bash "$b/undo.sh" > "$W/out.txt" 2>&1) || fail "7: undo $b failed"; done
[ "$(nobak)" = "$B0" ] || { diff <(echo "$B0") <(nobak); fail "7: undoing both runs didn't restore everything"; }
pass "7b interrupted install (killed outright): the next run says so and finishes the job; undoing both runs restores everything exactly"

# ---- 10. Dry run: nothing in the folder, git or GitHub
fresh; (cd "$R" && echo "wip" >> app.py && echo staged > S.md && git add S.md); B0="$(snap)"; : > "$LOG"
(cd "$R" && PATH="$STUB:$PATH" setsid bash "$W/plain.sh" --dry-run > "$W/out.txt" 2>&1) || fail "10: dry run failed"
grep -q 'Dry run: the lines with · are what it would do. Nothing was changed.' "$W/out.txt" || fail "10: the helper's dry run didn't run"
same "$B0" "10: the dry run changed something"
[ -n "$(grep -vE '^gh (auth status|repo view|api [^-]*$|api .* --jq|secret list|variable list|variable get)' "$LOG" || true)" ] && { cat "$LOG"; fail "10: the dry run made a call that changes something"; }
pass "10 dry run: files, HEAD, index, status and the remote are identical afterwards, and nothing that changes GitHub was called"

# ---- 11. Declining
fresh; B0="$(snap)"
inst_tty plain.sh 'k\n' || fail "11: keep failed"
[ -z "$(diff <(echo "$B0" | grep -v '^!! ') <(snap | grep -v -e ' ./.pipelinepass-new/' -e '^!! '))" ] || fail "11: keep changed something of yours"
inst_tty plain.sh 's\n' && fail "11: stop exited 0"
rm -rf "$R/.pipelinepass-new"; same "$B0" "11: stop changed something"
inst_tty plain.sh 'r\n' || fail "11: replace failed"; B1="$(snap)"
helper_tty 'n\nn\n' || fail "11: helper failed"
grep -q 'Add gunicorn to requirements.txt: the container starts your app with it.' "$W/out.txt" || fail "11: declining gunicorn wasn't left as a to-do"
grep -q "Commit the files and push to main when you're ready." "$W/out.txt" || fail "11: declining the commit wasn't left as a to-do"
same "$B1" "11: declining gunicorn and the commit changed something"
pass "11 declining: keep and stop leave your files alone; saying no to gunicorn and to the commit changes nothing and leaves both as to-dos"

# ---- 12. Missing permissions
# A folder you can't write to: as a normal user (CI), or as nobody when this runs as root.
as_user() { if [ "$(id -u)" != 0 ]; then "$@"; elif command -v setpriv >/dev/null; then setpriv --reuid=65534 --regid=65534 --clear-groups "$@"; else return 99; fi; }
fresh; chmod -R a+rX "$R"; chmod a-w "$R/.github/workflows"; [ "$(id -u)" = 0 ] && chmod a+w "$R" "$R"/*; B0="$(snap)"
s=0; (cd "$R" && PP_EXISTING=replace PP_NO_RUN=1 as_user bash "$W/plain.sh" > "$W/out.txt" 2>&1) || s=$?
if [ "$s" = 99 ]; then echo "SKIP: 12a needs a non-root user (setpriv isn't installed)"
else
  [ "$s" = 1 ] || fail "12: read-only folder: exit $s"
  grep -q "PipelinePass can't write to: .github/workflows (permission denied)." "$W/out.txt" && grep -q 'chmod u+w .github/workflows' "$W/out.txt" && grep -q 'Nothing was changed.' "$W/out.txt" || fail "12: read-only folder: unclear message"
  chmod u+w "$R/.github/workflows"; same "$B0" "12: read-only folder: something changed"
  pass "12a missing permissions (a folder it can't write to): stops before changing anything, names the folder and the fix"
fi
chmod -R u+w "$R"; fresh
(cd "$R" && echo gunicorn >> requirements.txt && echo x > E.md && git add E.md requirements.txt && git commit -qm "earlier, not pushed")
PP_EXISTING=replace inst plain.sh || fail "12: install failed"
printf '#!/bin/sh\necho "pre-commit: lint failed" >&2\nexit 1\n' > "$R/.git/hooks/pre-commit"; chmod +x "$R/.git/hooks/pre-commit"
B1="$(snap)"; helper || fail "12: helper failed"
grep -q "The commit didn't go through (see above), so nothing was committed or pushed." "$W/out.txt" || fail "12: a rejected commit wasn't reported"
grep -q "All set" "$W/out.txt" && fail "12: said All set after a rejected commit"
same "$B1" "12: a rejected commit changed something (or pushed the earlier commit)"
pass "12b a commit your hook rejects: reported, nothing committed or pushed (not even earlier unpushed commits), nothing staged changed"
rm -f "$R/.git/hooks/pre-commit"; git -C "$R" remote set-url origin "$W/no-access.git"
helper || fail "12: helper failed"
grep -q "The push failed (see above), so no pipeline ran. Your commit is safe locally: once you can push to origin, run git push -u origin main" "$W/out.txt" || fail "12: a failed push wasn't reported"
grep -q "All set" "$W/out.txt" && fail "12: said All set after a failed push"
grep -qx E.md < <(committed) && fail "12: committed something else"
[ "$(git -C "$R" log -1 --format=%s)" = "Add PipelinePass pipeline" ] || fail "12: no local commit"
pass "12c a push without access: reported with the command to push later; the commit stays local and holds only PipelinePass's files"
