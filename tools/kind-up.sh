#!/usr/bin/env bash
# Creates the throwaway Kubernetes cluster for verify.yml: kind and kubectl at pinned versions, each download
# checked against its published sha256 and retried, then `kind create cluster`. Replaces helm/kind-action, which
# downloads kubectl with a single curl and no retry: on 2026-12-21 (run 85, v0.10.0) that download's TLS
# connection was dropped after 60 s, so the cluster was never created and the job failed before any of our steps.
#   tools/kind-up.sh CLUSTER_NAME
set -euo pipefail
name="${1:-kg}"; KIND=v0.31.0; KUBECTL=v1.35.0
bin="${RUNNER_TEMP:-/tmp}/kind-bin"; mkdir -p "$bin"
get() {  # get URL FILE: download with retries (a dropped connection is retried too)
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 --max-time 180 -o "$2" "$1"
}
get "https://github.com/kubernetes-sigs/kind/releases/download/$KIND/kind-linux-amd64" "$bin/kind"
get "https://github.com/kubernetes-sigs/kind/releases/download/$KIND/kind-linux-amd64.sha256sum" "$bin/kind.sha256"
echo "$(cut -d' ' -f1 "$bin/kind.sha256")  $bin/kind" | sha256sum -c -
get "https://dl.k8s.io/release/$KUBECTL/bin/linux/amd64/kubectl" "$bin/kubectl"
get "https://dl.k8s.io/release/$KUBECTL/bin/linux/amd64/kubectl.sha256" "$bin/kubectl.sha256"
echo "$(cat "$bin/kubectl.sha256")  $bin/kubectl" | sha256sum -c -
chmod +x "$bin/kind" "$bin/kubectl"
[ -n "${GITHUB_PATH:-}" ] && echo "$bin" >> "$GITHUB_PATH"
export PATH="$bin:$PATH"
# Pulling the node image can also drop: try the whole creation up to three times.
for try in 1 2 3; do
  kind create cluster --name "$name" --wait 120s && break
  [ "$try" = 3 ] && exit 1
  echo "kind create cluster failed (try $try), retrying"; kind delete cluster --name "$name" || true; sleep 10
done
kubectl cluster-info --context "kind-$name"
