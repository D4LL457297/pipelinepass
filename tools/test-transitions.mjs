// Choices on the page go through K.choose and the command's query comes from K.query. This walks thousands of
// random sequences of choices, as Quick start and Customize make them, and checks after every step that:
//   - the query has no setting that doesn't matter: putting any one of them back to its default changes the files
//   - the Worker, given the query, builds exactly the config and the script the page shows
// plus the transitions people hit: Staging -> Build only drops staging, Build only -> Production brings back the
// target, a new language drops the old framework and start command, Clear all clears every add-on.
import K from '../lib/gen.mjs';
import worker, { config } from '../worker/index.js';

let fails = 0, steps = 0;
const fail = (why, S, q) => { fails++; if (fails < 6) console.error('FAIL:', why, '\n  settings:', JSON.stringify(S), '\n  query:', new URLSearchParams(q).toString()); };
const pick = a => a[Math.floor(Math.random() * a.length)];
const same = (a, b) => JSON.stringify(K.normalize(a)) === JSON.stringify(K.normalize(b));
const qs = S => new URLSearchParams(K.query(S));

const MOVES = [
  () => ['ci', pick(Object.keys(K.CIS))],
  () => ['lang', pick(Object.keys(K.LANGS))],
  S => ['fw', pick(Object.keys(K.FWS[K.normalize(S).lang]))],
  () => ['gomain', pick(['', './cmd/api', 'svc/worker'])],
  () => ['deploy', pick(['helm', 'ecs', 'cloudrun', 'fly', 'render', 'ssh'])],
  () => ['strategy', pick(['none', 'prod', 'staging'])],
  () => [pick(K.ADDONS)],
  () => ['clear'],
  () => ['registry', pick(['builtin', 'generic'])],
  () => ['app', pick(['', 'shop', 'My App'])],
  () => ['port', pick(['', '8080', '5000'])],
  () => ['start', pick(['', 'node index.js', 'gunicorn -b 0.0.0.0:8000 web.wsgi'])],
  () => ['host', pick(['', 'shop.example.com'])],
  () => ['branch', pick(['main', 'trunk'])]
];

function check(S) {
  steps++;
  const q = K.query(S);
  if (!same(S, config(new URLSearchParams(q)))) fail('the command builds a different config than the page shows', S, q);
  for (const [k] of q) {
    const without = q.filter(([x]) => x !== k);
    if (same(config(new URLSearchParams(without)), config(new URLSearchParams(q)))) fail('"' + k + '" is in the command but changes nothing', S, q);
  }
  return q;
}

for (let run = 0; run < 400; run++) {
  const S = Object.assign({}, K.DEFAULTS), mem = { lastTarget: 'helm' };
  for (let i = 0; i < 25; i++) { const [k, v] = pick(MOVES)(S); K.choose(S, k, v, mem); check(S); }
}

// The transitions that matter, step by step.
const S = Object.assign({}, K.DEFAULTS), mem = { lastTarget: 'helm' };
const go = (k, v) => { K.choose(S, k, v, mem); check(S); return qs(S); };
go('deploy', 'fly'); let q = go('strategy', 'staging');
if (q.get('envs') !== 'staging' || q.get('deploy') !== 'fly') fail('Staging on Fly.io is not in the command', S, K.query(S));
q = go('strategy', 'none');
if (q.has('envs') || q.get('deploy') !== 'none') fail('Build only after Staging still carries envs', S, K.query(S));
q = go('strategy', 'prod');
if (q.get('deploy') !== 'fly' || q.has('envs')) fail('Production after Build only did not bring back Fly.io', S, K.query(S));
go('lang', 'python'); go('fw', 'django'); go('start', 'gunicorn -b 0.0.0.0:8000 web.wsgi'); q = go('lang', 'go');
if (q.has('fw') || q.has('start')) fail('a new language kept the old framework or start command', S, K.query(S));
go('fw', 'custom'); go('gomain', './cmd/api'); q = go('fw', 'std');
if (q.has('gomain')) fail('the build path stayed in the command without Custom build path', S, K.query(S));
go('deploy', 'helm'); go('ingress', true); go('hpa', true); go('strict', true); q = go('deploy', 'render');
if (q.has('ingress') || q.has('hpa') || q.get('strict') !== '1') fail('Kubernetes-only features stayed on Render, or Require tests was lost', S, K.query(S));
q = go('clear');
if (K.ADDONS.some(a => K.normalize(S)[a])) fail('Clear all left an add-on on', S, K.query(S));

// And the Worker serves the same script for the final settings.
const env = { ASSETS: { fetch: () => new Response('asset') } };
const r = await worker.fetch(new Request('https://pipelinepass.com/i?' + qs(S)), env);
if (await r.text() !== K.install(K.generate(S))) fail('the Worker script differs from the page script', S, K.query(S));

if (fails) { console.error(fails + ' failures in ' + steps + ' steps'); process.exit(1); }
console.log('transitions: ' + steps + ' steps, every command minimal and equal to the page');
