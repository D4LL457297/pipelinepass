#!/usr/bin/env bash
# Runs pipelinepass-up.sh for GitHub + ECS and GitHub + Cloud Run against stand-in aws, gcloud and gh
# commands, and checks what it would set up for OIDC: the cloud trusts only this repository (and its
# branch and environments), no key is created, old keys and secrets from key-based setups are removed.
#   tests/oidc-setup.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
STUB="$W/stub"; LOG="$W/calls.log"; CAP="$W/captured"; mkdir -p "$STUB" "$CAP"
fail() { echo "FAIL: $*"; [ -f "$W/out.txt" ] && tail -30 "$W/out.txt"; exit 1; }
pass() { echo "PASS: $*"; }

cat > "$STUB/gh" <<EOF
#!/usr/bin/env bash
echo "gh \$*" >> "$LOG"
case "\$*" in
  "auth status") exit 0 ;;
  *nameWithOwner*) echo acme/kg-sample ;;
  *defaultBranchRef*) echo main ;;
  "api user -q .id") echo 4242 ;;
  "secret list"*) printf 'AWS_ACCESS_KEY_ID\nAWS_SECRET_ACCESS_KEY\nGCP_SA_KEY_B64\nOTHER_SECRET\n' ;;
  "secret set "*) cat > "$CAP/secret-\$3" ;;
  "variable set "*) printf '%s' "\$5" > "$CAP/var-\$3" ;;
  *"-X PUT repos/acme/kg-sample/environments/"*) cat > "$CAP/env-\${4##*/}.json" ;;
esac
EOF

# aws: an account with an old key-based deploy user and no GitHub identity provider yet
cat > "$STUB/aws" <<EOF
#!/usr/bin/env bash
echo "aws \$*" >> "$LOG"
case "\$*" in
  "sts get-caller-identity"*) echo 123456789012 ;;
  "configure get region") echo eu-west-1 ;;
  "iam get-role --role-name kg-sample-ecs-execution") exit 0 ;;
  "iam get-role "*|"iam get-open-id-connect-provider "*) exit 254 ;;
  "iam create-role --role-name pipelinepass-kg-sample-deploy "*) cp "\${6#file://}" "$CAP/trust.json"; echo '{}' ;;
  "iam put-role-policy "*) cp "\${8#file://}" "$CAP/role-policy.json" ;;
  "iam get-user "*) exit 0 ;;
  "iam list-access-keys "*) echo AKIAOLDKEY ;;
  "ec2 describe-vpcs"*) echo vpc-1 ;;
  "ec2 describe-subnets"*) printf 'subnet-a\tsubnet-b\n' ;;
  "ec2 describe-security-groups"*) echo sg-1 ;;
  "elbv2 describe-listeners"*) echo 1 ;;
  "elbv2 describe-load-balancers"*"DNSName"*) echo kg.elb.amazonaws.com ;;
  "elbv2 describe-"*) echo arn:aws:elasticloadbalancing:eu-west-1:123456789012:x ;;
  "ecs describe-services"*) echo ACTIVE ;;
esac
EOF

# gcloud: a project with an old user-managed key and no workload identity pool yet
cat > "$STUB/gcloud" <<EOF
#!/usr/bin/env bash
echo "gcloud \$*" >> "$LOG"
case "\$*" in
  "auth list"*) echo me@example.com ;;
  "projects describe"*) echo 987654 ;;
  "iam workload-identity-pools describe"*|"iam workload-identity-pools providers describe"*) exit 1 ;;
  "iam service-accounts keys list"*) echo projects/acme-prod/serviceAccounts/x/keys/OLDKEY ;;
  "artifacts repositories describe"*|"iam service-accounts describe"*) exit 0 ;;
