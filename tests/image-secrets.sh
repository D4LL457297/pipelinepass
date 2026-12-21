#!/usr/bin/env bash
# No environment file, and no secret in one, reaches a Docker image built from PipelinePass's files. A release
# requirement: verify.yml runs this on every push, and nothing is published unless it passes.
#   1. The .dockerignore in every generated stack (the page's ZIP and the one-line install write the same files)
#      excludes .env, .env.* and the same files in any folder, and keeps .env.example (a template, no values).
#   2. The one-line install keeps your own .dockerignore: it only adds the missing rules after your lines, asks
#      first like for any other file, and undo puts yours back. If you keep yours or stop, it warns and prints
#      the lines to add.
#   3. With Docker: for each language it plants dummy credentials in .env, .env.production, .env.local,
#      .env.development and in nested folders, builds the real image from the generated Dockerfile, and searches
#      every layer, the image config and history for them. A second build copies the whole build context into an
#      image, so nothing excluded is sent to any build stage either. A control build with the old .dockerignore
#      (only .env) must find .env.production's secret, so the search itself is proven to work.
#   tests/image-secrets.sh            (SKIP_DOCKER=1 runs parts 1 and 2 only)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
fail() { echo "FAIL: $*"; [ -f "$W/out.txt" ] && tail -30 "$W/out.txt"; exit 1; }
pass() { echo "PASS: $*"; }
RULES='.env
.env.*
**/.env
**/.env.*
!.env.example
!**/.env.example'

# ---- 1. Every generated stack
node -e "
const K = require('$ROOT/gen.js'); const want = process.argv[1].split('\n'); let n = 0;
for (const c of K.combos()) {
  const d = K.generate(c).files['.dockerignore'].trim().split('\n'); n++;
  if (d.slice(-want.length).join('\n') !== want.join('\n')) { console.error('missing or out of order in', JSON.stringify(c), d); process.exit(1); }
}
console.log(n);" "$RULES" > "$W/n" || fail "a generated .dockerignore lacks the environment rules"
pass "all $(cat "$W/n") generated stacks exclude .env, .env.*, nested env files and keep .env.example (ZIP and install)"

# ---- 2. The one-line install and your own .dockerignore
node -e "const K=require('$ROOT/gen.js');process.stdout.write(K.install(K.generate({ci:'github',lang:'python',app:'kg-sample',deploy:'cloudrun'})))" > "$W/install.sh"
fresh() {
  rm -rf "$W/repo"; mkdir -p "$W/repo"; cp -R "$ROOT/examples/python/." "$W/repo/"; rm -f "$W/repo/Dockerfile"
  printf '%s' "$1" > "$W/repo/.dockerignore"
  (cd "$W/repo" && git init -q -b main && git config user.email ci@example.com && git config user.name ci && git add -A && git commit -qm app)
}
inst() { (cd "$W/repo" && PP_NO_RUN=1 PP_EXISTING="$1" setsid bash -s -- ${2:-} < "$W/install.sh" > "$W/out.txt" 2>&1); }
MINE=$'node_modules\n# my own rule\nsecret-notes.txt'   # no newline at the end, on purpose

fresh "$MINE"; inst '' --dry-run || true   # the helper's own dry run stops at gh, after the file list
grep -q '~ .dockerignore (.*only adds rules that keep .env files out of the image, nothing of yours is removed' "$W/out.txt" || fail "dry run doesn't say what changes in .dockerignore"
[ "$(cat "$W/repo/.dockerignore")" = "$MINE" ] || fail "dry run changed .dockerignore"
pass "dry run: says it only adds rules to your .dockerignore, changes nothing"

for a in '' keep; do
  fresh "$MINE"; inst "$a" || true
  [ "$(cat "$W/repo/.dockerignore")" = "$MINE" ] || fail "${a:-stop}: your .dockerignore changed"
  grep -q 'Warning: your .dockerignore still lets environment files such as .env.production into your Docker image' "$W/out.txt" \
    && grep -qxF '    .env.*' "$W/out.txt" && grep -qxF '    **/.env.*' "$W/out.txt" || fail "${a:-stop}: no warning with the lines to add"
done
pass "stop and keep: your .dockerignore is untouched, and it warns with the exact lines to add"

