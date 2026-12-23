// Checks the "Fix an error" log matcher against real-shaped CI logs in tools/logs/.
// Each log must match exactly the expected entry (nothing else), with the failing line found;
// a log with an error the library doesn't know must match nothing and point at the failing lines instead.
const fs = require('fs'), path = require('path');
const X = require('../errors.js');
const dir = path.join(__dirname, 'logs');
const expect = {
  'gha-npm.log': { slug: 'npm-ci-requires-package-lock', line: 15 },
  'docker-npm11-lock.log': { slug: 'npm-ci-requires-package-lock', line: 9 },
  'gitlab-helm.log': { slug: 'helm-another-operation-in-progress', line: 13 },
  'k8s-describe.log': { slug: 'imagepullbackoff', line: 21 },
  'go-private-module.log': { slug: 'go-private-module-terminal-prompts-disabled', line: 6 },
  'k8s-crashloop.log': { slug: 'crashloopbackoff', line: 8 },
  'gha-docker-no-space.log': { slug: 'no-space-left-on-device', line: 5 },
  'unknown-rust-unresolved-import.log': { slug: null, line: 10 }
};
let bad = 0;
const fail = m => { console.error('FAIL ' + m); bad++; };
for (const [f, want] of Object.entries(expect)) {
  const r = X.scan(fs.readFileSync(path.join(dir, f), 'utf8'));
  const got = r.matches.map(m => m.e.slug);
  if (want.slug) {
    if (got.length !== 1 || got[0] !== want.slug) fail(f + ': expected only ' + want.slug + ', got ' + JSON.stringify(got));
    else if (!r.matches[0].lines.some(l => l.n === want.line)) fail(f + ': line ' + want.line + ' not reported');
  } else {
    if (got.length) fail(f + ': expected no match, got ' + JSON.stringify(got));
    if (!r.suspects.some(l => l.n === want.line)) fail(f + ': line ' + want.line + ' not among the suspect lines');
  }
}
// Every entry is found by its own title, the way people paste a single error line.
for (const e of X.ERRORS) if (X.lookup(e.title)[0] !== e) fail('title of ' + e.slug + ' does not find itself first');
// Patterns must be valid regexes.
for (const e of X.ERRORS) for (const m of e.match) { try { new RegExp(m, 'i'); } catch (x) { fail(e.slug + ': bad pattern ' + m); } }
if (bad) process.exit(1);
console.log('error matcher: ' + Object.keys(expect).length + ' logs and ' + X.ERRORS.length + ' titles OK');
