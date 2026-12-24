// Summarises tests/realworld results (one results.json per case, or one with all of them) as Markdown.
//   node tests/realworld/summary.mjs DIR_OR_FILE...
// Each stage is counted on its own: detection, image build, container start (any HTTP answer), the expected endpoint
// answering with an accepted status (defined per case before the run), and the app's own tests (pass, none, fail).
// "First-run pipeline and container success" needs all of these: tests pass or there are none, the image builds,
// and the endpoint answers as expected. Infrastructure deployment isn't measured: the container runs on the runner.
// Readiness prediction (results that recorded the page's readiness report before the run): the report predicts a
// failure when its verdict is "unsupported" (a stop) or "config" (a required setting or database is missing), since
// the first run sets nothing by hand. "review" (warnings only) and "ready" predict success. Each case then falls in
// one of four cells against the first-run result. Whether a correct warning named the actual cause is judged by
// hand, in the results write-up, not here.
import fs from 'fs'; import path from 'path';
const files = process.argv.slice(2).flatMap(a => fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter(f => f.endsWith('.json')).map(f => path.join(a, f)) : [a]);
const seen = new Map();
for (const f of files) for (const r of JSON.parse(fs.readFileSync(f, 'utf8'))) seen.set(r.id + (r.path || ''), r);
const R = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
// A case whose job was stopped (time limit, runner lost) saved nothing: named here, so it isn't silently left out
const listFile = process.env.RW_CASES && path.join(path.dirname(new URL(import.meta.url).pathname), process.env.RW_CASES);
const noResult = listFile && fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')).map(c => c.repo + (c.path ? '/' + c.path : '')).filter(k => !R.some(r => r.repo + (r.path ? '/' + r.path : '') === k)) : [];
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
if (noResult.length) console.log(`**${noResult.length} case${noResult.length === 1 ? ' has' : 's have'} no result** (the job stopped before saving one, so it is in none of the counts below; count it as a failed first run): ${noResult.join(', ')}\n`);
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
const rated = apps.filter(r => r.readiness);
if (rated.length) {
  const warned = r => ['unsupported', 'config'].includes(r.readiness.verdict);
  const cell = (w, o) => rated.filter(r => warned(r) === w && ok(r) === o).length;
  const tp = cell(true, false), fp = cell(true, true), fn = cell(false, false), tn = cell(false, true);
  console.log('\n### Did the readiness check predict the first run?\n');
  console.log('Predicted a failure: the report stopped the deploy (unsupported) or listed something required as missing (config). Predicted success: ready, or warnings only (review).\n');
  console.log('| | First run failed | First run succeeded |\n|---|---|---|');
  console.log(`| **Predicted a failure** | ${tp} correct warning${tp === 1 ? '' : 's'} | ${fp} false alarm${fp === 1 ? '' : 's'} |`);
  console.log(`| **Predicted success** | ${fn} missed failure${fn === 1 ? '' : 's'} | ${tn} correct all-clear${tn === 1 ? '' : 's'} |`);
  console.log(`\nFailures predicted: ${tp} of ${tp + fn} (${pct(tp, tp + fn)}). Warnings that were right: ${tp} of ${tp + fp} (${pct(tp, tp + fp)}). All-clears that were right: ${tn} of ${tn + fn} (${pct(tn, tn + fn)}).`);
  console.log('\n| Verdict | Cases | First run succeeded |\n|---|---|---|');
  for (const v of ['unsupported', 'config', 'review', 'ready']) { const l = rated.filter(r => r.readiness.verdict === v); if (l.length) console.log(`| ${v} | ${l.length} | ${l.filter(ok).length} |`); }
}
const rdy = r => r.readiness ? r.readiness.verdict + (r.readiness.first ? ', first blocker: ' + r.readiness.first.label + ' (' + r.readiness.first.stage + ')' : '') + (r.readiness.incomplete ? ', scan incomplete' : '') + (r.readiness.flagged.length ? ': ' + r.readiness.flagged.filter(x => x.label !== 'Deployment' && (x.status !== 'config' || r.readiness.verdict !== 'unsupported')).slice(0, 3).map(x => x.label).join('; ') + (r.readiness.flagged.length > 3 ? '; ...' : '') : '') : '';
const withRdy = R.some(r => r.readiness);
console.log('\n| Case | Layout | Needs | Detection | ' + (withRdy ? 'Readiness, before the run | ' : '') + 'First-run pipeline and container |\n|---|---|---|---|' + (withRdy ? '---|' : '') + '---|');
for (const r of R) console.log(`| ${r.repo}${r.path ? '/' + r.path : ''} | ${r.layout} | ${r.needs || ''} | ${r.detectOk ? '✓' : '✗ ' + r.miss.join('; ')} | ${withRdy ? rdy(r) + ' | ' : ''}${r.deploy ? (ok(r) ? '✓ ' : '✗ ') : ''}${why(r)} |`);
