#!/usr/bin/env bash
# PipelinePass setup helper for @APP@ (@LABEL@)
# Does the one-time setup your pipeline needs, so the first push goes green.
# Safe to run again. Nothing is sent anywhere except your own @CINAME@@PLATNAME@.
#   ./pipelinepass-up.sh            run it
#   ./pipelinepass-up.sh --dry-run  only show what it would change
# Answers can be preset as environment variables (PP_REGISTRY, PP_REGISTRY_PASSWORD, ...) to run it unattended.
# shellcheck disable=SC2043,SC2034  # single-namespace loops and values used only in some stacks
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=; G=; Y=; R=; N=; fi
LEFT=()
PROD_BLOCKED=0
step() { PP_SIM=0; printf '\n%s▸ %s%s\n' "$B" "$*" "$N"; }
# In a dry run, what it would do goes to fd 3 (the terminal), which no >/dev/null in a step can hide,
# and the "done" line after a simulated step is left out: nothing was done.
exec 3>&1
PP_SIM=0
ok()   { if [ "$PP_SIM" = 1 ]; then PP_SIM=0; return 0; fi; printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { PP_SIM=0; printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
todo() { LEFT+=("$*"); warn "$*"; }
die()  { printf '\n%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"; }
run()  {
  if [ "$DRY" = 0 ]; then "$@"; return; fi
  printf '  %s·%s would run: %s\n' "$Y" "$N" "$*" >&3; PP_SIM=1
  # Show the policy and settings files it would send, so they can be read before anything runs.
  local a; for a in "$@"; do case "$a" in file://*) sed 's/^/        /' "${a#file://}" >&3; printf '\n' >&3 ;; esac; done
}
# would FORMAT [ARGS]: says what a dry run would do
would() { local f="$1"; shift; # shellcheck disable=SC2059
  printf "  %s·%s would $f" "$Y" "$N" "$@" >&3; }
TTY=/dev/tty
{ : <"$TTY"; } 2>/dev/null || TTY=/dev/stdin
# ask VAR "Question" "default": uses $VAR if already set, otherwise asks.
ask() {
  local var="$1" q="$2" d="${3:-}" a
  if [ -n "${!var:-}" ]; then return 0; fi
  printf '  %s%s: ' "$q" "${d:+ [$d]}" >&2
  IFS= read -r a <"$TTY" || true
  printf -v "$var" '%s' "${a:-$d}"
}
# secret VAR "Question": hidden input, never echoed or passed as a command argument.
secret() {
  local var="$1" q="$2" a
  if [ -n "${!var:-}" ]; then return 0; fi
  printf '  %s (hidden): ' "$q" >&2
  IFS= read -rs a <"$TTY" || true
  printf '\n' >&2
  printf -v "$var" '%s' "$a"
}
# Started by the one-line installer, PP_UNDO_DIR is its undo record: changes to your files are added to it,
# so its undo.sh puts them back too. pp_track before changing or creating a file, pp_written after.
pp_undo() { [ "$DRY" = 0 ] && [ -n "${PP_UNDO_DIR:-}" ] && [ -f "$PP_UNDO_DIR/manifest" ]; }
pp_track() {
  pp_undo || return 0
  if grep -qxF "new $1" "$PP_UNDO_DIR/manifest" || grep -qxF "replaced $1" "$PP_UNDO_DIR/manifest"; then return 0; fi
  if [ -e "$1" ]; then mkdir -p "$PP_UNDO_DIR/files/$(dirname "$1")"; cp -P -p "$1" "$PP_UNDO_DIR/files/$1"; echo "replaced $1" >> "$PP_UNDO_DIR/manifest"
  else echo "new $1" >> "$PP_UNDO_DIR/manifest"; fi
}
pp_written() { pp_undo && [ -e "$1" ] || return 0; mkdir -p "$PP_UNDO_DIR/written/$(dirname "$1")"; cp -p "$1" "$PP_UNDO_DIR/written/$1"; }
jesc() { local s="$1"; s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; printf '%s' "$s"; }
confirm() {
  local a
  if [ "${PP_YES:-}" = 1 ]; then return 0; fi
  printf '  %s [Y/n]: ' "$1" >&2
  IFS= read -r a <"$TTY" || true
  case "$a" in [nN]*) return 1 ;; *) return 0 ;; esac
}

printf '%sPipelinePass setup for @APP@%s\n%s\n' "$B" "$N" "@LABEL@"
[ "$DRY" = 1 ] && printf '%sDry run: nothing will be changed.%s\n' "$Y" "$N"
#@if testsvc
printf 'Temporary services: the test job starts @TESTSVCS@ for your tests and removes @TESTONE@ when the job ends.\n'
printf 'No production database is created or changed, and this script starts nothing on your machine.\n'
#@end

# ------------------------------------------------------------------ 1. project
PP_MADE_LOCK=0  # 1 once this run has created package-lock.json: only then is it PipelinePass's to commit
step "Checking your project"
[ -f "${PP_FILES_DIR:-.}/@CIFILE@" ] || die "@CIFILE@ is missing. Run this from your repository root after adding the PipelinePass files."
#@if node
[ -f package.json ] || die "No package.json here. Run this from your Node.js project's root folder."
#@end
#@if ownlock
[ -f @PMLOCK@ ] || die "No @PMLOCK@ here, and CI installs from it. Run @PM@ install, then run this again."
ok "@PMLOCK@ is there"
#@end
#@if npmlock
if [ -f package-lock.json ]; then ok "package-lock.json is there"
else
  need npm "Install Node.js 24 from https://nodejs.org"
  pp_track package-lock.json
  if [ "$DRY" = 1 ]; then run npm install --package-lock-only --ignore-scripts --no-audit --no-fund
  else
    PP_NPMLOG="$(mktemp)"
    if npm install --package-lock-only --ignore-scripts --no-audit --no-fund >"$PP_NPMLOG" 2>&1; then
      rm -f "$PP_NPMLOG"; pp_written package-lock.json; PP_MADE_LOCK=1; ok "Created package-lock.json"
    elif grep -q ERESOLVE "$PP_NPMLOG"; then
      # A peer dependency conflict: say which packages disagree. Never --legacy-peer-deps or --force: they ignore
      # what the packages say they need, and the app can then break at runtime.
      printf '\n' >&2
      grep -E '^npm (error|ERR!) +(While resolving|Found|Could not resolve dependency|peer|dev|Conflicting peer dependency|node_modules/)' "$PP_NPMLOG" | head -14 | sed -E 's/^npm (error|ERR!) +/    /' >&2
      rm -f "$PP_NPMLOG"
      die "npm couldn't create package-lock.json: some of your dependencies ask for versions of the same package that don't fit together (above). Change one of them so they agree, run npm install to check, then run this again. PipelinePass doesn't use --legacy-peer-deps or --force: they ignore what your packages need."
    else
      tail -15 "$PP_NPMLOG" >&2; rm -f "$PP_NPMLOG"
      die "npm couldn't create package-lock.json (above). Fix that, then run this again."
    fi
  fi
fi
#@end
#@if node
grep -q '"start"' package.json 2>/dev/null || [ -f server.js ] || warn "The container starts your app with \"@START@\". Check that file exists, or change the start command on pipelinepass.com."
#@end
#@if python
if [ ! -f requirements.txt ] && [ -f pyproject.toml ]; then
  # pyproject.toml alone: the build installs what its [project] table lists. Nothing here edits it.
  grep -q '^\[project\]' pyproject.toml || die "No requirements.txt here, and pyproject.toml has no [project] table (Poetry 1 and Pipenv keep dependencies elsewhere). Export one (poetry export -f requirements.txt --output requirements.txt, or pipenv requirements > requirements.txt) and run this again."
  ok "pyproject.toml is there: the build installs the dependencies its [project] table lists"
  [ -f uv.lock ] || [ -f poetry.lock ] || [ -f pdm.lock ] && warn "Your lockfile isn't used: the build installs the version ranges in pyproject.toml. For the exact versions, export a requirements.txt from it."
#@if pyserver
  grep -qiE '^[[:space:]]*"@PYSERVER@([^a-z0-9_-]|$)' pyproject.toml || ok "The image adds @PYSERVER@ when it builds (it starts your app; pyproject.toml doesn't list it, and isn't changed)"
#@end
else
[ -f requirements.txt ] || die "No requirements.txt or pyproject.toml here. Create one (pip freeze > requirements.txt) and run this again."
#@if pyserver
if grep -qi '^@PYSERVER@' requirements.txt; then ok "@PYSERVER@ is in requirements.txt"
elif [ "$DRY" = 1 ]; then would 'add @PYSERVER@ to requirements.txt (asks first)\n'
elif confirm "Add @PYSERVER@ to requirements.txt? Your app's container starts with it. Nothing else in the file changes."; then
  pp_track requirements.txt; printf '\n@PYSERVER@\n' >> requirements.txt; pp_written requirements.txt
  ok "Added @PYSERVER@ to requirements.txt (it starts your app in the container)"
else todo "Add @PYSERVER@ to requirements.txt: the container starts your app with it."; fi
#@end
ok "requirements.txt is there"
fi
#@end
#@if go
[ -f go.mod ] || die "No go.mod here. Run this from your Go module's root folder (go mod init your/module)."
ok "go.mod is there"
#@end
#@if java&!gradle
[ -f pom.xml ] || die "No pom.xml here. Run this from your Maven project's root folder."
ok "pom.xml is there"
#@end
#@if gradle
[ -f build.gradle ] || [ -f build.gradle.kts ] || die "No build.gradle or build.gradle.kts here. Run this from your Gradle project's root folder."
ok "The Gradle build is there"
#@end
ok "Your app should listen on 0.0.0.0, port @PORT@ (the PORT variable is set for you)"

#@if generic
# ------------------------------------------------------------------ 2. registry
step "Your container registry (where the app's image is stored)"
printf '  Docker Hub works: use an access token from https://app.docker.com/settings/personal-access-tokens\n'
ask PP_REGISTRY "Registry" "docker.io"
ask PP_REGISTRY_USER "Registry username" "$(whoami)"
ask PP_REGISTRY_IMAGE "Image name" "$PP_REGISTRY/$PP_REGISTRY_USER/@APP@"
secret PP_REGISTRY_PASSWORD "Registry password or access token"
[ -n "$PP_REGISTRY_PASSWORD" ] || die "A registry password or token is needed."
if command -v docker >/dev/null 2>&1 && [ "$DRY" = 0 ]; then
  if printf '%s' "$PP_REGISTRY_PASSWORD" | docker login "$PP_REGISTRY" -u "$PP_REGISTRY_USER" --password-stdin >/dev/null 2>&1; then
    ok "Logged in to $PP_REGISTRY, the credentials work"; docker logout "$PP_REGISTRY" >/dev/null 2>&1 || true
  else die "Logging in to $PP_REGISTRY as $PP_REGISTRY_USER failed. Check the username and token."; fi
fi
PULL_SERVER="$PP_REGISTRY"; PULL_USER="$PP_REGISTRY_USER"; PULL_PASS="$PP_REGISTRY_PASSWORD"
#@end

#@if github
# ------------------------------------------------------------------ GitHub CLI
need gh "Install the GitHub CLI: https://cli.github.com, then run: gh auth login"
gh auth status >/dev/null 2>&1 || die "Sign in first: gh auth login"
REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)" || die "This folder isn't linked to a GitHub repository. Push it to GitHub first."
#@end
#@if gitlab
# ------------------------------------------------------------------ GitLab CLI
need glab "Install the GitLab CLI: https://gitlab.com/gitlab-org/cli, then run: glab auth login"
glab auth status >/dev/null 2>&1 || die "Sign in first: glab auth login"
GL_PROJECT="$(glab api projects/:fullpath 2>/dev/null)" || die "This folder isn't linked to a GitLab project. Push it to GitLab first."
#@end

