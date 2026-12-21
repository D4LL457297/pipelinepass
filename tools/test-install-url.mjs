// The page shows (and hashes) K.install(K.generate(S)); the one-line command fetches /i?<query> from the Worker.
// For many random settings, build the query the way the page does and check the Worker returns the same script,
// byte for byte, so the SHA-256 shown in "View the script" is the one people get.
import fs from 'node:fs';
import K from '../lib/gen.mjs';
import worker from '../worker/index.js';

const src = fs.readFileSync(new URL('../src/index.src.html', import.meta.url), 'utf8');
const D = Function('return ' + src.match(/^const D = (\{.*\});$/m)[1])();
const pick = a => a[Math.floor(Math.random() * a.length)];
const env = { ASSETS: { fetch: () => new Response('asset') } };

function query(S) {   // same rules as oneLiner() in src/index.src.html
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(S)) {
    if (v === D[k] || v === '' || v == null) continue;
    q.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  return q.toString();
}

let bad = 0, n = 0;
for (let i = 0; i < 400; i++) {
  const S = Object.assign({}, D, {
    ci: pick(Object.keys(K.CIS)), lang: pick(Object.keys(K.LANGS)), fw: pick(['', 'next', 'fastapi', 'django', 'custom', 'gradle', 'generic', 'nest']), gomain: pick(['', './cmd/api', 'svc/x']), registry: pick(['builtin', 'generic']),
    deploy: pick(['helm', 'none', 'fly', 'ssh']), envs: pick(['prod', 'staging']),
    app: pick(['', 'my-app', 'Shop API', 'svc_2']), port: pick(['', '8080', '3000']), branch: pick(['main', 'master', 'release/1']),
    namespace: pick(['', 'prod-ns']), host: pick(['', 'app.example.com']), start: pick(['', 'node server.js --port $PORT'])
  });
  for (const b of ['ingress', 'hpa', 'scan', 'lint', 'strict', 'postgres', 'redis']) S[b] = Math.random() < 0.5;
  const mine = K.install(K.generate(S));
  const r = await worker.fetch(new Request('https://pipelinepass.com/i?' + query(S)), env);
  const theirs = await r.text();
  n++;
  if (mine !== theirs) { bad++; if (bad < 4) console.error('FAIL differs for', JSON.stringify(S), '\n  query:', query(S)); }
}
if (bad) { console.error(bad + ' of ' + n + ' differ'); process.exit(1); }
console.log('install URL: ' + n + ' random settings, page script == /i script');
