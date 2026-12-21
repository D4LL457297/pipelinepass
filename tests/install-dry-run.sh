#!/usr/bin/env bash
# The one-line command's dry run (curl ... | bash -s -- --dry-run) must change nothing: not in the
# project folder, not in GitHub, not in the cloud. Runs the real install script for a few stacks against
# stand-in gh, aws and gcloud commands that record every call, and checks:
#   - the folder is byte for byte the same afterwards, with no backup folder
#   - it lists new, unchanged and replaced files correctly
#   - the setup helper's dry run ran, and no command that changes something reached gh, aws or gcloud
#   tests/install-dry-run.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
STUB="$W/stub"; LOG="$W/calls.log"; mkdir -p "$STUB"
fail() { echo "FAIL: $*"; [ -f "$W/out.txt" ] && tail -40 "$W/out.txt"; exit 1; }
pass() { echo "PASS: $*"; }

cat > "$STUB/gh" <<EOF
#!/usr/bin/env bash
echo "gh \$*" >> "$LOG"
case "\$*" in
  "auth status") exit 0 ;;
  *nameWithOwner*) echo acme/kg-sample ;;
  *defaultBranchRef*) echo main ;;
  "api user"*) echo 4242 ;;
esac
EOF
cat > "$STUB/aws" <<EOF
#!/usr/bin/env bash
echo "aws \$*" >> "$LOG"
case "\$*" in
  "sts get-caller-identity"*) echo 123456789012 ;;
  "configure get region") echo eu-west-1 ;;
  "iam get-"*|"ecr describe-"*) exit 254 ;;
esac
EOF
cat > "$STUB/gcloud" <<EOF
#!/usr/bin/env bash
echo "gcloud \$*" >> "$LOG"
case "\$*" in
  "auth list"*) echo me@example.com ;;
  "projects describe"*) echo 987654 ;;
  *describe*) exit 1 ;;
esac
EOF
chmod +x "$STUB"/*

snap() { (cd "$W/repo" && find . -path ./.git -prune -o -type f -print0 | sort -z | xargs -0 sha256sum; git status --porcelain) ; }

for CFG in "ci:'github',deploy:'none'" "ci:'github',deploy:'ecs',envs:'staging'" "ci:'github',deploy:'cloudrun'"; do
  rm -rf "$W/repo"; mkdir -p "$W/repo"; : > "$LOG"
  cp -R "$ROOT/examples/node/." "$W/repo/"
  printf 'FROM scratch\n' > "$W/repo/Dockerfile"   # a file of yours the install would replace
  (cd "$W/repo" && git init -q -b main && git config user.email ci@example.com && git config user.name ci && git add -A && git commit -qm sample)
  printf '# changed\n' >> "$W/repo/Dockerfile"      # ...with changes git can't restore
  node -e "const K=require('$ROOT/gen.js');process.stdout.write(K.install(K.generate({lang:'node',app:'kg-sample',$CFG})))" > "$W/install.sh"
  BEFORE="$(snap)"
  (cd "$W/repo" && PATH="$STUB:$PATH" PP_AWS_REGION=eu-west-1 PP_GCP_PROJECT=acme-prod PP_GCP_REGION=us-central1 \
    bash -s -- --dry-run < "$W/install.sh" > "$W/out.txt" 2>&1) || fail "$CFG: the dry run failed"
  [ "$(snap)" = "$BEFORE" ] || fail "$CFG: the dry run changed the folder"
  [ ! -e "$W/repo/.pipelinepass-backup" ] || fail "$CFG: the dry run made a backup folder"
  grep -q '^  + .github/workflows/ci.yml (new)$' "$W/out.txt" || fail "$CFG: new file not listed"
  grep -q "^  ~ Dockerfile (already here and different: +[0-9]* -2 lines; you would be asked before it is replaced)$" "$W/out.txt" || fail "$CFG: existing different file not listed"
  grep -q 'Dry run: nothing will be changed' "$W/out.txt" || fail "$CFG: the setup helper's dry run didn't run"
  grep -q 'To do it for real, run the same command without' "$W/out.txt" || fail "$CFG: the dry run didn't finish"
  # Anything but reading is a change: gh secret/variable set, gh api -X PUT/POST, aws create/put/update/delete...
  if grep -E '^gh (secret|variable) |^gh api -X|^gh repo (create|edit)|^aws [a-z0-9-]+ (create|put|update|delete|attach|add|authorize|register|tag)|^gcloud .*(create|update|delete|enable|add-iam|deploy)( |$)' "$LOG"; then
    fail "$CFG: the dry run made a change through a CLI"
  fi
  [ -z "${PP_SHOW:-}" ] || cat "$W/out.txt"   # PP_SHOW=1: print what the user would see
  pass "dry run for {$CFG}: folder unchanged, files listed, the helper's dry run ran, no changes made"
done

# Without --dry-run (and with no terminal to ask), a file that differs is never replaced: it stops, unchanged.
# tests/existing-files.sh covers replace, keep and undo.
BEFORE="$(snap)"
(cd "$W/repo" && PP_NO_RUN=1 setsid bash < "$W/install.sh" > "$W/out.txt" 2>&1) && fail "the real run without a terminal replaced files instead of stopping"
[ "$(snap)" = "$BEFORE" ] || fail "the real run without a terminal changed the folder"
grep -q 'Stopped: no terminal to ask whether to replace them. Nothing was changed.' "$W/out.txt" || fail "the stop isn't explained"
pass "without --dry-run and no terminal, an existing different file stops it: nothing changed"