#@if helm
# ------------------------------------------------------------------ 3. cluster
step "Your Kubernetes cluster"
need kubectl "Install kubectl: https://kubernetes.io/docs/tasks/tools/"
need helm "Install Helm 3: https://helm.sh/docs/intro/install/"
CTX="$(kubectl config current-context 2>/dev/null)" || die "kubectl has no current cluster. Connect to your cluster first (for example: aws eks update-kubeconfig, gcloud container clusters get-credentials, az aks get-credentials)."
confirm "Set up the cluster \"$CTX\"?" || die "Switch with: kubectl config use-context <name>, then run this again."
kubectl version >/dev/null 2>&1 || die "Can't reach the cluster \"$CTX\". Check your VPN or credentials."
SERVER="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')"
#@if !jenkins
case "$SERVER" in
  *://10.*|*://192.168.*|*://172.1[6-9].*|*://172.2[0-9].*|*://172.3[01].*|*://127.*|*://localhost*|*.internal*|*.local:*|*.local/*)
    todo "The cluster address $SERVER looks private. Hosted @CINAME@ runners can't reach it: use a self-hosted runner inside your network, or enable the cluster's public endpoint." ;;
esac
#@end
for ns in @NSS@; do
  if kubectl get namespace "$ns" >/dev/null 2>&1; then ok "Namespace $ns exists"
  else run kubectl create namespace "$ns" >/dev/null && ok "Created namespace $ns"; fi
done

# A dedicated deploy account that can only manage these namespaces. Works on EKS/GKE/AKS too,
# where your own kubeconfig uses a login plugin that CI doesn't have.
cat > "$TMP/deployer.yaml" <<EOF
apiVersion: v1
kind: ServiceAccount
metadata:
  name: pipelinepass-deployer
  namespace: @NS@
---
apiVersion: v1
kind: Secret
type: kubernetes.io/service-account-token
metadata:
  name: pipelinepass-deployer-token
  namespace: @NS@
  annotations:
    kubernetes.io/service-account.name: pipelinepass-deployer
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: pipelinepass-namespaces
rules:
  - apiGroups: [""]
    resources: [namespaces]
    verbs: [get, create]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: pipelinepass-deployer-@NS@
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: pipelinepass-namespaces
subjects:
  - kind: ServiceAccount
    name: pipelinepass-deployer
    namespace: @NS@
EOF
for ns in @NSS@; do
  cat >> "$TMP/deployer.yaml" <<EOF
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: pipelinepass-deployer
  namespace: $ns
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: admin
subjects:
  - kind: ServiceAccount
    name: pipelinepass-deployer
    namespace: @NS@
EOF
done
run kubectl apply -f "$TMP/deployer.yaml" >/dev/null
ok "Deploy account pipelinepass-deployer can manage: @NSS@"
KCFG="$TMP/deploy-kubeconfig"
if [ "$DRY" = 1 ]; then printf 'dry-run\n' > "$KCFG"
else
  TOKEN=""
  for _ in $(seq 1 20); do
    TOKEN="$(kubectl -n @NS@ get secret pipelinepass-deployer-token -o jsonpath='{.data.token}' 2>/dev/null || true)"
    [ -n "$TOKEN" ] && break; sleep 1
  done
  [ -n "$TOKEN" ] || die "The cluster didn't issue a token for pipelinepass-deployer."
  CA="$(kubectl -n @NS@ get secret pipelinepass-deployer-token -o jsonpath='{.data.ca\.crt}')"
  TOKEN="$(printf '%s' "$TOKEN" | base64 -d 2>/dev/null || printf '%s' "$TOKEN" | base64 -D)"
  cat > "$KCFG" <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: cluster
    cluster:
      server: $SERVER
      certificate-authority-data: $CA
users:
  - name: pipelinepass-deployer
    user:
      token: $TOKEN
contexts:
  - name: deploy
    context:
      cluster: cluster
      user: pipelinepass-deployer
      namespace: @NS@
current-context: deploy
EOF
  KUBECONFIG="$KCFG" kubectl -n @NS@ auth can-i create deployments >/dev/null 2>&1 && ok "Deploy kubeconfig works" || die "The deploy kubeconfig was created but can't create deployments."
fi