esac
EOF
chmod +x "$STUB"/*

setup() {  # setup DEPLOY: generates the stack and runs its setup helper
  rm -rf "$W/repo" "$CAP"; mkdir -p "$W/repo" "$CAP"; : > "$LOG"
  cp -R "$ROOT/examples/node/." "$W/repo/"
  (cd "$W/repo" && node -e "const K=require('$ROOT/gen.js'),fs=require('fs');const g=K.generate({ci:'github',lang:'node',app:'kg-sample',deploy:'$1',envs:'staging'});for(const [p,b] of Object.entries(g.files)){fs.mkdirSync(require('path').dirname(p),{recursive:true});fs.writeFileSync(p,b)}")
  (cd "$W/repo" && PATH="$STUB:$PATH" PP_YES=1 PP_AWS_REGION=eu-west-1 PP_GCP_PROJECT=acme-prod PP_GCP_REGION=europe-west1 \
    bash ./pipelinepass-up.sh </dev/null > "$W/out.txt" 2>&1) || fail "$1: pipelinepass-up.sh failed"
  grep -q '^gh secret set ' "$LOG" && fail "$1: a secret was saved, but OIDC needs none"
  grep -q '^gh secret delete AWS_ACCESS_KEY_ID' "$LOG" || [ "$1" = cloudrun ] || fail "$1: old AWS_ACCESS_KEY_ID secret left in GitHub"
  grep -q '^gh secret delete GCP_SA_KEY_B64' "$LOG" || [ "$1" = ecs ] || fail "$1: old GCP_SA_KEY_B64 secret left in GitHub"
  grep -q '^gh secret delete OTHER_SECRET' "$LOG" && fail "$1: removed a secret PipelinePass didn't create"
  for e in staging production; do
    grep -q '"custom_branch_policies":true' "$CAP/env-$e.json" || fail "$1: the $e environment isn't limited to a branch"
  done
  grep -q '"reviewers":\[{"type":"User","id":4242}\]' "$CAP/env-production.json" || fail "$1: limiting production to main dropped its required reviewer"
  [ "$(grep -c 'deployment-branch-policies -f name=main -f type=branch' "$LOG")" = 2 ] || fail "$1: main wasn't added as the deployment branch"
}

# ---------------------------------------------------------------- AWS
setup ecs
node -e "
const t=JSON.parse(require('fs').readFileSync('$CAP/trust.json','utf8')), s=t.Statement, eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
if (s.length!==1) throw 'one statement expected';
const x=s[0], c=x.Condition;
if (x.Principal.Federated!=='arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com') throw 'wrong provider '+x.Principal.Federated;
if (x.Action!=='sts:AssumeRoleWithWebIdentity') throw 'wrong action';
if (Object.keys(c).join()!=='StringEquals') throw 'only exact matches allowed, got '+Object.keys(c);
if (c.StringEquals['token.actions.githubusercontent.com:aud']!=='sts.amazonaws.com') throw 'audience not pinned';
if (!eq(c.StringEquals['token.actions.githubusercontent.com:sub'], ['repo:acme/kg-sample:ref:refs/heads/main','repo:acme/kg-sample:environment:staging','repo:acme/kg-sample:environment:production'])) throw 'wrong subjects '+c.StringEquals['token.actions.githubusercontent.com:sub'];
if (JSON.stringify(t).includes('*')) throw 'wildcard in the trust policy';
" || fail "ecs: trust policy"
pass "ecs: the deploy role trusts only GitHub tokens for acme/kg-sample on main and its staging/production environments"
grep -q '"Resource":"arn:aws:ecr:eu-west-1:123456789012:repository/kg-sample"' "$CAP/role-policy.json" || fail "ecs: role policy not limited to the app's repository"
grep -q 'iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com' "$LOG" || fail "ecs: GitHub identity provider not created"
[ "$(cat "$CAP/var-AWS_ROLE_ARN")" = arn:aws:iam::123456789012:role/pipelinepass-kg-sample-deploy ] || fail "ecs: AWS_ROLE_ARN not set"
grep -q 'iam create-access-key' "$LOG" && fail "ecs: an access key was created"
grep -q 'iam create-user' "$LOG" && fail "ecs: an IAM user was created"
grep -q 'iam delete-access-key --user-name pipelinepass-kg-sample --access-key-id AKIAOLDKEY' "$LOG" || fail "ecs: the old access key was not removed"
pass "ecs: no key created, the old deploy user's key and GitHub secrets removed, AWS_ROLE_ARN set"

# ---------------------------------------------------------------- Google Cloud
setup cloudrun
grep -qF "iam workload-identity-pools providers create-oidc gh-kg-sample --workload-identity-pool pipelinepass --location global --issuer-uri https://token.actions.githubusercontent.com" "$LOG" || fail "cloudrun: provider not created for GitHub"
grep -qF -e "--attribute-condition assertion.repository == 'acme/kg-sample' && assertion.ref == 'refs/heads/main'" "$LOG" || fail "cloudrun: provider not limited to acme/kg-sample on main"
grep -qF "service-accounts add-iam-policy-binding pipelinepass-kg-sample@acme-prod.iam.gserviceaccount.com --role roles/iam.workloadIdentityUser --member principalSet://iam.googleapis.com/projects/987654/locations/global/workloadIdentityPools/pipelinepass/attribute.repository/acme/kg-sample" "$LOG" \
  || fail "cloudrun: service account not limited to acme/kg-sample"
[ "$(cat "$CAP/var-GCP_WIF_PROVIDER")" = projects/987654/locations/global/workloadIdentityPools/pipelinepass/providers/gh-kg-sample ] || fail "cloudrun: GCP_WIF_PROVIDER not set"
[ "$(cat "$CAP/var-GCP_SERVICE_ACCOUNT")" = pipelinepass-kg-sample@acme-prod.iam.gserviceaccount.com ] || fail "cloudrun: GCP_SERVICE_ACCOUNT not set"
pass "cloudrun: only GitHub tokens for acme/kg-sample on main can act as the service account"
grep -q 'service-accounts keys create' "$LOG" && fail "cloudrun: a key was created"
grep -q 'service-accounts keys delete OLDKEY' "$LOG" || fail "cloudrun: the old key was not removed"
pass "cloudrun: no key created, the old key and GitHub secret removed"
