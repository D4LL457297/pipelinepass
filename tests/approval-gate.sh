#!/usr/bin/env bash
# Runs the production approval check from generated GitHub workflows (staging, then production) against a
# stand-in gh: production may only go ahead when the environment has a required reviewer, or when someone set
# PRODUCTION_WITHOUT_APPROVAL=true on purpose. Anything else, including an unreadable rule, stops it.
#   tests/approval-gate.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
mkdir -p "$W/stub"
fail() { echo "FAIL: $*"; [ -f "$W/out" ] && cat "$W/out"; exit 1; }
pass() { echo "PASS: $*"; }

# gh stand-in: GH_ANSWER is what the API returns for the count of required_reviewers rules ("error" = the call fails).
cat > "$W/stub/gh" <<'EOF'
#!/usr/bin/env bash
[ "$1 $2" = "api repos/acme/kg-sample/environments/production" ] || { echo "unexpected gh $*" >&2; exit 2; }
[ "$GH_TOKEN" = dummy-token ] || { echo "no token" >&2; exit 2; }
if [ "$GH_ANSWER" = error ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi
echo "$GH_ANSWER"
EOF
chmod +x "$W/stub/gh"

NODE_PATH="$ROOT/tools/node_modules"
export NODE_PATH
for deploy in helm ecs cloudrun fly render ssh; do
  node -e "
    const K=require('$ROOT/gen.js'), yaml=require('js-yaml');
    const y=yaml.load(K.generate({ci:'github',lang:'node',app:'kg-sample',deploy:'$deploy',envs:'staging'}).files['.github/workflows/ci.yml']);
    process.stdout.write(y.jobs['deploy-production'].steps[0].run);
  " > "$W/check-$deploy.sh"
done
# The check is the same text for every target.
for deploy in ecs cloudrun fly render ssh; do cmp -s "$W/check-helm.sh" "$W/check-$deploy.sh" || fail "$deploy: different approval check"; done

check() {  # check ANSWER WITHOUT_APPROVAL EXPECTED_EXIT GREP
  local code=0
  PATH="$W/stub:$PATH" GITHUB_REPOSITORY=acme/kg-sample GH_TOKEN=dummy-token GH_ANSWER="$1" WITHOUT_APPROVAL="$2" \
    bash -e "$W/check-helm.sh" > "$W/out" 2>&1 || code=$?
  [ "$code" = "$3" ] || fail "reviewers=$1 PRODUCTION_WITHOUT_APPROVAL='$2': exit $code, expected $3"
  grep -qF -- "$4" "$W/out" || fail "reviewers=$1 PRODUCTION_WITHOUT_APPROVAL='$2': no '$4' in the output"
}
check 1 "" 0 "Production requires approval, and this deploy was approved."
check 2 true 0 "Production requires approval"
pass "a required reviewer lets production go ahead (after GitHub's approval prompt)"
check 0 "" 1 "::error title=Production is waiting for an approval rule::The production environment has no required reviewer"
check 0 yes 1 "::error title=Production is waiting for an approval rule::"
check 0 TRUE 1 "::error title=Production is waiting for an approval rule::"
grep -qF "Staging is unaffected" "$W/out" || fail "the error doesn't say staging is unaffected"
pass "no required reviewer: production stops and says why (only the exact value true counts as consent)"
check error "" 1 "Could not read the production environment's approval rule, so this deploy stops to be safe."
pass "unreadable rule: production stops"
check 0 true 0 "::warning title=Production deployed without approval::"
check error true 0 "::warning title=Production deployed without approval::"
pass "PRODUCTION_WITHOUT_APPROVAL=true: production deploys, with a warning on the run"
