// Summarises tests/realworld results (one results.json per case, or one with all of them) as Markdown.
//   node tests/realworld/summary.mjs DIR_OR_FILE...
// Each stage is counted on its own: detection, image build, container start (any HTTP answer), the expected endpoint
// answering with an accepted status (defined per case before the run), and the app's own tests (pass, none, fail).
// "First-run pipeline and container success" needs all of these: tests pass or there are none, the image builds,
// and the endpoint answers as expected. Infrastructure deployment isn't measured: the container runs on the runner.
import fs from 'fs'; import path from 'path';
const files = process.argv.slice(2).flatMap(a => fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter(f => f.endsWith('.json')).map(f => path.join(a, f)) : [a]);
const seen = new Map();
for (const f of files) for (const r of JSON.parse(fs.readFileSync(f, 'utf8'))) seen.set(r.id + (r.path || ''), r);
const R = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
// Results from before endpoints were defined: GET / and any answer below 500 was recorded; 2xx is required now.
const correct = d => d.correct != null ? d.correct : d.http >= 200 && d.http < 300;
const built = r => r.deploy && ['run', 'ok'].includes(r.deploy.stage);
const started = r => r.deploy && r.deploy.stage === 'ok';
const right = r => started(r) && correct(r.deploy);
const tests = r => !r.deploy || r.deploy.testCode == null ? 'none-run' : r.deploy.testCode === 0 ? 'pass' : r.deploy.testCode === 77 ? 'none' : 'fail';
const ok = r => built(r) && right(r) && ['pass', 'none'].includes(tests(r));
const why = r => {
  if (!r.deploy) return r.expected && r.expected.lang ? 'not run: no app detected' : '';
  const d = r.deploy, t = { pass: 'tests pass', none: 'no tests', fail: 'tests fail (exit ' + d.testCode + ')', 'none-run': '' }[tests(r)];
  if (d.stage === 'ok') return [t, (d.endpoint || '/') + ' answers HTTP ' + d.http + (correct(d) ? '' : ' (not accepted)')].filter(Boolean).join(', ');
  return [t, d.stage + ': ' + d.why].filter(Boolean).join(', ');
};
const apps = R.filter(r => r.expected && r.expected.lang);  // cases with one app to deploy (not a monorepo root)
const plain = apps.filter(r => !r.needs);
const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '-';
const row = (label, list, f) => console.log(`| ${label} | ${list.length} | ${list.filter(f).length} (${pct(list.filter(f).length, list.length)}) |`);
const ep = R.some(r => r.endpoint && r.endpoint.defaulted) ? ' (GET / answering 2xx: a default, not defined before the run)' : ' (defined per case before the run)';
console.log('## PipelinePass on real repositories\n');
console.log('| Measure | Cases | Result |\n|---|---|---|');
row('Detection matches the expected answer', R, r => r.detectOk);
row('Image builds', apps, built);
row('Container starts (answers HTTP at all)', apps, started);
row('Expected endpoint answers correctly' + ep, apps, right);
row('Application tests pass', apps, r => tests(r) === 'pass');
row('Application has no tests', apps, r => tests(r) === 'none');
row('Application tests fail', apps, r => tests(r) === 'fail');
row('**First-run pipeline and container success**, nothing changed by hand', apps, ok);
row('... apps that need no database, keys or flags', plain, ok);
console.log('| Infrastructure deployment succeeds | - | not measured |');
console.log('\n| Case | Layout | Needs | Detection | First-run pipeline and container |\n|---|---|---|---|---|');
for (const r of R) console.log(`| ${r.repo}${r.path ? '/' + r.path : ''} | ${r.layout} | ${r.needs || ''} | ${r.detectOk ? '✓' : '✗ ' + r.miss.join('; ')} | ${r.deploy ? (ok(r) ? '✓ ' : '✗ ') : ''}${why(r)} |`);