fresh "$MINE"; inst replace || fail "replace failed"
got="$(cat "$W/repo/.dockerignore")"
[ "${got:0:${#MINE}}" = "$MINE" ] || fail "replace: your lines aren't kept as they were, first"
[ "$(tail -n 6 "$W/repo/.dockerignore")" = "$RULES" ] || fail "replace: the environment rules aren't at the end"
grep -qxF '# Added by PipelinePass: keep environment files (and the secrets in them) out of the image' "$W/repo/.dockerignore" || fail "replace: no comment on the added lines"
B="$(cd "$W/repo" && echo .pipelinepass-backup/*/)"
[ "$(cat "$W/repo/$B/files/.dockerignore")" = "$MINE" ] || fail "replace: your .dockerignore isn't in the backup"
(cd "$W/repo" && bash "${B}undo.sh" >/dev/null) || fail "undo failed"
[ "$(cat "$W/repo/.dockerignore")" = "$MINE" ] || fail "undo: your .dockerignore isn't back"
pass "replace: your lines kept first and unchanged, the rules added after them; undo puts yours back"

fresh "$MINE"$'\n'"$RULES"$'\n'; inst '' || fail "already protected: stopped"
grep -q '~ .dockerignore' "$W/out.txt" && fail "already protected: asked about .dockerignore"
grep -q 'Warning: your .dockerignore' "$W/out.txt" && fail "already protected: warned"
pass "a .dockerignore that already has the rules is left as it is, with no question and no warning"

[ -n "${SKIP_DOCKER:-}" ] && { echo "Skipped the Docker builds (SKIP_DOCKER)"; exit 0; }

# ---- 3. Real images, dummy credentials
# Every layer of the image, its config and history, as files to search.
unpack() {
  local img="$1" d="$2"; rm -rf "$d"; mkdir -p "$d/x"
  docker save "$img" -o "$d/img.tar"; tar -xf "$d/img.tar" -C "$d/x"
  local i=0; while IFS= read -r f; do i=$((i + 1)); mkdir -p "$d/l$i"; tar -xf "$f" -C "$d/l$i" 2>/dev/null || true; done < <(find "$d/x" -type f)
  docker history --no-trunc "$img" > "$d/history.txt"; docker inspect "$img" > "$d/inspect.json"
}
plant() {  # dummy credentials in every kind of environment file, at the top and in nested folders
  local dir="$1" i=0; : > "$W/tokens"
  for f in .env .env.production .env.local .env.development config/.env services/api/.env.production src/.env.local; do
    i=$((i + 1)); mkdir -p "$dir/$(dirname "$f")"
    t="PP_DUMMY_SECRET_${i}_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
    printf 'DATABASE_URL=postgres://app:%s@db/app\nSECRET_KEY=%s\n' "$t" "$t" > "$dir/$f"; echo "$t" >> "$W/tokens"
  done
  printf 'SECRET_KEY=\nDATABASE_URL=\n' > "$dir/.env.example"
}
probe() { printf 'FROM busybox:1.36\nCOPY . /ctx\n' > "$W/probe.Dockerfile"; docker build -q -f "$W/probe.Dockerfile" -t "$2" "$1" >/dev/null; }

for spec in python:github:cloudrun node:github:helm go:github:helm java:github:helm; do
  IFS=: read -r lang ci deploy <<< "$spec"
  P="$W/p-$lang"; rm -rf "$P"; cp -R "$ROOT/examples/$lang" "$P"; rm -f "$P/Dockerfile" "$P/.dockerignore"
  node -e "const K=require('$ROOT/gen.js');const f=K.generate({ci:'$ci',lang:'$lang',deploy:'$deploy',app:'kg-sample'}).files;
    require('fs').writeFileSync('$P/Dockerfile',f.Dockerfile);require('fs').writeFileSync('$P/.dockerignore',f['.dockerignore'])"
  plant "$P"
  docker build -q -t "pp-secrets-$lang" "$P" >/dev/null || fail "$lang: the image didn't build"
  unpack "pp-secrets-$lang" "$W/u-$lang"
  if grep -raFl -f "$W/tokens" "$W/u-$lang" > "$W/found"; then fail "$lang: a dummy secret is in the image: $(head -3 "$W/found")"; fi
  probe "$P" "pp-ctx-$lang"
  envs="$(docker run --rm "pp-ctx-$lang" find /ctx -name '.env*' | sort | tr '\n' ' ')"
  [ "$envs" = "/ctx/.env.example " ] || fail "$lang: the build context holds environment files: $envs"
  pass "$lang: no dummy secret in any layer, the config or history; the build context holds only .env.example"
done

# Control: the .dockerignore from 0.12.3 and earlier (only .env) lets .env.production through, and the search finds it.
P="$W/p-control"; rm -rf "$P"; cp -R "$ROOT/examples/python" "$P"; plant "$P"; printf '.git\n.env\n' > "$P/.dockerignore"
probe "$P" pp-ctx-control; unpack pp-ctx-control "$W/u-control"
grep -raqF "$(sed -n 2p "$W/tokens")" "$W/u-control" || fail "control: the search didn't find .env.production's secret, so it can't be trusted"
pass "control: with only .env excluded, .env.production's secret is found in the image, so the search works"
