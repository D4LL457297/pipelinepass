// Cloudflare Worker: serves the static site, plus
//   GET /i      -> the one-paste installer for a stack
//                  (curl -fsSL "https://pipelinepass.com/i?ci=github&lang=python" | bash)
//   GET /stats  -> how many installers were fetched, per stack (totals only). Owner only: asks for the
//                  STATS_PASSWORD secret (any username); without that secret it answers 404.
//
// Install counting: each GET /i writes one data point to Workers Analytics Engine with the tool
// choices only (CI, language, registry, deploy, environments, add-ons). No IP address, app name,
// host name, branch or anything from the user's code is stored.
import K, { VERSION } from '../lib/gen.mjs';

const TEXT = ['ci', 'lang', 'fw', 'gomain', 'registry', 'deploy', 'envs', 'app', 'port', 'branch', 'namespace', 'start', 'host', 'pgver', 'mysqlver', 'redisver', 'mongover', 'pyver', 'pm'];
const BOOL = ['scan', 'lint', 'strict', 'postgres', 'redis', 'cipg', 'cimysql', 'ciredis', 'cimongo', 'ingress', 'hpa', 'srcfirst', 'buildtools'];
const DATASET = 'pipelinepass_installs';

export function config(q) {
  const cfg = {};
  for (const k of TEXT) if (q.has(k)) cfg[k] = q.get(k).slice(0, 200);
  for (const k of BOOL) if (q.has(k)) cfg[k] = q.get(k) === '1';
  return cfg;
}

// The data point for one install: tool choices only, from the normalised config.
export function datapoint(cfg) {
  const n = K.normalize(cfg);
  // how a Node.js project installs isn't a tool choice: left out of the counts
  const addons = BOOL.filter(k => n[k] && k !== 'srcfirst' && k !== 'buildtools').join(',') || 'none';
  return { indexes: [n.ci], blobs: [n.ci, n.lang, n.registry, n.deploy, n.envs, addons], doubles: [1] };
}

function count(env, cfg) {
  try { if (env.INSTALLS) env.INSTALLS.writeDataPoint(datapoint(cfg)); } catch (e) { /* counting must never break an install */ }
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function sql(env, query) {
  const r = await fetch('https://api.cloudflare.com/client/v4/accounts/' + env.CF_ACCOUNT_ID + '/analytics_engine/sql', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.CF_STATS_TOKEN }, body: query
  });
  if (!r.ok) throw new Error('Analytics Engine answered ' + r.status + ': ' + (await r.text()).slice(0, 300));
  return (await r.json()).data || [];
}

function table(title, cols, rows) {
  const head = cols.map(c => '<th>' + esc(c[1]) + '</th>').join('');
  const body = rows.length ? rows.map(r => '<tr>' + cols.map(c => '<td>' + esc(r[c[0]]) + '</td>').join('') + '</tr>').join('')
    : '<tr><td colspan="' + cols.length + '">No installs yet.</td></tr>';
  return '<h2>' + esc(title) + '</h2><table><tr>' + head + '</tr>' + body + '</table>';
}

function page(inner) {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>PipelinePass installs</title><link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml"><style>' +
    'body{margin:0;padding:24px;background:#0d1116;color:#e6edf3;font:15px/1.5 Inter,system-ui,sans-serif}main{max-width:900px;margin:auto}' +
    'h1{font-size:24px}h2{font-size:16px;margin:28px 0 8px;color:#22c55e}table{width:100%;border-collapse:collapse;background:#121820;border:1px solid #263342}' +
    'th,td{padding:7px 10px;border-bottom:1px solid #263342;text-align:left}th{color:#8b98a8;font-weight:600}td:last-child,th:last-child{text-align:right}' +
    '.big{font-size:40px;font-weight:700;color:#22c55e}.note{color:#8b98a8}a{color:#22c55e}</style><main>' + inner + '</main>', {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' }
  });
}

