// Summarises tests/realworld results (one results.json per case, or one with all of them) as Markdown.
//   node tests/realworld/summary.mjs DIR_OR_FILE...
// A first deploy counts as a success when, with what was detected and nothing changed by hand, the test step
// passes (or only warns that there are no tests), the image builds, and the app answers HTTP below 500.
import fs from 'fs'; import path from 'path';
const files = process.argv.slice(2).flatMap(a => fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter(f => f.endsWith('.json')).map(f => path.join(a, f)) : [a]);
const seen = new Map();
for (const f of files) for (const r of JSON.parse(fs.readFileSync(f, 'utf8'))) seen.set(r.id + (r.path || ''), r);
const R = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
const ok = r => r.deploy && r.deploy.stage === 'ok' && r.deploy.http < 500 && [0, 77].includes(r.deploy.testCode);
const why = r => {
  if (!r.deploy) return r.expected && r.expected.lang ? 'not deployed: no app detected' : '';
  const d = r.deploy, t = d.testCode == null ? '' : { 0: 'tests pass', 77: 'no tests (warning)' }[d.testCode] || 'test step fails (exit ' + d.testCode + ')';
  if (d.stage === 'ok') return [t, 'answers HTTP ' + d.http].filter(Boolean).join(', ');
  return [t, d.stage + ': ' + d.why].filter(Boolean).join(', ');
};
const apps = R.filter(r => r.expected && r.expected.lang);  // cases with one app to deploy (not a monorepo root)
const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '-';
const plain = apps.filter(r => !r.needs);
console.log('## PipelinePass on real repositories\n');
console.log('| | Cases | Result |\n|---|---|---|');
console.log(`| Detection matches the expected answer | ${R.length} | ${R.filter(r => r.detectOk).length} (${pct(R.filter(r => r.detectOk).length, R.length)}) |`);
console.log(`| First deploy succeeds, nothing changed by hand | ${apps.length} apps | ${apps.filter(ok).length} (${pct(apps.filter(ok).length, apps.length)}) |`);
console.log(`| ... apps that need no database, keys or flags | ${plain.length} apps | ${plain.filter(ok).length} (${pct(plain.filter(ok).length, plain.length)}) |`);
console.log('\n| Case | Layout | Needs | Detection | First deploy |\n|---|---|---|---|---|');
for (const r of R) console.log(`| ${r.repo}${r.path ? '/' + r.path : ''} | ${r.layout} | ${r.needs || ''} | ${r.detectOk ? '✓' : '✗ ' + r.miss.join('; ')} | ${r.deploy ? (ok(r) ? '✓ ' : '✗ ') : ''}${why(r)} |`);