#@if gitlab&builtin
step "Pull access to GitLab's registry for the cluster"
if [ "$DRY" = 1 ]; then would 'create a read-only deploy token\n'; PULL_USER=x; PULL_PASS=x; PULL_SERVER=registry.gitlab.com
else
  PULL_SERVER="$(printf '%s' "$GL_PROJECT" | sed -n 's/.*"container_registry_image_prefix":"\([^/"]*\).*/\1/p')"
  [ -n "$PULL_SERVER" ] || PULL_SERVER=registry.gitlab.com
  DT="$(glab api --method POST projects/:fullpath/deploy_tokens -f name="pipelinepass-pull-$(date +%s)" -f 'scopes[]=read_registry' 2>/dev/null || true)"
  PULL_USER="$(printf '%s' "$DT" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')"
  PULL_PASS="$(printf '%s' "$DT" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  if [ -n "$PULL_PASS" ]; then ok "Created a read-only deploy token ($PULL_USER)"
  else
    warn "Couldn't create a deploy token (you need the Maintainer role). Create one with read_registry scope:"
    warn "Settings → Repository → Deploy tokens. Then enter it here."
    ask PULL_USER "Deploy token username"; secret PULL_PASS "Deploy token"
  fi
fi
#@end
#@if github&builtin
step "Pull access to GitHub's registry (ghcr.io) for the cluster"
printf '  Create a token with only the read:packages scope: https://github.com/settings/tokens/new?scopes=read:packages&description=pipelinepass-pull\n'
PULL_SERVER=ghcr.io
PULL_USER="$(gh api user -q .login)"
secret PP_GHCR_TOKEN "Paste the read:packages token (leave empty if the package is public)"
PULL_PASS="${PP_GHCR_TOKEN:-}"
#@end
if [ -n "${PULL_PASS:-}" ]; then
  for ns in @NSS@; do
    if [ "$DRY" = 1 ]; then would 'create pull secret regcred in %s\n' "$ns"; continue; fi
    # Built from a file so the token never shows up in the process list.
    AUTH="$(printf '%s:%s' "$PULL_USER" "$PULL_PASS" | base64 | tr -d '\n')"
    printf '{"auths":{"%s":{"username":"%s","password":"%s","auth":"%s"}}}' "$(jesc "$PULL_SERVER")" "$(jesc "$PULL_USER")" "$(jesc "$PULL_PASS")" "$AUTH" > "$TMP/dockerconfig.json"
    kubectl -n "$ns" create secret generic regcred --type=kubernetes.io/dockerconfigjson \
      --from-file=.dockerconfigjson="$TMP/dockerconfig.json" --dry-run=client -o yaml > "$TMP/regcred.yaml"
    kubectl apply -f "$TMP/regcred.yaml" >/dev/null && ok "Pull secret regcred is in $ns"
  done
else
  warn "No pull token, so no regcred: fine for a public image, otherwise pods wait in ImagePullBackOff."
fi

#@if ingress
step "Web address with HTTPS"
# No --wait: on clusters without a cloud load balancer it would wait forever for an external IP.
run helm upgrade --install traefik traefik --repo https://traefik.github.io/charts --namespace traefik --create-namespace >/dev/null
ok "Traefik (the front door for web traffic) is installed"
run helm upgrade --install cert-manager cert-manager --repo https://charts.jetstack.io --namespace cert-manager --create-namespace --set crds.enabled=true --wait >/dev/null
ok "cert-manager (free HTTPS certificates) is installed"
ask PP_EMAIL "Email for Let's Encrypt certificate notices" "$(git config user.email 2>/dev/null || true)"
cat > "$TMP/issuer.yaml" <<EOF
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: $PP_EMAIL
    privateKeySecretRef:
      name: letsencrypt-prod
    solvers:
      - http01:
          ingress:
            ingressClassName: traefik
EOF
if [ "$DRY" = 1 ]; then run kubectl apply -f "$TMP/issuer.yaml"
else  # cert-manager's webhook can take a few seconds to accept requests after install
  for i in $(seq 1 12); do kubectl apply -f "$TMP/issuer.yaml" >/dev/null 2>&1 && break; [ "$i" = 12 ] && die "cert-manager didn't accept the certificate issuer."; sleep 5; done
fi
ok "Certificate issuer letsencrypt-prod is ready"
ADDR=""
if [ "$DRY" = 0 ]; then
  for _ in $(seq 1 "${PP_LB_TRIES:-36}"); do
    ADDR="$(kubectl -n traefik get service traefik -o jsonpath='{.status.loadBalancer.ingress[0].ip}{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)"
    [ -n "$ADDR" ] && break; sleep 5
  done
fi
for h in @HOSTS@; do
  if [ -z "$ADDR" ]; then todo "Point $h at Traefik's address once it has one: kubectl -n traefik get service traefik"
  elif command -v dig >/dev/null 2>&1 && grep -qxF "$ADDR" <<< "$(dig +short "$h")"; then ok "$h already points at $ADDR"
  else
    case "$ADDR" in *[a-z]*) todo "Add a DNS record where you bought your domain: $h  CNAME  $ADDR" ;;
                    *)      todo "Add a DNS record where you bought your domain: $h  A  $ADDR" ;; esac
  fi
done
#@end
#@if hpa
step "Autoscaling"
if kubectl top nodes >/dev/null 2>&1; then ok "metrics-server is running"
else
  run kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml >/dev/null
  ok "Installed metrics-server (the autoscaler reads CPU from it)"
fi
#@end
#@end

#@if ecs
# ------------------------------------------------------------------ 3. AWS
step "Your AWS account (ECS on Fargate)"
need aws "Install the AWS CLI v2: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" || die "The AWS CLI isn't signed in. Run: aws configure (or aws sso login), then run this again."
ask PP_AWS_REGION "AWS region" "$(aws configure get region 2>/dev/null || echo us-east-1)"
export AWS_REGION="$PP_AWS_REGION" AWS_DEFAULT_REGION="$PP_AWS_REGION"
confirm "Set up ECS in the AWS account $ACCOUNT, region $AWS_REGION?" || die "Pick another account with AWS_PROFILE=<name> ./pipelinepass-up.sh"
ECR="$ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com"
if aws ecr describe-repositories --repository-names @APP@ >/dev/null 2>&1; then ok "ECR repository @APP@ exists"
else run aws ecr create-repository --repository-name @APP@ --image-scanning-configuration scanOnPush=true >/dev/null && ok "Created the ECR repository @APP@"; fi
run aws logs create-log-group --log-group-name /ecs/@APP@ 2>/dev/null || true
ok "Log group /ecs/@APP@ is there (tasks fail to start without it)"
ROLE=@APP@-ecs-execution
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ecs-tasks.amazonaws.com"},"Action":"sts:AssumeRole"}]}' > "$TMP/trust.json"
  run aws iam create-role --role-name "$ROLE" --assume-role-policy-document "file://$TMP/trust.json" >/dev/null
fi
run aws iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
ok "Task execution role $ROLE (pulls the image, writes logs)"
[ "$DRY" = 1 ] || aws iam create-service-linked-role --aws-service-name ecs.amazonaws.com >/dev/null 2>&1 || true
run aws ecs create-cluster --cluster-name @APP@ >/dev/null
ok "ECS cluster @APP@"
URLS=()
if [ "$DRY" = 1 ]; then would 'create security groups, a load balancer and an ECS service for: @NAMES@\n'
else
  VPC="$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)"
  { [ -n "$VPC" ] && [ "$VPC" != None ]; } || die "$AWS_REGION has no default VPC. Create one (aws ec2 create-default-vpc) or pick another region."
  SUBNETS="$(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC" Name=default-for-az,Values=true --query 'Subnets[].SubnetId' --output text | tr -s '\t ' ',,')"
  [ -n "$SUBNETS" ] || die "The default VPC in $AWS_REGION has no default subnets."
  sg() {  # sg NAME DESCRIPTION: prints the security group's ID, creating it if needed
    local id; id="$(aws ec2 describe-security-groups --filters Name=vpc-id,Values="$VPC" Name=group-name,Values="$1" --query 'SecurityGroups[0].GroupId' --output text)"
    if [ -z "$id" ] || [ "$id" = None ]; then id="$(aws ec2 create-security-group --group-name "$1" --description "$2" --vpc-id "$VPC" --query GroupId --output text)"; fi
    printf '%s' "$id"
  }
  LBSG="$(sg @APP@-lb "PipelinePass: web traffic to @APP@")"
  TASKSG="$(sg @APP@-tasks "PipelinePass: load balancer to @APP@ tasks")"
  aws ec2 authorize-security-group-ingress --group-id "$LBSG" --protocol tcp --port 80 --cidr 0.0.0.0/0 >/dev/null 2>&1 || true
  aws ec2 authorize-security-group-ingress --group-id "$TASKSG" --protocol tcp --port @PORT@ --source-group "$LBSG" >/dev/null 2>&1 || true
  ok "Security groups: the internet reaches the load balancer, only the load balancer reaches the app"
  for n in @NAMES@; do
    lb="$(printf 'pp-%s' "$n" | cut -c1-32 | sed 's/-*$//')"
    LBARN="$(aws elbv2 describe-load-balancers --names "$lb" --query 'LoadBalancers[0].LoadBalancerArn' --output text 2>/dev/null || true)"
    if [ -z "$LBARN" ] || [ "$LBARN" = None ]; then
      # shellcheck disable=SC2086
      LBARN="$(aws elbv2 create-load-balancer --name "$lb" --type application --scheme internet-facing --security-groups "$LBSG" --subnets ${SUBNETS//,/ } --query 'LoadBalancers[0].LoadBalancerArn' --output text)"
    fi
    TG="$(aws elbv2 describe-target-groups --names "$lb" --query 'TargetGroups[0].TargetGroupArn' --output text 2>/dev/null || true)"
    if [ -z "$TG" ] || [ "$TG" = None ]; then
      TG="$(aws elbv2 create-target-group --name "$lb" --protocol HTTP --port @PORT@ --target-type ip --vpc-id "$VPC" --health-check-path / --matcher HttpCode=200-499 --query 'TargetGroups[0].TargetGroupArn' --output text)"
    fi
    if [ "$(aws elbv2 describe-listeners --load-balancer-arn "$LBARN" --query 'length(Listeners)' --output text)" = 0 ]; then
      aws elbv2 create-listener --load-balancer-arn "$LBARN" --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn="$TG" >/dev/null
    fi
    ok "Load balancer $lb"
    if [ "$(aws ecs describe-services --cluster @APP@ --services "$n" --query 'services[0].status' --output text 2>/dev/null)" = ACTIVE ]; then ok "ECS service $n exists"
    else
      sed -e "s#{{NAME}}#$n#g" -e "s#{{IMAGE}}#$ECR/@APP@:first-deploy#g" -e "s#{{ACCOUNT}}#$ACCOUNT#g" -e "s#{{REGION}}#$AWS_REGION#g" ecs/task-definition.json > "$TMP/td.json"
      TD="$(aws ecs register-task-definition --cli-input-json "file://$TMP/td.json" --query taskDefinition.taskDefinitionArn --output text)"
      aws ecs create-service --cluster @APP@ --service-name "$n" --task-definition "$TD" --desired-count 0 --launch-type FARGATE \
        --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$TASKSG],assignPublicIp=ENABLED}" \
        --load-balancers "targetGroupArn=$TG,containerName=app,containerPort=@PORT@" \
        --deployment-configuration "deploymentCircuitBreaker={enable=true,rollback=true},maximumPercent=200,minimumHealthyPercent=100" \
        --health-check-grace-period-seconds 60 >/dev/null
      ok "Created the ECS service $n (0 tasks until the first deploy, then 2)"
    fi
    URLS+=("$n: http://$(aws elbv2 describe-load-balancers --load-balancer-arns "$LBARN" --query 'LoadBalancers[0].DNSName' --output text)")
  done
