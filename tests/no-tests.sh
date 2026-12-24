#!/usr/bin/env bash
# Runs the generated test step for real, in the generated CI image, on the sample app with its tests removed:
# "no tests found" must never look like a pass. Without Require tests it is a warning (exit 77 on GitLab and
# Jenkins, a ::warning annotation on GitHub); with Require tests it fails. With the tests in place, it passes.
#   tests/no-tests.sh <sample: node, java-gradle, ...> <dir written by tools/emit.js for that sample>
set -euo pipefail
SAMPLE="$1"; LANG_="${1%%-*}"; OUT="$(cd "$2" && pwd)"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
source "$OUT/meta.env"
SRC="$ROOT/$SAMPLE_DIR"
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
cp -R "$SRC" "$W/with"
[ "$(run "$W/with" test-strict.sh)" = 0 ] || fail "$SAMPLE: Require tests fails although the tests pass"
pass "$SAMPLE: tests present, Require tests passes"

# The same app without tests
cp -R "$SRC" "$W/none"
case "$LANG_" in
  node) (cd "$W/none" && rm -rf test && node -e 'const fs = require("fs"), p = JSON.parse(fs.readFileSync("package.json")); delete p.scripts.test; fs.writeFileSync("package.json", JSON.stringify(p))') ;;
  python) rm -rf "$W/none"/test_*.py "$W/none/tests" ;;
  go) find "$W/none" -name '*_test.go' -delete ;;
  java) rm -rf "$W/none/src/test" ;;
esac

c="$(run "$W/none" test.sh)"
[ "$c" = 77 ] || fail "$SAMPLE: no tests on GitLab/Jenkins exited $c, expected 77 (a warning)"
grep -q 'WARNING - No tests found' "$W/log" || fail "$SAMPLE: no warning printed"
pass "$SAMPLE: no tests, GitLab/Jenkins step: exit 77, shown as a warning"

c="$(run "$W/none" test-github.sh)"
[ "$c" = 0 ] || fail "$SAMPLE: no tests on GitHub exited $c, expected 0 with a warning"
grep -q '^::warning title=No tests found::' "$W/log" || fail "$SAMPLE: no ::warning annotation on GitHub"
pass "$SAMPLE: no tests, GitHub step: a No tests found warning on the run"

c="$(run "$W/none" test-strict.sh)"
[ "$c" = 1 ] || fail "$SAMPLE: no tests with Require tests exited $c, expected 1"
grep -q 'No tests found, and this pipeline requires tests.' "$W/log" || fail "$SAMPLE: Require tests failed without saying why"
pass "$SAMPLE: no tests, Require tests: the step fails and says why"

# A failing test still fails (and isn't mistaken for "no tests").
cp -R "$SRC" "$W/broken"
case "$LANG_" in
  node) printf "import test from 'node:test';\nimport assert from 'node:assert';\ntest('broken', () => assert.equal(1, 2));\n" > "$W/broken/test/broken.test.mjs" ;;
  python) printf 'def test_broken():\n    assert 1 == 2\n' > "$W/broken/test_broken.py" ;;
  go) t="$(find "$W/broken" -name '*_test.go' | head -1)"
      printf 'package %s\n\nimport "testing"\n\nfunc TestBroken(t *testing.T) { t.Fatal("broken") }\n' "$(sed -n 's/^package //p' "$t")" > "$(dirname "$t")/broken_test.go" ;;
  java) d="$(dirname "$(find "$W/broken/src/test" -name '*.java' | head -1)")"; pkg="$(sed -n 's/^package \(.*\);/\1/p' "$(find "$W/broken/src/test" -name '*.java' | head -1)")"
        printf 'package %s;\n\nimport org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\nclass BrokenTest {\n  @Test void broken() { assertEquals(1, 2); }\n}\n' "$pkg" > "$d/BrokenTest.java" ;;
esac
for s in test.sh test-github.sh; do
  c="$(run "$W/broken" "$s")"
  case "$c" in 0|77) fail "$SAMPLE: a failing test passed with $s (exit $c)" ;; esac
done
pass "$SAMPLE: a failing test still fails the step"