// Basic auth for /stats. Compared through SHA-256 digests so the time taken doesn't depend on how much matches.
async function allowed(request, env) {
  const m = /^Basic (.+)$/i.exec(request.headers.get('authorization') || '');
  if (!m) return false;
  let given = '';
  try { given = atob(m[1]); } catch (e) { return false; }
  const pass = given.slice(given.indexOf(':') + 1);
  const enc = s => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  const [a, b] = (await Promise.all([enc(pass), enc(env.STATS_PASSWORD)])).map(x => new Uint8Array(x));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function stats(env, q) {
  if (!env.CF_ACCOUNT_ID || !env.CF_STATS_TOKEN) {
    return page('<h1>Install stats are not switched on yet</h1><p class="note">Installs are being counted. To show them here, add the secret <code>CF_STATS_TOKEN</code> (a Cloudflare API token with Account Analytics: Read) to the Worker.</p>');
  }
  const days = Math.min(Math.max(parseInt(q.get('days'), 10) || 30, 1), 90);
  const where = "FROM " + (env.INSTALLS_DATASET || DATASET) + " WHERE timestamp > NOW() - INTERVAL '" + days + "' DAY";
  try {
    const [total, byStack, byCi, byLang, byDeploy, byAddon, byDay] = await Promise.all([
      sql(env, 'SELECT SUM(_sample_interval) AS n ' + where),
      sql(env, 'SELECT blob1 AS ci, blob2 AS lang, blob4 AS deploy, SUM(_sample_interval) AS n ' + where + ' GROUP BY ci, lang, deploy ORDER BY n DESC LIMIT 25'),
      sql(env, 'SELECT blob1 AS v, SUM(_sample_interval) AS n ' + where + ' GROUP BY v ORDER BY n DESC'),
      sql(env, 'SELECT blob2 AS v, SUM(_sample_interval) AS n ' + where + ' GROUP BY v ORDER BY n DESC'),
      sql(env, 'SELECT blob4 AS v, SUM(_sample_interval) AS n ' + where + ' GROUP BY v ORDER BY n DESC'),
      sql(env, 'SELECT blob6 AS v, SUM(_sample_interval) AS n ' + where + ' GROUP BY v ORDER BY n DESC LIMIT 15'),
      sql(env, 'SELECT toDate(timestamp) AS d, SUM(_sample_interval) AS n ' + where + ' GROUP BY d ORDER BY d DESC')
    ]);
    const n = total[0] && total[0].n ? total[0].n : 0;
    const two = [['v', ''], ['n', 'Installs']];
    return page('<h1>Installs, last ' + days + ' days</h1><div class="big">' + esc(n) + '</div>' +
      '<p class="note">One install = one fetch of the one-line command. Tool choices only; no IPs, names or code. ' +
      '<a href="?days=7">7 days</a> · <a href="?days=30">30 days</a> · <a href="?days=90">90 days</a></p>' +
      table('Top stacks', [['ci', 'CI'], ['lang', 'Language'], ['deploy', 'Deploy'], ['n', 'Installs']], byStack) +
      table('CI', [['v', 'CI'], two[1]], byCi) + table('Language', [['v', 'Language'], two[1]], byLang) +
      table('Deploy', [['v', 'Deploy'], two[1]], byDeploy) + table('Add-ons', [['v', 'Add-ons'], two[1]], byAddon) +
      table('Per day', [['d', 'Day'], two[1]], byDay));
  } catch (e) {
    return page('<h1>Could not load install stats</h1><p class="note">' + esc(e.message) + '</p>');
  }
}

// GET /verified -> the verify.yml result for the release this site is (VERSION), for "How this stack is tested".
// First choice: verification.json attached to the GitHub Release vX.Y.Z by tools/release.sh when it publishes (a release
// download, so not subject to the API's low limit for anonymous callers, which Cloudflare's shared addresses hit).
// Otherwise the API: the tag's commit and its newest finished verify.yml run. Asked at most every 10 minutes per
// Cloudflare location, so visitors' browsers never contact GitHub. If none of it can be read, it says so
// (ok: false, with the reason) rather than showing an older run.
// A development build (VERSION X.Y.Z-dev, deployed from dev for a preview) has no release to verify: it reports
// dev: true and the newest finished verify.yml run on the dev branch, which the page labels as such.
const REPO = 'https://github.com/D4LL457297/pipelinepass', GH = 'https://api.github.com/repos/D4LL457297/pipelinepass';
const SHA = /^[0-9a-f]{40}$/, RUN = /^https:\/\/github\.com\/D4LL457297\/pipelinepass\/actions\/runs\/\d+$/;
export async function verified(ctx, fetcher = fetch, version = VERSION) {
  const key = new Request('https://pipelinepass.com/verified-cache/' + version), cache = typeof caches !== 'undefined' ? caches.default : null;
  const hit = cache && await cache.match(key);
  if (hit) return hit;
  const h = { 'user-agent': 'pipelinepass.com', accept: 'application/vnd.github+json' };
  let body = { ok: false, version };
  if (/-dev$/.test(version)) {
    body.dev = true;
    try {
      const r = await fetcher(GH + '/actions/workflows/verify.yml/runs?branch=dev&per_page=10', { headers: h });
      const runs = r.ok ? ((await r.json()).workflow_runs || []).filter(x => SHA.test(x.head_sha) && RUN.test(x.html_url)) : [];
      const done = runs.filter(x => x.status === 'completed').sort((x, y) => Date.parse(y.updated_at) - Date.parse(x.updated_at))[0];
      if (done) body = { ok: true, dev: true, version, branch: 'dev', sha: done.head_sha, conclusion: done.conclusion, url: done.html_url, at: done.updated_at };
      else if (runs.length) body = { ok: false, dev: true, version, branch: 'dev', running: true, sha: runs[0].head_sha, url: runs[0].html_url };
      else body.why = 'runs ' + r.status;
    } catch (e) { body.why = 'unreachable'; }
  } else try {
    const a = await fetcher(REPO + '/releases/download/v' + version + '/verification.json', { headers: { 'user-agent': 'pipelinepass.com' }, redirect: 'follow' });
    const j = a.ok ? await a.json() : null;
    if (j && j.version === version && SHA.test(j.sha) && RUN.test(j.url) && typeof j.conclusion === 'string' && !isNaN(Date.parse(j.at))) {
      body = { ok: true, version, sha: j.sha, conclusion: j.conclusion, url: j.url, at: j.at };
    } else {
      body.why = 'release file ' + a.status;
      const c = await fetcher(GH + '/commits/v' + version, { headers: Object.assign({}, h, { accept: 'application/vnd.github.sha' }) });
      const sha = c.ok ? (await c.text()).trim() : '';
      if (!SHA.test(sha)) body.why += ', tag ' + c.status;
      else {
        body.sha = sha;
        const r = await fetcher(GH + '/actions/workflows/verify.yml/runs?head_sha=' + sha + '&per_page=20', { headers: h });
        const runs = r.ok ? ((await r.json()).workflow_runs || []) : [];
        const done = runs.filter(x => x.status === 'completed').sort((x, y) => Date.parse(y.updated_at) - Date.parse(x.updated_at))[0];
        if (done) body = { ok: true, version, sha, conclusion: done.conclusion, url: done.html_url, at: done.updated_at };
        else if (runs.length) body = { ok: false, version, sha, running: true, url: runs[0].html_url };
        else body.why += ', runs ' + r.status;
      }
    }
  } catch (e) { body.why = (body.why ? body.why + ', ' : '') + 'unreachable'; }
  const res = new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=' + (body.ok ? 600 : 60) }
  });
  if (cache && ctx) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/i' && (request.method === 'GET' || request.method === 'HEAD')) {
      const cfg = config(url.searchParams);
      if (request.method === 'GET') count(env, cfg);
      return new Response(K.install(K.generate(cfg)), {
        headers: { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
      });
    }
    if (url.pathname === '/stats' && request.method === 'GET') {
      if (!env.STATS_PASSWORD) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
      if (!(await allowed(request, env))) return new Response('Password required', {
        status: 401, headers: { 'www-authenticate': 'Basic realm="PipelinePass stats", charset="UTF-8"', 'cache-control': 'no-store' }
      });
      return stats(env, url.searchParams);
    }
    if (url.pathname === '/verified' && request.method === 'GET') return verified(ctx);
    return env.ASSETS.fetch(request);
  }
};