fi
printf '%s' '{"Version":"2012-10-17","Statement":[
  {"Effect":"Allow","Action":"ecr:GetAuthorizationToken","Resource":"*"},
  {"Effect":"Allow","Action":["ecr:BatchCheckLayerAvailability","ecr:BatchGetImage","ecr:GetDownloadUrlForLayer","ecr:InitiateLayerUpload","ecr:UploadLayerPart","ecr:CompleteLayerUpload","ecr:PutImage","ecr:DescribeImages"],"Resource":"arn:aws:ecr:REGION:ACCOUNT:repository/@APP@"},
  {"Effect":"Allow","Action":["ecs:RegisterTaskDefinition","ecs:DescribeTaskDefinition"],"Resource":"*"},
  {"Effect":"Allow","Action":["ecs:UpdateService","ecs:DescribeServices"],"Resource":"arn:aws:ecs:REGION:ACCOUNT:service/@APP@/*"},
  {"Effect":"Allow","Action":"iam:PassRole","Resource":"arn:aws:iam::ACCOUNT:role/@APP@-ecs-execution"}
]}' | sed -e "s/REGION/$AWS_REGION/g" -e "s/ACCOUNT/$ACCOUNT/g" > "$TMP/policy.json"
#@if oidc
# GitHub Actions logs in with OIDC: a short-lived token from GitHub, traded for credentials that expire
# within the hour. No access key exists, so none can leak, and nothing goes through PipelinePass.
OIDC_ARN="arn:aws:iam::$ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
if aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" >/dev/null 2>&1; then
  run aws iam add-client-id-to-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" --client-id sts.amazonaws.com
  ok "GitHub's identity provider (token.actions.githubusercontent.com) is already in this account"
else
  # Older AWS CLIs still ask for a thumbprint; AWS ignores it for GitHub and checks the certificate itself.
  run aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com >/dev/null 2>&1 \
    || run aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1 >/dev/null
  ok "Added GitHub's identity provider (token.actions.githubusercontent.com)"
fi
# Only tokens for this repository: the build (pushes to @BRANCH@) and the deploy jobs (their environments).
SUBS="\"repo:$REPO:ref:refs/heads/@BRANCH@\""
for e in @GHENVS@; do SUBS="$SUBS,\"repo:$REPO:environment:$e\""; done
printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"%s"},"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{"token.actions.githubusercontent.com:aud":"sts.amazonaws.com","token.actions.githubusercontent.com:sub":[%s]}}}]}\n' "$OIDC_ARN" "$SUBS" > "$TMP/gh-trust.json"
DR=pipelinepass-@APP@-deploy
if aws iam get-role --role-name "$DR" >/dev/null 2>&1; then run aws iam update-assume-role-policy --role-name "$DR" --policy-document "file://$TMP/gh-trust.json"
else run aws iam create-role --role-name "$DR" --assume-role-policy-document "file://$TMP/gh-trust.json" --description "PipelinePass: GitHub Actions deploys of @APP@" >/dev/null; fi
run aws iam put-role-policy --role-name "$DR" --policy-name pipelinepass-deploy --policy-document "file://$TMP/policy.json"
ok "Deploy role $DR: only GitHub Actions runs of $REPO can use it, and it can only push @APP@ images and update its services"
PV_AWS_ROLE_ARN="arn:aws:iam::$ACCOUNT:role/$DR"
# Setups from before OIDC had an IAM user with an access key: remove it, so nothing long-lived is left.
DU=pipelinepass-@APP@
if [ "$DRY" = 0 ] && aws iam get-user --user-name "$DU" >/dev/null 2>&1; then
  for k in $(aws iam list-access-keys --user-name "$DU" --query 'AccessKeyMetadata[].AccessKeyId' --output text); do aws iam delete-access-key --user-name "$DU" --access-key-id "$k"; done
  aws iam delete-user-policy --user-name "$DU" --policy-name pipelinepass-deploy 2>/dev/null || true
  if aws iam delete-user --user-name "$DU" 2>/dev/null; then ok "Removed the old deploy user $DU and its access keys (not needed with OIDC)"
  else ok "Removed the access keys of the old deploy user $DU"; todo "Delete the IAM user $DU when you no longer need it (it has no keys left)."; fi
fi
#@end
#@if !oidc
DU=pipelinepass-@APP@
aws iam get-user --user-name "$DU" >/dev/null 2>&1 || run aws iam create-user --user-name "$DU" >/dev/null
run aws iam put-user-policy --user-name "$DU" --policy-name pipelinepass-deploy --policy-document "file://$TMP/policy.json"
if [ "$DRY" = 1 ]; then PV_AWS_ACCESS_KEY_ID=x; PV_AWS_SECRET_ACCESS_KEY=x
else
  # A fresh key on every run: the user exists only for this pipeline, so older keys are removed.
  for k in $(aws iam list-access-keys --user-name "$DU" --query 'AccessKeyMetadata[].AccessKeyId' --output text); do aws iam delete-access-key --user-name "$DU" --access-key-id "$k"; done
  aws iam create-access-key --user-name "$DU" --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text > "$TMP/awskey"
  read -r PV_AWS_ACCESS_KEY_ID PV_AWS_SECRET_ACCESS_KEY < "$TMP/awskey"
fi
ok "Deploy user $DU can push @APP@ images and update its services, nothing else"
#@end
PV_AWS_REGION="$AWS_REGION"; PV_ECR_REGISTRY="$ECR"
PP_REGISTRY="$ECR"; PP_REGISTRY_IMAGE="$ECR/@APP@"
#@end
#@if cloudrun
# ------------------------------------------------------------------ 3. Google Cloud
step "Your Google Cloud project (Cloud Run)"
need gcloud "Install the Google Cloud CLI: https://cloud.google.com/sdk/docs/install, then run: gcloud auth login"
[ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ] || die "Sign in first: gcloud auth login"
ask PP_GCP_PROJECT "Google Cloud project ID" "$(gcloud config get-value project 2>/dev/null || true)"
[ -n "$PP_GCP_PROJECT" ] || die "A project ID is needed."
ask PP_GCP_REGION "Region" "us-central1"
confirm "Set up Cloud Run in the project $PP_GCP_PROJECT ($PP_GCP_REGION)?" || die "Run again with PP_GCP_PROJECT=<project>."
GC=(--project "$PP_GCP_PROJECT" --quiet)
run gcloud services enable run.googleapis.com artifactregistry.googleapis.com iam.googleapis.com "${GC[@]}" >/dev/null
ok "Cloud Run and Artifact Registry are on"
if gcloud artifacts repositories describe @APP@ --location "$PP_GCP_REGION" "${GC[@]}" >/dev/null 2>&1; then ok "Artifact Registry repository @APP@ exists"
else run gcloud artifacts repositories create @APP@ --repository-format=docker --location "$PP_GCP_REGION" "${GC[@]}" >/dev/null && ok "Created the Artifact Registry repository @APP@"; fi
SA="@GCPSA@@$PP_GCP_PROJECT.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA" "${GC[@]}" >/dev/null 2>&1 || run gcloud iam service-accounts create @GCPSA@ --display-name "PipelinePass deploys for @APP@" "${GC[@]}" >/dev/null
run gcloud projects add-iam-policy-binding "$PP_GCP_PROJECT" --member "serviceAccount:$SA" --role roles/run.admin --condition=None --quiet >/dev/null
run gcloud artifacts repositories add-iam-policy-binding @APP@ --location "$PP_GCP_REGION" --member "serviceAccount:$SA" --role roles/artifactregistry.writer "${GC[@]}" >/dev/null
NUM="$(gcloud projects describe "$PP_GCP_PROJECT" --format='value(projectNumber)' 2>/dev/null || true)"
run gcloud iam service-accounts add-iam-policy-binding "$NUM-compute@developer.gserviceaccount.com" --member "serviceAccount:$SA" --role roles/iam.serviceAccountUser "${GC[@]}" >/dev/null \
  || todo "Let $SA act as the Cloud Run runtime account: grant it Service Account User on $NUM-compute@developer.gserviceaccount.com (or the account your service runs as)."
ok "Service account @GCPSA@ can deploy @APP@ to Cloud Run"
#@if oidc
# GitHub Actions logs in with OIDC (Workload Identity Federation): a short-lived token from GitHub, traded
# for credentials that expire within the hour. No key exists, so none can leak, and nothing goes through PipelinePass.
run gcloud services enable iamcredentials.googleapis.com sts.googleapis.com "${GC[@]}" >/dev/null
POOL=@GCPPOOL@ PROV=@GCPPROV@
gcloud iam workload-identity-pools describe "$POOL" --location global "${GC[@]}" >/dev/null 2>&1 \
  || run gcloud iam workload-identity-pools create "$POOL" --location global --display-name "PipelinePass (GitHub Actions)" "${GC[@]}" >/dev/null
