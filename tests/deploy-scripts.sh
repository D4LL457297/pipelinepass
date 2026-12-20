#!/usr/bin/env bash
# Tests the generated deploy scripts for ECS, Render and Cloud Run against stand-in aws, curl and gcloud
# commands that answer like the real APIs. Checks the calls they make and that a failed deploy fails.
#   tests/deploy-scripts.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
fail() { echo "FAIL: $*"; exit 1; }
pass() { echo "PASS: $*"; }
gen() {  # gen DEPLOY DIR [CI]: writes the generated deploy files for the node sample into DIR
  mkdir -p "$2" && (cd "$2" && node -e "const K=require('$ROOT/gen.js'),fs=require('fs');const g=K.generate({ci:'${3:-gitlab}',lang:'node',app:'kg-sample',deploy:'$1'});for(const [p,b] of Object.entries(g.files)) if(/^(deploy|ecs)\//.test(p)){fs.mkdirSync(p.replace(/\/[^/]*$/,''),{recursive:true});fs.writeFileSync(p,b)}")
}
mkdir -p "$W/bin"
export PATH="$W/bin:$PATH" LOG="$W/calls.log"

# ---------------------------------------------------------------- ECS
gen ecs "$W/ecs"
cat > "$W/bin/aws" <<'EOF'
#!/bin/sh
echo "aws $*" >> "$LOG"
case "$*" in
  "ecs register-task-definition"*) cp "${4#file://}" "$LOG.td"; echo "arn:aws:ecs:eu-west-1:123456789012:task-definition/kg-sample:7" ;;
  *"services[0].desiredCount"*) echo "${ECS_COUNT:-2}" ;;
  *"services[0].taskDefinition"*) echo "${ECS_NOW:-arn:aws:ecs:eu-west-1:123456789012:task-definition/kg-sample:7}" ;;
esac
EOF
chmod +x "$W/bin/aws"
cd "$W/ecs"
export AWS_REGION=eu-west-1 ECR_REGISTRY=123456789012.dkr.ecr.eu-west-1.amazonaws.com
: > "$LOG"; ECS_COUNT=0 sh deploy/ecs-deploy.sh kg-sample "$ECR_REGISTRY/kg-sample:abc1234" >/dev/null
grep -q '"image": "123456789012.dkr.ecr.eu-west-1.amazonaws.com/kg-sample:abc1234"' "$LOG.td" || fail "ecs: image not filled in"
grep -q '"executionRoleArn": "arn:aws:iam::123456789012:role/kg-sample-ecs-execution"' "$LOG.td" || fail "ecs: account not filled in"
grep -q '"awslogs-region": "eu-west-1"' "$LOG.td" || fail "ecs: region not filled in"
grep -q '{{' "$LOG.td" && fail "ecs: placeholder left in the task definition"
grep -q 'update-service --cluster kg-sample --service kg-sample --task-definition .*:7 --desired-count 2' "$LOG" || fail "ecs: first deploy doesn't start 2 tasks"
grep -q 'wait services-stable --cluster kg-sample --services kg-sample' "$LOG" || fail "ecs: doesn't wait for the service"
: > "$LOG"; sh deploy/ecs-deploy.sh kg-sample "$ECR_REGISTRY/kg-sample:abc1234" >/dev/null
grep -q 'desired-count' "$LOG" && fail "ecs: a later deploy resets the task count"
if ECS_NOW=arn:aws:ecs:eu-west-1:123456789012:task-definition/kg-sample:6 sh deploy/ecs-deploy.sh kg-sample "$ECR_REGISTRY/kg-sample:abc1234" >/dev/null 2>&1; then fail "ecs: a rolled-back deploy passed"; fi
if ECS_COUNT=None sh deploy/ecs-deploy.sh kg-sample "$ECR_REGISTRY/kg-sample:abc1234" >/dev/null 2>&1; then fail "ecs: a missing service passed"; fi
pass "ecs-deploy.sh: fills in the task definition, starts 2 tasks once, fails on rollback and on a missing service"

