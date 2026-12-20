#!/usr/bin/env bash
# Runs the generated test step for real, in the generated CI image, on the sample app with its tests removed:
# "no tests found" must never look like a pass. Without Require tests it is a warning (exit 77 on GitLab and
# Jenkins, a ::warning annotation on GitHub); with Require tests it fails. With the tests in place, it passes.
#   tests/no-tests.sh <node|python|go|java> <dir written by tools/emit.js>
set -euo pipefail
LANG_="$1"; OUT="$(cd "$2" && pwd)"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
source "$OUT/meta.env"
W="$(mktemp -d)"
fail() { echo "FAIL: $*"; [ -f "$W/log" ] && tail -20 "$W/log"; exit 1; }
pass() { echo "PASS: $*"; }

run() {  # run DIR SCRIPT: prints the exit code
  local code=0
  # shellcheck disable=SC2086  # EXTRA_DOCKER_ARGS: e.g. a proxy's CA certificate when run behind one
  docker run --rm ${EXTRA_DOCKER_ARGS:-} -v "$1:/src" -v "$OUT:/kg" -w /src "$TEST_IMAGE" sh -e "/kg/$2" > "$W/log" 2>&1 || code=$?
  echo "$code"
}

# The sample app with its tests in place: Require tests passes.
cp -R "$ROOT/examples/$LANG_" "$W/with"
[ "$(run "$W/with" test-strict.sh)" = 0 ] || fail "$LANG_: Require tests fails although the tests pass"
pass "$LANG_: tests present, Require tests passes"

# The same app without tests
cp -R "$ROOT/examples/$LANG_" "$W/none"
case "$LANG_" in
  node) (cd "$W/none" && rm -rf test && npm pkg delete scripts.test) ;;
  python) rm -f "$W/none"/test_*.py ;;
  go) rm -f "$W/none"/*_test.go ;;
  java) rm -rf "$W/none/src/test" ;;
esac

c="$(run "$W/none" test.sh)"
[ "$c" = 77 ] || fail "$LANG_: no tests on GitLab/Jenkins exited $c, expected 77 (a warning)"
grep -q 'WARNING - No tests found' "$W/log" || fail "$LANG_: no warning printed"
pass "$LANG_: no tests, GitLab/Jenkins step: exit 77, shown as a warning"

c="$(run "$W/none" test-github.sh)"
[ "$c" = 0 ] || fail "$LANG_: no tests on GitHub exited $c, expected 0 with a warning"
grep -q '^::warning title=No tests found::' "$W/log" || fail "$LANG_: no ::warning annotation on GitHub"
pass "$LANG_: no tests, GitHub step: a No tests found warning on the run"

c="$(run "$W/none" test-strict.sh)"
[ "$c" = 1 ] || fail "$LANG_: no tests with Require tests exited $c, expected 1"
grep -q 'No tests found, and this pipeline requires tests.' "$W/log" || fail "$LANG_: Require tests failed without saying why"
pass "$LANG_: no tests, Require tests: the step fails and says why"

# A failing test still fails (and isn't mistaken for "no tests").
cp -R "$ROOT/examples/$LANG_" "$W/broken"
case "$LANG_" in
  node) printf "import test from 'node:test';\nimport assert from 'node:assert';\ntest('broken', () => assert.equal(1, 2));\n" > "$W/broken/test/broken.test.mjs" ;;
  python) printf 'def test_broken():\n    assert 1 == 2\n' > "$W/broken/test_broken.py" ;;
  go) printf 'package main\n\nimport "testing"\n\nfunc TestBroken(t *testing.T) { t.Fatal("broken") }\n' > "$W/broken/broken_test.go" ;;
  java) d="$(dirname "$(find "$W/broken/src/test" -name '*.java' | head -1)")"; pkg="$(sed -n 's/^package \(.*\);/\1/p' "$(find "$W/broken/src/test" -name '*.java' | head -1)")"
        printf 'package %s;\n\nimport org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\nclass BrokenTest {\n  @Test void broken() { assertEquals(1, 2); }\n}\n' "$pkg" > "$d/BrokenTest.java" ;;
esac
for s in test.sh test-github.sh; do
  c="$(run "$W/broken" "$s")"
  case "$c" in 0|77) fail "$LANG_: a failing test passed with $s (exit $c)" ;; esac
done
pass "$LANG_: a failing test still fails the step"