# Only tokens from this repository, on pushes to @BRANCH@.
COND="assertion.repository == '$REPO' && assertion.ref == 'refs/heads/@BRANCH@'"
MAP="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref"
if gcloud iam workload-identity-pools providers describe "$PROV" --workload-identity-pool "$POOL" --location global "${GC[@]}" >/dev/null 2>&1; then
  run gcloud iam workload-identity-pools providers update-oidc "$PROV" --workload-identity-pool "$POOL" --location global --attribute-mapping "$MAP" --attribute-condition "$COND" "${GC[@]}" >/dev/null
else
  run gcloud iam workload-identity-pools providers create-oidc "$PROV" --workload-identity-pool "$POOL" --location global \
    --issuer-uri https://token.actions.githubusercontent.com --attribute-mapping "$MAP" --attribute-condition "$COND" \
    --display-name "$(printf 'GitHub %s' "$REPO" | cut -c1-32)" "${GC[@]}" >/dev/null
fi
run gcloud iam service-accounts add-iam-policy-binding "$SA" --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/$POOL/attribute.repository/$REPO" "${GC[@]}" >/dev/null
ok "Only GitHub Actions runs of $REPO on @BRANCH@ can use @GCPSA@"
PV_GCP_WIF_PROVIDER="projects/$NUM/locations/global/workloadIdentityPools/$POOL/providers/$PROV"; PV_GCP_SERVICE_ACCOUNT="$SA"
# Setups from before OIDC created a key for the account: remove it, so nothing long-lived is left.
if [ "$DRY" = 0 ]; then
  for k in $(gcloud iam service-accounts keys list --iam-account "$SA" --managed-by=user --format='value(name)' "${GC[@]}" 2>/dev/null); do
    gcloud iam service-accounts keys delete "${k##*/}" --iam-account "$SA" "${GC[@]}" >/dev/null 2>&1 && ok "Removed an old key of @GCPSA@ (not needed with OIDC)"
  done
fi
#@end
#@if !oidc
if [ "$DRY" = 1 ]; then PV_GCP_SA_KEY_B64=x
else
  # A fresh key on every run: the account exists only for this pipeline, so older keys are removed.
  for k in $(gcloud iam service-accounts keys list --iam-account "$SA" --managed-by=user --format='value(name)' "${GC[@]}" 2>/dev/null); do
    gcloud iam service-accounts keys delete "${k##*/}" --iam-account "$SA" "${GC[@]}" >/dev/null 2>&1 || true
  done
  gcloud iam service-accounts keys create "$TMP/gcp-key.json" --iam-account "$SA" "${GC[@]}" >/dev/null 2>&1 \
    || die "Google Cloud refused to create a key for $SA. If your organization blocks service account keys, use Workload Identity Federation instead."
  PV_GCP_SA_KEY_B64="$(base64 < "$TMP/gcp-key.json" | tr -d '\n')"
  ok "Created a key for @GCPSA@"
fi
#@end
PV_GCP_PROJECT="$PP_GCP_PROJECT"; PV_GCP_REGION="$PP_GCP_REGION"
PP_REGISTRY="$PP_GCP_REGION-docker.pkg.dev"; PP_REGISTRY_IMAGE="$PP_REGISTRY/$PP_GCP_PROJECT/@APP@/@APP@"
#@end
#@if fly
# ------------------------------------------------------------------ 3. Fly.io
step "Fly.io"
FLY="$(command -v flyctl || command -v fly || true)"
[ -n "$FLY" ] || die "Install flyctl: https://fly.io/docs/flyctl/install/, then run: flyctl auth login"
"$FLY" auth whoami >/dev/null 2>&1 || die "Sign in first: flyctl auth login"
ask PP_FLY_ORG "Fly.io organization" "personal"
"$FLY" apps list --json > "$TMP/flyapps" 2>/dev/null || die "flyctl couldn't list your apps."
for app in @NAMES@; do
  if grep -q "\"$app\"" "$TMP/flyapps"; then ok "Fly app $app exists"
  else
    run "$FLY" apps create "$app" --org "$PP_FLY_ORG" >/dev/null || die "Fly.io couldn't create the app $app. App names are global: if it's taken, pick another app name on pipelinepass.com."
    ok "Created the Fly app $app"
  fi
done
ask PP_FLY_REGION "Region for new machines (iad, ord, fra, lhr, syd, ...)" "$(sed -n 's/^primary_region = "\([a-z]*\)".*/\1/p' "${PP_FILES_DIR:-.}/fly.toml")"
if [ "$DRY" = 0 ]; then sed "s/^primary_region = \"[a-z]*\"/primary_region = \"$PP_FLY_REGION\"/" fly.toml > "$TMP/fly.toml" && cat "$TMP/fly.toml" > fly.toml; fi
ok "fly.toml starts machines in $PP_FLY_REGION"
if [ "$DRY" = 1 ]; then PV_FLY_API_TOKEN=x
#@if staging
# One token for both apps: a deploy token covers a single app, so this is an organization token.
else PV_FLY_API_TOKEN="$("$FLY" tokens create org --org "$PP_FLY_ORG" --name "pipelinepass @APP@" --expiry 8760h)" || die "Couldn't create a Fly.io token."
#@end
#@if !staging
else PV_FLY_API_TOKEN="$("$FLY" tokens create deploy --app @APP@ --name pipelinepass --expiry 8760h)" || die "Couldn't create a Fly.io deploy token."
#@end
fi
ok "Fly.io token for CI, valid for a year"
#@if gitlab
# GitLab can't mask the token as it is (it has spaces and commas): save it as base64url without padding.
PV_FLY_API_TOKEN_B64="$(printf '%s' "$PV_FLY_API_TOKEN" | base64 | tr -d '\n=' | tr '/+' '_-')"
#@end
PP_REGISTRY=registry.fly.io; PP_REGISTRY_IMAGE=registry.fly.io/@APP@
#@end
#@if render
# ------------------------------------------------------------------ 3. Render
step "Render"
need curl "Install curl."
printf '  Create an API key: https://dashboard.render.com/u/settings#api-keys\n'
secret PP_RENDER_API_KEY "Render API key"
[ -n "$PP_RENDER_API_KEY" ] || die "A Render API key is needed."
printf 'header = "Authorization: Bearer %s"\n' "$PP_RENDER_API_KEY" > "$TMP/render"
for p in @ENVS@; do
  app="${p%%:*}"; var="${p#*:}RENDER_SERVICE_ID"
  if [ "$DRY" = 1 ]; then printf -v "PV_$var" '%s' srv-dry; would 'look up the Render service %s\n' "$app"; continue; fi
  code="$(curl -sS -K "$TMP/render" -H 'Accept: application/json' -o "$TMP/resp" -w '%{http_code}' "https://api.render.com/v1/services?name=$app&limit=20")"
  case "$code" in 2*) ;; 401|403) die "Render rejected the API key (HTTP $code)." ;; *) die "Render answered HTTP $code." ;; esac
  id="$(grep -o '"id": *"srv-[^"]*"' "$TMP/resp" | head -n 1 | sed 's/.*"\(srv-[^"]*\)"$/\1/' || true)"
  printf -v "PV_$var" '%s' "$id"
  if [ -n "$id" ]; then ok "Render service $app is $id"
  else todo "Create the Render web service $app: dashboard.render.com → New → Web Service → Existing image, port @PORT@. Then run this again to save its ID."; fi
done
todo "If your image is private, give Render a registry credential (Render → Settings → Registry credentials) and pick it on each service."
PV_RENDER_API_KEY="$PP_RENDER_API_KEY"
#@end
#@if ssh
# ------------------------------------------------------------------ 3. VM
step "Your VM"
need ssh "Install an OpenSSH client."
need ssh-keygen "Install an OpenSSH client."
for p in @ENVS@; do
  var="${p#*:}SSH_TARGET"
  ask "PP_$var" "SSH login for ${p%%:*} (user@host)"
  t="PP_$var"; t="${!t}"
  case "$t" in ?*@?*) ;; *) die "Give the VM as user@host, like deploy@203.0.113.10." ;; esac
  printf -v "PV_$var" '%s' "$t"
done
KEY="$TMP/deploy_key"
ssh-keygen -q -t ed25519 -N "" -C "pipelinepass-@APP@" -f "$KEY"
: > "$TMP/known_hosts"
for p in @ENVS@; do
  v="PV_${p#*:}SSH_TARGET"; t="${!v}"
  if [ "$DRY" = 1 ]; then would 'add a deploy key to %s and check Docker there\n' "$t"; continue; fi
  # Your own SSH login (and your known_hosts) is used once, to install the deploy key. Older PipelinePass keys for @APP@ are replaced.
  ssh -o ConnectTimeout=15 "$t" 'umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; { grep -v " pipelinepass-@APP@$" ~/.ssh/authorized_keys || true; cat; } > ~/.ssh/authorized_keys.pp && mv ~/.ssh/authorized_keys.pp ~/.ssh/authorized_keys' < "$KEY.pub" \
    || die "Couldn't sign in to $t with your own SSH login. Check that ssh $t works."
  ok "Deploy key added for $t"
  # Right after your verified login, the deploy key's first connection records the host key that CI pins.
  : > "$TMP/kh"
  ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile="$TMP/kh" -o StrictHostKeyChecking=accept-new "$t" true \
    || die "The deploy key doesn't work on $t (is public key login allowed?)."
  cat "$TMP/kh" >> "$TMP/known_hosts"
  if ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile="$TMP/kh" "$t" 'docker info >/dev/null 2>&1 && docker compose version >/dev/null 2>&1'; then ok "Docker and Compose work on $t"
  else todo "Install Docker with Compose on $t and let its user run docker: curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker \$USER"; fi