# ---------------------------------------------------------------- Render
gen render "$W/render"
cat > "$W/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
for a in "$@"; do last="$a"; done
case "$*" in *" -d "*) cp "$(printf '%s' "$*" | sed -n 's/.*-K \([^ ]*\).*/\1/p')" "$LOG.auth"; printf '{"id": "dep-123", "status": "created"}' ;;
  *) n=$(($(cat "$LOG.n" 2>/dev/null || echo 0) + 1)); echo "$n" > "$LOG.n"
     if [ "$n" -lt 2 ]; then printf '{"id":"dep-123","status":"update_in_progress"}'; else printf '{"id":"dep-123","status":"%s"}' "$RENDER_END"; fi ;;
esac
EOF
chmod +x "$W/bin/curl"
cat > "$W/bin/sleep" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$W/bin/sleep"
cd "$W/render"
export RENDER_API_KEY=rnd_secretkey
: > "$LOG"; rm -f "$LOG.n"; RENDER_END=live sh deploy/render-deploy.sh srv-abc docker.io/acme/kg-sample:abc1234 >/dev/null
grep -q 'https://api.render.com/v1/services/srv-abc/deploys' "$LOG" || fail "render: wrong API URL"
grep -q '"imageUrl":"docker.io/acme/kg-sample:abc1234"' "$LOG" || fail "render: image not sent"
grep -q 'rnd_secretkey' "$LOG" && fail "render: the API key is on a command line"
grep -q 'Authorization: Bearer rnd_secretkey' "$LOG.auth" || fail "render: the API key isn't sent"
grep -q 'deploys/dep-123' "$LOG" || fail "render: doesn't poll the deploy"
rm -f "$LOG.n"; if RENDER_END=update_failed sh deploy/render-deploy.sh srv-abc docker.io/acme/kg-sample:abc1234 >/dev/null 2>&1; then fail "render: a failed deploy passed"; fi
if sh deploy/render-deploy.sh "" docker.io/acme/kg-sample:abc1234 >/dev/null 2>&1; then fail "render: an empty service ID passed"; fi
pass "render-deploy.sh: starts the deploy with the image, keeps the key off the command line, waits for live, fails on failure"
rm -f "$W/bin/curl" "$W/bin/sleep"

# ---------------------------------------------------------------- Cloud Run
gen cloudrun "$W/cloudrun"
cat > "$W/bin/gcloud" <<'EOF'
#!/bin/sh
echo "gcloud $* CLOUDSDK_CONFIG=$CLOUDSDK_CONFIG" >> "$LOG"
case "$*" in *activate-service-account*) cp "$(printf '%s' "$*" | sed -n 's/.*--key-file=\([^ ]*\).*/\1/p')" "$LOG.key" ;; esac
EOF
chmod +x "$W/bin/gcloud"
cd "$W/cloudrun"
export GCP_PROJECT=acme-prod GCP_REGION=europe-west1 GCP_SA_KEY_B64; GCP_SA_KEY_B64="$(printf '{"type":"service_account"}' | base64 | tr -d '\n')"
: > "$LOG"; sh deploy/cloudrun-deploy.sh kg-sample europe-west1-docker.pkg.dev/acme-prod/kg-sample/kg-sample:abc1234 >/dev/null
grep -q '{"type":"service_account"}' "$LOG.key" || fail "cloudrun: key not decoded"
grep -q 'run deploy kg-sample --image=europe-west1-docker.pkg.dev/acme-prod/kg-sample/kg-sample:abc1234 --project=acme-prod --region=europe-west1 --port=3000' "$LOG" || fail "cloudrun: wrong deploy command"
CFG="$(sed -n 's/.*CLOUDSDK_CONFIG=\([^ ]*\).*/\1/p' "$LOG" | head -n 1)"
case "$CFG" in */gcloud) [ ! -e "$CFG" ] || fail "cloudrun: the gcloud config with the key was left behind" ;; *) fail "cloudrun: gcloud didn't use a throwaway config" ;; esac
pass "cloudrun-deploy.sh: decodes the key into a throwaway gcloud config, deploys with the right port, cleans up"

