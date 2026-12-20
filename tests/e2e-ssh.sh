#!/usr/bin/env bash
# End-to-end test of the "VM over SSH" deploy target, with a container standing in for the VM.
# The "VM" runs sshd and uses the host's Docker; the image comes from a local registry, as it would
# from a real one. It runs the generated deploy/ssh-deploy.sh exactly as the pipeline does, then checks:
#   1. the app answers on the VM's port 80
#   2. a version that doesn't start is rolled back, and the deploy fails
#   3. the host key is pinned: a different host key makes the deploy fail
#   tests/e2e-ssh.sh <image:tag built from examples/node>
set -euo pipefail
SRC="$1"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"
fail() { echo "FAIL: $*"; exit 1; }
pass() { echo "PASS: $*"; }
cleanup() {
  docker rm -f pp-vm pp-registry >/dev/null 2>&1 || true
  docker ps -aq --filter label=com.docker.compose.project=kg-sample | xargs -r docker rm -f >/dev/null 2>&1 || true
  rm -rf "$W"
}
trap cleanup EXIT

# A local registry: the VM pulls from it like from any registry.
docker run -d --name pp-registry -p 5000:5000 registry:2 >/dev/null
for _ in $(seq 1 30); do curl -fsS http://localhost:5000/v2/ >/dev/null 2>&1 && break; sleep 1; done
docker tag "$SRC" localhost:5000/kg-sample:good
docker push -q localhost:5000/kg-sample:good >/dev/null
# A "new version" that exits at once, to prove the rollback.
printf 'FROM busybox:1.37\nCMD ["sh", "-c", "echo broken; exit 3"]\n' | docker build -q -t localhost:5000/kg-sample:broken - >/dev/null
docker push -q localhost:5000/kg-sample:broken >/dev/null

# The "VM": sshd plus the Docker CLI and Compose, talking to the host's Docker.
mkdir -p "$W/vm"
cat > "$W/vm/Dockerfile" <<'EOF'
FROM docker:27-cli AS cli
FROM ubuntu:24.04
RUN apt-get update -q && apt-get install -y -q --no-install-recommends openssh-server && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd /root/.ssh && chmod 700 /root/.ssh
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins
ENTRYPOINT ["/usr/sbin/sshd", "-D", "-e"]
EOF
docker build -q -t pp-vm "$W/vm" >/dev/null
ssh-keygen -q -t ed25519 -N "" -C pipelinepass-kg-sample -f "$W/key"
docker run -d --name pp-vm -p 2222:22 -v /var/run/docker.sock:/var/run/docker.sock pp-vm >/dev/null
docker cp "$W/key.pub" pp-vm:/root/.ssh/authorized_keys
docker exec pp-vm sh -c 'chown root:root /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys'
for _ in $(seq 1 30); do ssh-keyscan -p 2222 -t ed25519 127.0.0.1 > "$W/known_hosts" 2>/dev/null && [ -s "$W/known_hosts" ] && break; sleep 1; done
[ -s "$W/known_hosts" ] || fail "the VM's sshd didn't come up"

# The generated files, as the pipeline would have them in its checkout.
mkdir -p "$W/repo" && cd "$W/repo"
node -e "const K=require('$ROOT/gen.js');const g=K.generate({ci:'github',lang:'node',app:'kg-sample',deploy:'ssh'});for(const [p,b] of Object.entries(g.files)) if(p.startsWith('deploy/')){require('fs').mkdirSync('deploy',{recursive:true});require('fs').writeFileSync(p,b)}"
ls deploy/compose.yml deploy/ssh-deploy.sh deploy/vm-deploy.sh >/dev/null

export SSH_KEY_B64; SSH_KEY_B64="$(base64 < "$W/key" | tr -d '\n')"
export SSH_KNOWN_HOSTS_B64; SSH_KNOWN_HOSTS_B64="$(base64 < "$W/known_hosts" | tr -d '\n')"
# ssh-deploy.sh takes user@host; the port goes through ssh's own config, as a user would set it.
mkdir -p ~/.ssh && chmod 700 ~/.ssh
touch ~/.ssh/config && cp ~/.ssh/config "$W/ssh_config.bak"
printf 'Host pp-vm-test\n  HostName 127.0.0.1\n  Port 2222\n  HostKeyAlias [127.0.0.1]:2222\n' >> ~/.ssh/config
trap 'cp "$W/ssh_config.bak" ~/.ssh/config; cleanup' EXIT
# PULL_* as the pipeline sets them; the local registry needs no login.
export PULL_REGISTRY=localhost:5000 PULL_USER="" PULL_PASSWORD=""

echo "::group::Deploy a working version"
sh deploy/ssh-deploy.sh root@pp-vm-test localhost:5000/kg-sample:good kg-sample
echo "::endgroup::"
for _ in $(seq 1 30); do curl -fsS http://localhost/ >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://localhost/ >/dev/null || fail "the app doesn't answer on port 80 after the deploy"
pass "deploy over SSH: the app answers on port 80"

echo "::group::Deploy a version that doesn't start"
if sh deploy/ssh-deploy.sh root@pp-vm-test localhost:5000/kg-sample:broken kg-sample; then fail "a broken version deployed green"; fi
echo "::endgroup::"
docker exec pp-vm cat /root/kg-sample/.env | grep -qx 'IMAGE=localhost:5000/kg-sample:good' || fail ".env doesn't point at the previous image after the rollback"
for _ in $(seq 1 30); do curl -fsS http://localhost/ >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://localhost/ >/dev/null || fail "the previous version isn't serving after the rollback"
pass "a version that doesn't start fails the deploy and the previous one serves again"

ssh-keygen -q -t ed25519 -N "" -f "$W/other" && printf '[127.0.0.1]:2222 %s\n' "$(cut -d' ' -f1,2 "$W/other.pub")" > "$W/wrong_known_hosts"
SSH_KNOWN_HOSTS_B64="$(base64 < "$W/wrong_known_hosts" | tr -d '\n')"
if sh deploy/ssh-deploy.sh root@pp-vm-test localhost:5000/kg-sample:good kg-sample 2>"$W/err"; then fail "deployed to a host with an unknown host key"; fi
grep -qi "host key" "$W/err" || { cat "$W/err"; fail "the failure wasn't about the host key"; }
pass "a different host key stops the deploy"