done
PV_SSH_KEY_B64="$(base64 < "$KEY" | tr -d '\n')"
PV_SSH_KNOWN_HOSTS_B64="$(base64 < "$TMP/known_hosts" | tr -d '\n')"
#@if ingress
for h in @HOSTS@; do todo "Point $h at its VM with an A record, and open ports 80 and 443. Caddy gets the HTTPS certificate on the first deploy."; done
#@end
#@if !ingress
todo "Open port 80 on the VM: the app answers on http://<your VM>/."
#@end
#@end
# ------------------------------------------------------------------ 4. CI
step "Connecting @CINAME@"
#@if github
ok "Repository $REPO"
DEF="$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null || true)"
if [ -n "$DEF" ] && [ "$DEF" != "@BRANCH@" ]; then todo "Your default branch is $DEF but the pipeline deploys from @BRANCH@. Rename it, or change the branch on pipelinepass.com."; else ok "Deploys run on pushes to @BRANCH@"; fi
ghsecret() { if [ "$DRY" = 1 ]; then would 'set secret %s\n' "$1"; PP_SIM=1; else printf '%s' "$2" | gh secret set "$1" >/dev/null; fi; ok "Secret $1 saved"; }
ghvar() { run gh variable set "$1" --body "$2" >/dev/null; ok "Variable $1 = $2"; }
#@if generic
ghvar REGISTRY "$PP_REGISTRY"
ghvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE"
ghsecret REGISTRY_USER "$PP_REGISTRY_USER"
ghsecret REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD"
#@end
#@if builtin
ok "Images go to ghcr.io with the built-in GITHUB_TOKEN, nothing to add"
#@end
#@if helm
ghsecret KUBECONFIG_B64 "$(base64 < "$KCFG" | tr -d '\n')"
#@end
#@if platform
for k in @PSECRETS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then ghsecret "$k" "${!v}"; fi; done
for k in @PVARS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then ghvar "$k" "${!v}"; fi; done
#@end
#@if oidc
for k in @OLDSECRETS@; do
  if [ "$DRY" = 0 ] && gh secret list --json name -q '.[].name' 2>/dev/null | grep -x "$k" >/dev/null; then gh secret delete "$k" >/dev/null && ok "Removed the old secret $k (not needed with OIDC)"; fi
done
REVIEW=""
#@end
#@if staging
# Production approval: add you as a required reviewer. Whether it worked is checked further down.
REVIEW_ERR=""
if [ "$DRY" = 1 ]; then would 'require your approval on the production environment\n'
else
  UID_="$(gh api user -q .id)"
  if REVIEW_ERR="$(printf '{"reviewers":[{"type":"User","id":%s}]}' "$UID_" | gh api -X PUT "repos/$REPO/environments/production" --input - 2>&1 >/dev/null)"; then
#@if oidc
    REVIEW=",\"reviewers\":[{\"type\":\"User\",\"id\":$UID_}]"
#@end
    :
  fi
fi
#@end
#@if oidc
# The cloud trusts the deploy jobs by environment name, so only @BRANCH@ may deploy to those environments.
for e in @GHENVS@; do
  if [ "$DRY" = 1 ]; then would 'let only @BRANCH@ deploy to the %s environment\n' "$e"; continue; fi
  R=""; [ "$e" = production ] && R="$REVIEW"
  if printf '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}%s}' "$R" | gh api -X PUT "repos/$REPO/environments/$e" --input - >/dev/null 2>&1 \
    && { gh api "repos/$REPO/environments/$e/deployment-branch-policies" -q '.branch_policies[].name' 2>/dev/null | grep -x '@BRANCH@' >/dev/null \
      || gh api -X POST "repos/$REPO/environments/$e/deployment-branch-policies" -f name='@BRANCH@' -f type=branch >/dev/null 2>&1; }; then
    ok "Only @BRANCH@ can deploy to the $e environment"
  else todo "Limit the $e environment to the @BRANCH@ branch: Settings → Environments → $e → Deployment branches (private repositories need GitHub Pro or Team). Until then, a workflow pushed to another branch of your repository could deploy."; fi
done
#@end
#@if staging
# You chose approval before production. Read the rule back from GitHub: setup only says so once it is really there.
# If it isn't, production stays blocked (the workflow's production job checks the same rule and stops) until you
# add a reviewer, or explicitly agree to deploy production without approval.
if [ "$DRY" = 1 ]; then would 'check on GitHub that production requires approval, and stop production if it does not\n'
else
  n="$(gh api "repos/$REPO/environments/production" --jq '[.protection_rules[]? | select(.type == "required_reviewers")] | length' 2>/dev/null || true)"
  if [ "${n:-0}" -gt 0 ] 2>/dev/null; then
    ok "Production waits for your approval after staging (checked on GitHub)"
    if gh variable list --json name -q '.[].name' 2>/dev/null | grep -x PRODUCTION_WITHOUT_APPROVAL >/dev/null; then
      gh variable delete PRODUCTION_WITHOUT_APPROVAL >/dev/null && ok "Removed PRODUCTION_WITHOUT_APPROVAL: approval is in place"
    fi
  else
    PROD_BLOCKED=1
    printf '\n  %s✗ Production approval could not be turned on.%s\n' "$R" "$N"
    printf '    GitHub did not accept a required reviewer for the production environment.\n'
    [ -n "$REVIEW_ERR" ] && printf '    GitHub said: %s\n' "$(printf '%s' "$REVIEW_ERR" | tr '\n' ' ' | cut -c1-300)"
    printf '    Required reviewers need a public repository, or GitHub Pro, Team or Enterprise for a private one.\n'
    printf '    Staging is set up as normal. Production is blocked: its job stops before deploying until this is fixed.\n\n'
    a="${PP_PRODUCTION_WITHOUT_APPROVAL:-}"
    if [ -z "$a" ]; then
      printf '  To deploy production right after staging %swithout anyone approving%s, type: deploy without approval\n' "$B" "$N" >&2
      printf '  Anything else keeps production blocked: ' >&2
      IFS= read -r a <"$TTY" || true
    fi
    if [ "$a" = "deploy without approval" ] || [ "$a" = 1 ]; then
      gh variable set PRODUCTION_WITHOUT_APPROVAL --body true >/dev/null
      warn "Production will deploy right after staging, without approval, as you chose. Delete the repository variable PRODUCTION_WITHOUT_APPROVAL to block it again."
    else
      if gh variable list --json name -q '.[].name' 2>/dev/null | grep -x PRODUCTION_WITHOUT_APPROVAL >/dev/null; then gh variable delete PRODUCTION_WITHOUT_APPROVAL >/dev/null; fi
      todo "Production is blocked until it requires approval: add yourself under Settings → Environments → production → Required reviewers, then re-run the production job. Or run this again and type \"deploy without approval\" to deploy production without it."
    fi
  fi
fi
#@end
#@end
#@if gitlab
case "$GL_PROJECT" in *'"web_url":"https://gitlab.com/'*) ok "GitLab.com runners can build images, nothing to change" ;;
  *) todo "Self-hosted GitLab: the runner must allow Docker-in-Docker (privileged = true under [runners.docker] in config.toml)." ;; esac