# GitHub logs in with OIDC (google-github-actions/auth) before the script: it must not want a key.
gen cloudrun "$W/cloudrun-gh" github
cd "$W/cloudrun-gh"
unset GCP_SA_KEY_B64
: > "$LOG"; sh deploy/cloudrun-deploy.sh kg-sample europe-west1-docker.pkg.dev/acme-prod/kg-sample/kg-sample:abc1234 >/dev/null || fail "cloudrun (GitHub): asked for a key"
grep -q 'activate-service-account' "$LOG" && fail "cloudrun (GitHub): logged in with a key instead of the OIDC login"
grep -q 'run deploy kg-sample --image=europe-west1-docker.pkg.dev/acme-prod/kg-sample/kg-sample:abc1234 --project=acme-prod --region=europe-west1 --port=3000' "$LOG" || fail "cloudrun (GitHub): wrong deploy command"
pass "cloudrun-deploy.sh on GitHub: uses the OIDC login from the workflow, no key"

# ---------------------------------------------------------------- Fly.io on GitLab
# A Fly.io token has spaces and commas, which GitLab can't mask, so it's saved as FLY_API_TOKEN_B64.
mkdir -p "$W/fly" && cd "$W/fly" && node -e "const K=require('$ROOT/gen.js'),fs=require('fs');const g=K.generate({ci:'gitlab',lang:'node',app:'kg-sample',deploy:'fly',envs:'staging'});fs.mkdirSync('deploy');for(const p of ['deploy/fly.sh','pipelinepass-up.sh','.gitlab-ci.yml'])fs.writeFileSync(p,g.files[p])"
TOKEN='FlyV1 fm2_lJPECAAAAAAACQ0zxBDY+aw/x9Hk==,fm2_lJPEToHwIo1/ZyW+q8~xRmQ=,fo1_ab cd'
ENC="$(grep -o 'PV_FLY_API_TOKEN_B64="$(.*)"' pipelinepass-up.sh)" || fail "fly: setup helper doesn't encode the token"
PV_FLY_API_TOKEN="$TOKEN"; eval "$ENC"
# GitLab masks values of 8+ characters from this set, in every GitLab version
printf '%s' "$PV_FLY_API_TOKEN_B64" | grep -Eqx '[A-Za-z0-9_-]{8,}' || fail "fly: encoded token GitLab can't mask: $PV_FLY_API_TOKEN_B64"
mkdir -p .flyctl && printf '#!/bin/sh\nprintf "%%s" "$FLY_API_TOKEN" > "$LOG.fly"\n' > .flyctl/flyctl && chmod +x .flyctl/flyctl
for len in 0 1 2; do  # every padding length base64 can have
  T="$TOKEN$(printf '%*s' "$len" '' | tr ' ' x)"; PV_FLY_API_TOKEN="$T"; eval "$ENC"
  rm -f "$LOG.fly"; env -u FLY_API_TOKEN FLY_API_TOKEN_B64="$PV_FLY_API_TOKEN_B64" sh deploy/fly.sh auth docker
  [ "$(cat "$LOG.fly")" = "$T" ] || fail "fly.sh: decoded token differs (padding $len)"
  SCAN="$(grep -o 'TRIVY_PASSWORD=.*; export TRIVY_PASSWORD' .gitlab-ci.yml)"
  [ "$(FLY_API_TOKEN_B64="$PV_FLY_API_TOKEN_B64" sh -c "$SCAN; printf '%s' \"\$TRIVY_PASSWORD\"")" = "$T" ] || fail "fly scan job: decoded token differs (padding $len)"
done
grep -q 'FLY_API_TOKEN_B64 *--masked\|glvar "$k" "${!v}" --masked' pipelinepass-up.sh || fail "fly: token not saved masked"
grep -q 'glvar "$k"' pipelinepass-up.sh && grep -q 'for k in FLY_API_TOKEN_B64; do' pipelinepass-up.sh || fail "fly: setup helper doesn't save FLY_API_TOKEN_B64"
pass "Fly.io on GitLab: the token is saved in a form GitLab can mask, and fly.sh and the scan job get it back exactly"