glvar() {  # glvar KEY VALUE [flags]: replaces the variable, value goes through stdin
  local k="$1" v="$2"; shift 2
  if [ "$DRY" = 1 ]; then would 'set CI/CD variable %s\n' "$k"; return; fi
  glab variable delete "$k" >/dev/null 2>&1 || true
  printf '%s' "$v" > "$TMP/val"
  glab variable set "$k" "$@" < "$TMP/val" >/dev/null 2>&1 || {
    [ "${1:-}" = "--masked" ] && shift && glab variable set "$k" "$@" < "$TMP/val" >/dev/null && warn "$k couldn't be masked (too short or has special characters), saved unmasked" && return
    die "Couldn't save the CI/CD variable $k. You need the Maintainer role."; }
  ok "CI/CD variable $k saved"
}
#@if builtin
run glab api --method PUT projects/:fullpath -f container_registry_access_level=enabled >/dev/null
ok "Container registry is switched on"
#@end
#@if generic
glvar REGISTRY "$PP_REGISTRY"
glvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE"
glvar REGISTRY_USER "$PP_REGISTRY_USER"
glvar REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD" --masked
#@end
#@if helm
glvar KUBECONFIG "$(cat "$KCFG")" --type file
#@end
#@if platform
for k in @PSECRETS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then glvar "$k" "${!v}" --masked; fi; done
#@if fly
# Setups before FLY_API_TOKEN_B64 saved the token unmasked: remove it.
if [ "$DRY" = 0 ] && glab variable get FLY_API_TOKEN >/dev/null 2>&1; then glab variable delete FLY_API_TOKEN >/dev/null && ok "Removed the old unmasked FLY_API_TOKEN variable"; fi
#@end
for k in @PVARS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then glvar "$k" "${!v}"; fi; done
#@end
#@if staging
ok "Production is a manual job: press ▶ on deploy_production after checking staging"
#@end
#@end
#@if bitbucket
REMOTE="$(git remote get-url origin 2>/dev/null || true)"
PP_BB_REPO="${PP_BB_REPO:-$(printf '%s' "$REMOTE" | sed -n 's#.*bitbucket.org[:/]\([^/]*/[^/]*\)$#\1#p' | sed 's/\.git$//')}"
ask PP_BB_REPO "Bitbucket workspace/repository (like acme/my-app)"
case "$PP_BB_REPO" in */*) ok "Repository $PP_BB_REPO" ;; *) die "Give the repository as workspace/repository." ;; esac
printf '  Create an API token with Pipelines and Repository write scopes: https://id.atlassian.com/manage-profile/security/api-tokens\n'
ask PP_BB_USER "Your Atlassian account email (or Bitbucket username for an app password)"
secret PP_BB_TOKEN "API token (or app password)"
printf 'user = "%s:%s"\n' "$PP_BB_USER" "$PP_BB_TOKEN" > "$TMP/curlrc"
BBR="https://api.bitbucket.org/2.0/repositories/$PP_BB_REPO"
bb() { curl -sS -K "$TMP/curlrc" -H 'Content-Type: application/json' -o "$TMP/resp" -w '%{http_code}' "$@"; }
bbvar() {  # bbvar KEY VALUE secured(true|false)
  if [ "$DRY" = 1 ]; then would 'set repository variable %s\n' "$1"; return; fi
  printf '{"key":"%s","value":"%s","secured":%s}' "$1" "$(jesc "$2")" "$3" > "$TMP/body"
  local code; code="$(bb -X POST "$BBR/pipelines_config/variables/" -d @"$TMP/body")"
  if [ "$code" = 409 ] || grep -q 'already exists' "$TMP/resp" 2>/dev/null; then
    bb "$BBR/pipelines_config/variables/?pagelen=100" >/dev/null
    local uuid; uuid="$(python3 -c 'import json,sys; print(next((v["uuid"] for v in json.load(open(sys.argv[1]))["values"] if v["key"]==sys.argv[2]), ""))' "$TMP/resp" "$1" 2>/dev/null || true)"
    [ -n "$uuid" ] && code="$(bb -X PUT "$BBR/pipelines_config/variables/$uuid" -d @"$TMP/body")"
  fi
  case "$code" in 2*) ok "Repository variable $1 saved" ;; *) die "Bitbucket refused to save $1 (HTTP $code). Check the token's scopes." ;; esac
}
if [ "$DRY" = 1 ]; then would 'enable Pipelines\n'
else
  code="$(bb -X PUT "$BBR/pipelines_config" -d '{"enabled":true}')"
  case "$code" in 2*) ok "Pipelines are enabled" ;; 401|403) die "Bitbucket rejected the token (HTTP $code)." ;; *) die "Couldn't enable Pipelines (HTTP $code)." ;; esac
fi
#@if generic
bbvar REGISTRY "$PP_REGISTRY" false
bbvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE" false
bbvar REGISTRY_USER "$PP_REGISTRY_USER" false
bbvar REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD" true
#@end
#@if helm
bbvar KUBECONFIG_B64 "$(base64 < "$KCFG" | tr -d '\n')" true
#@end
#@if platform
for k in @PSECRETS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then bbvar "$k" "${!v}" true; fi; done
for k in @PVARS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then bbvar "$k" "${!v}" false; fi; done
#@end
#@if staging
ok "Production is a manual step: press Deploy after checking staging"
#@end
#@end
#@if jenkins
need curl "Install curl."
need java "The Jenkins CLI needs Java 17+ on this computer."
ask PP_JENKINS_URL "Jenkins address (like https://jenkins.example.com)"
PP_JENKINS_URL="${PP_JENKINS_URL%/}"
ask PP_JENKINS_USER "Your Jenkins username"
printf '  Make an API token in Jenkins: your name (top right) → Security → API Token → Add new token\n'
secret PP_JENKINS_TOKEN "Jenkins API token"
printf '%s:%s' "$PP_JENKINS_USER" "$PP_JENKINS_TOKEN" > "$TMP/auth"
curl -fsSL "$PP_JENKINS_URL/jnlpJars/jenkins-cli.jar" -o "$TMP/cli.jar" || die "Couldn't reach $PP_JENKINS_URL from this computer."
jcli() { java -jar "$TMP/cli.jar" -s "$PP_JENKINS_URL" -auth @"$TMP/auth" "$@"; }
jcli who-am-i >/dev/null 2>&1 || die "Jenkins didn't accept that username and token."
ok "Connected to $PP_JENKINS_URL"
xesc() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; s="${s//\"/&quot;}"; printf '%s' "$s"; }
jcred() {  # jcred ID FILE: creates or updates a global credential
  if [ "$DRY" = 1 ]; then would 'save credential %s\n' "$1"; return; fi
  jcli create-credentials-by-xml system::system::jenkins _ < "$2" >/dev/null 2>&1 \
    || jcli update-credentials-by-xml system::system::jenkins _ "$1" < "$2" >/dev/null 2>&1 \
    || die "Couldn't save the credential $1. Your Jenkins user needs Credentials/Create rights."
  ok "Credential $1 saved"
}
#@if generic
cat > "$TMP/reg.xml" <<EOF
<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>registry-creds</id>
  <description>PipelinePass: push to $(xesc "$PP_REGISTRY")</description>
  <username>$(xesc "$PP_REGISTRY_USER")</username>
  <password>$(xesc "$PP_REGISTRY_PASSWORD")</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
EOF
jcred registry-creds "$TMP/reg.xml"
#@end
#@if helm
cat > "$TMP/kube.xml" <<EOF
<org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>kubeconfig</id>
  <description>PipelinePass: deploy account for @NSS@</description>
  <fileName>kubeconfig</fileName>
  <secretBytes>$(base64 < "$KCFG" | tr -d '\n')</secretBytes>
</org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl>
EOF
jcred kubeconfig "$TMP/kube.xml"
#@end
#@if ecs
cat > "$TMP/aws.xml" <<EOF
<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>aws-deploy</id>
  <description>PipelinePass: AWS deploy user for @APP@</description>
  <username>$(xesc "$PV_AWS_ACCESS_KEY_ID")</username>
  <password>$(xesc "$PV_AWS_SECRET_ACCESS_KEY")</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
EOF
jcred aws-deploy "$TMP/aws.xml"
#@end
#@if platform&!ecs
v="PV_@JSECRET@"
cat > "$TMP/str.xml" <<EOF
<org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>@JCRED@</id>
  <description>PipelinePass: @JSECRET@ for @APP@</description>
  <secret>$(xesc "${!v}")</secret>
</org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
EOF
jcred @JCRED@ "$TMP/str.xml"
#@end
jset() {  # jset KEY VALUE: sets KEY = '...' in the Jenkinsfile's environment block
  if [ "$DRY" = 1 ]; then would 'set %s in Jenkinsfile\n' "$1"; return; fi
  pp_track Jenkinsfile
  sed "s#^\(    $1 *= \)'[^']*'#\1'$2'#" Jenkinsfile > "$TMP/Jenkinsfile" && cat "$TMP/Jenkinsfile" > Jenkinsfile
  pp_written Jenkinsfile
}
jset REGISTRY "$PP_REGISTRY"
jset IMAGE "$PP_REGISTRY_IMAGE"
#@if platform
for k in @JVARS@; do v="PV_$k"; if [ -n "${!v:-}" ]; then jset "$k" "${!v}"; fi; done
#@end
ok "Jenkinsfile pushes to $PP_REGISTRY_IMAGE"
PP_GIT_URL="${PP_GIT_URL:-$(git remote get-url origin 2>/dev/null || true)}"
ask PP_GIT_URL "Git URL Jenkins should clone"
[ -n "$PP_GIT_URL" ] || die "Jenkins needs the repository's git URL."
GIT_URL="$PP_GIT_URL"
ask PP_JENKINS_GIT_CRED "Jenkins credential ID for cloning (leave empty for a public repo)" ""
cat > "$TMP/job.xml" <<EOF
<org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject plugin="workflow-multibranch">
  <description>@APP@, set up by PipelinePass</description>
  <sources class="jenkins.branch.MultiBranchProject\$BranchSourceList">
    <data>
      <jenkins.branch.BranchSource>
        <source class="jenkins.plugins.git.GitSCMSource">
          <id>pipelinepass-@APP@</id>
          <remote>$(xesc "$GIT_URL")</remote>
          <credentialsId>$(xesc "$PP_JENKINS_GIT_CRED")</credentialsId>
          <traits><jenkins.plugins.git.traits.BranchDiscoveryTrait/></traits>
        </source>
      </jenkins.branch.BranchSource>
    </data>
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </sources>
  <factory class="org.jenkinsci.plugins.workflow.multibranch.WorkflowBranchProjectFactory">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
    <@SP@>Jenkinsfile</@SP@>
  </factory>
</org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject>
EOF
if [ "$DRY" = 1 ]; then would 'create the Multibranch Pipeline job @APP@\n'
elif jcli get-job "@APP@" >/dev/null 2>&1; then jcli update-job "@APP@" < "$TMP/job.xml" >/dev/null && ok "Updated the Multibranch Pipeline job @APP@"
else jcli create-job "@APP@" < "$TMP/job.xml" >/dev/null && ok "Created the Multibranch Pipeline job @APP@"; fi
todo "Check that the Jenkins agent has Docker@JKHELM@ (docker version@JKHELMCMD@ in a test job)."
#@end

# ------------------------------------------------------------------ 5. ship it
FILES=(@FILES@)
# What goes in the commit: PipelinePass's files, a package-lock.json it may have created, and of requirements.txt
# only the line it adds. The commit is built in a separate index, so your working files and anything you have
# staged stay exactly as they are, and a change of yours in requirements.txt is never committed for you.
# A dependency file the build needs but git doesn't have (package-lock.json, requirements.txt) is yours unless this
# run created it: it goes in only if you say so, and one git ignores is reported, since CI can't build without it.
PP_PATHS=(); PP_REQ=0; PP_ASKDEP=()
PP_DEP=""
#@if node
PP_DEP=@PMLOCK@
#@end
#@if python
PP_DEP=requirements.txt
[ ! -f requirements.txt ] && [ -f pyproject.toml ] && PP_DEP=pyproject.toml
#@end
if git rev-parse --git-dir >/dev/null 2>&1; then
  PP_CAND=("${FILES[@]}")
  if [ -n "$PP_DEP" ] && [ -f "$PP_DEP" ] && ! git cat-file -e "HEAD:$PP_DEP" 2>/dev/null && ! git ls-files --error-unmatch -- "$PP_DEP" >/dev/null 2>&1; then
    if git check-ignore -q -- "$PP_DEP"; then todo "$PP_DEP is ignored by git (see .gitignore), so CI won't have it and the build fails. Take it out of .gitignore and commit it."
    elif [ "$PP_DEP" = package-lock.json ] && [ "$PP_MADE_LOCK" = 1 ]; then PP_CAND+=(package-lock.json)
    elif [ "$DRY" = 1 ]; then would "ask whether to include your $PP_DEP in the commit: it isn't in git yet, and CI needs it\n"
    else PP_ASKDEP+=("$PP_DEP"); fi
  fi
fi
if [ "$DRY" = 0 ] && git rev-parse --git-dir >/dev/null 2>&1; then
  for f in "${PP_CAND[@]}"; do
    { [ -e "$f" ] || [ -L "$f" ]; } && ! git check-ignore -q -- "$f" && [ -n "$(git status --porcelain -- "$f")" ] && PP_PATHS+=("$f")
  done
#@if pyserver
  if grep -qi '^@PYSERVER@' requirements.txt 2>/dev/null && git cat-file -e HEAD:requirements.txt 2>/dev/null; then
    grep -qi '^@PYSERVER@' < <(git show HEAD:requirements.txt) || PP_REQ=1
  fi
#@end
fi
pp_commit() {
  local idx="$TMP/index" old p blob mode had_head=0
  old="$(git rev-parse -q --verify HEAD || true)"; [ -n "$old" ] && had_head=1
  if [ "$had_head" = 1 ]; then GIT_INDEX_FILE="$idx" git read-tree HEAD; else GIT_INDEX_FILE="$idx" git read-tree --empty; fi
  [ "${#PP_PATHS[@]}" -eq 0 ] || GIT_INDEX_FILE="$idx" git add -A -- "${PP_PATHS[@]}"
#@if pyserver
  if [ "$PP_REQ" = 1 ]; then
    mode="$(git ls-tree HEAD -- requirements.txt | cut -d' ' -f1)"
    blob="$({ git show HEAD:requirements.txt; printf '\n%s\n' '@PYSERVER@'; } | git hash-object -w --stdin)"
    GIT_INDEX_FILE="$idx" git update-index --cacheinfo "$mode,$blob,requirements.txt"
  fi
#@end
  if [ "$PP_REQ" = 2 ]; then GIT_INDEX_FILE="$idx" git add -- requirements.txt; fi
  GIT_INDEX_FILE="$idx" git commit -q -m "Add PipelinePass pipeline" || return 1
  # Your index: a path you hadn't staged anything for now matches the new commit; one you had keeps what you staged.
  for p in ${PP_PATHS[@]+"${PP_PATHS[@]}"} $([ "$PP_REQ" != 0 ] && echo requirements.txt); do
    if [ "$(git ls-files -s -- "$p" | awk '{print $1, $2}')" = "$([ "$had_head" = 1 ] && git ls-tree "$old" -- "$p" | awk '{print $1, $3}')" ]; then git reset -q -- "$p" 2>/dev/null || git rm -q --cached -- "$p"
    else
#@if pyserver
      if [ "$p" = requirements.txt ] && ! grep -qi '^@PYSERVER@' < <(git show ":requirements.txt"); then
        blob="$({ git show ":requirements.txt"; printf '\n%s\n' '@PYSERVER@'; } | git hash-object -w --stdin)"
        git update-index --cacheinfo "$(git ls-files -s -- requirements.txt | cut -d' ' -f1),$blob,requirements.txt"
      fi
#@end
      ok "What you had staged in $p is still staged"
    fi
  done
}
step "First push"
if [ "$DRY" = 1 ]; then would 'offer to commit and push the PipelinePass files (only those)\n'
elif ! git rev-parse --git-dir >/dev/null 2>&1; then todo "This folder isn't a git repository yet. Commit the files and push to @BRANCH@."
elif [ "${#PP_PATHS[@]}" -eq 0 ] && [ "$PP_REQ" = 0 ] && [ "${#PP_ASKDEP[@]}" -eq 0 ]; then ok "Files are already committed"
else
  for f in ${PP_ASKDEP[@]+"${PP_ASKDEP[@]}"}; do
    if confirm "Your $f isn't in git yet, and CI needs it to build. Include it, as it is, in this commit?"; then
      if [ "$f" = requirements.txt ]; then PP_REQ=2; else PP_PATHS+=("$f"); fi
    else todo "Commit $f yourself (git add $f): CI can't build without it."; fi
  done
  BR="$(git symbolic-ref --short -q HEAD || git rev-parse --abbrev-ref HEAD)"
  git rev-parse -q --verify HEAD >/dev/null || warn "This repository has no commits yet, so your own code isn't in git: only the files listed below go in this first commit. Commit your app as well, or the first pipeline has nothing to build."
  AHEAD="$(git rev-list --count HEAD --not --remotes 2>/dev/null || echo 0)"
  OTHER="$({ git diff --cached --name-only; git diff --name-only; git ls-files --others --exclude-standard; } 2>/dev/null | grep -vxF -f <(printf '%s\n' ${PP_PATHS[@]+"${PP_PATHS[@]}"} requirements.txt) | sort -u || true)"
  printf '  The commit holds these, and nothing else:\n'
  for f in ${PP_PATHS[@]+"${PP_PATHS[@]}"}; do printf '    %s\n' "$f"; done
#@if pyserver
  [ "$PP_REQ" = 1 ] && printf '    requirements.txt (only the @PYSERVER@ line)\n'
#@end
  [ "$PP_REQ" = 2 ] && printf '    requirements.txt (yours, as it is: you agreed to include it)\n'
  [ -n "$OTHER" ] && ok "Your other changes, staged or not, stay as they are and won't be part of this commit"
  [ "${AHEAD:-0}" -gt 0 ] && warn "$BR has $AHEAD earlier commit(s) that aren't on origin yet: pushing sends them too"
  if confirm "Commit these and push $BR now? This starts your first pipeline$([ "$PROD_BLOCKED" = 1 ] && printf ' (staging deploys, production stays blocked)')."; then
    if ! pp_commit; then todo "The commit didn't go through (see above), so nothing was committed or pushed. Fix that, then run ./pipelinepass-up.sh again."
    else
      ok "Committed only the files listed"
      if git push -u origin HEAD; then ok "Pushed $BR"
        [ "$BR" = "@BRANCH@" ] || todo "You pushed $BR. Deploys only run from @BRANCH@: merge it there when you're ready."
      else todo "The push failed (see above), so no pipeline ran. Your commit is safe locally: once you can push to origin, run git push -u origin $BR"; fi
    fi
  else todo "Commit the files and push to @BRANCH@ when you're ready."; fi
fi

#@if ecs
for u in ${URLS[@]+"${URLS[@]}"}; do ok "After the first deploy: $u"; done
#@end
printf '\n'
if [ "$DRY" = 1 ]; then
  printf '%sDry run: the lines with · are what it would do. Nothing was changed.%s\n' "$B" "$N"
elif [ "${#LEFT[@]}" -eq 0 ]; then
  printf '%s%s✓ All set.%s Every push to @BRANCH@ now tests, builds@SHIPS@.\n' "$B" "$G" "$N"
else
  printf '%sAlmost there. Left for you:%s\n' "$B" "$N"
  i=1; for t in "${LEFT[@]}"; do printf '  %d. %s\n' "$i" "$t"; i=$((i+1)); done
fi
