// /verified reports the verify.yml result for the release this site is: the vX.Y.Z tag's commit, its newest
// finished run. Never an older release's run; unavailable or still running is said as such.
//   node tools/test-verified.mjs
import { verified } from '../worker/index.js';
import { VERSION } from '../lib/gen.mjs';
import fs from 'node:fs';

const SHA = 'f1fa00e'.padEnd(40, '0'), OLD = '985c6b1'.padEnd(40, '0');
let fails = 0;
const check = (ok, m) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + m); if (!ok) fails++; };
const json = b => ({ ok: true, json: async () => b, text: async () => JSON.stringify(b) });
const run = (sha, status, conclusion, at, n) => ({ head_sha: sha, status, conclusion, updated_at: at, html_url: 'https://github.com/x/actions/runs/' + n });

// A stand-in GitHub API. tags: tag -> commit; runs: commit -> runs
function gh({ tags = {}, runs = {}, down = false, files = {} }) {
  const asked = [];
  const f = async (url, init) => {
    asked.push(url);
    if (down) throw new Error('network');
    let d = url.match(/\/releases\/download\/(v[\d.]+)\/verification\.json$/);
    if (d) return files[d[1]] ? json(files[d[1]]) : { ok: false, status: 404 };
    let m = url.match(/\/commits\/(v[\d.]+)$/);
    if (m) return tags[m[1]] ? { ok: true, text: async () => tags[m[1]] + '\n' } : { ok: false, text: async () => '' };
    if (/runs\?branch=dev/.test(url)) return json({ workflow_runs: runs.dev || [] });
    m = url.match(/runs\?head_sha=([0-9a-f]+)/);
    if (m) return json({ workflow_runs: runs[m[1]] || [] });
    return { ok: false };
  };
  f.asked = asked;
  return f;
}
const get = async (f, v) => JSON.parse(await (await verified(null, f, v)).text());

check(VERSION === fs.readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim(), 'lib/gen.mjs carries the VERSION file (' + VERSION + ')');

// The deployed release passed: dev and main runs of its commit, an older release's run also exists.
let f = gh({ tags: { 'v0.7.0': SHA, 'v0.6.0': OLD }, runs: {
  [SHA]: [run(SHA, 'completed', 'success', '2026-12-20T20:05:14Z', 64), run(SHA, 'completed', 'success', '2026-12-20T20:00:44Z', 63)],
  [OLD]: [run(OLD, 'completed', 'success', '2026-12-21T10:00:00Z', 58)] } });
let v = await get(f, '0.7.0');
check(v.ok && v.version === '0.7.0' && v.sha === SHA && v.conclusion === 'success' && v.url.endsWith('/64'), 'shows the run of the deployed release\'s own commit, the newest finished one');
check(f.asked[1].endsWith('/commits/v0.7.0') && !f.asked.some(u => u.includes(OLD) || u.includes('branch=')), 'asks GitHub only about the deployed release, not "the latest run on main"');

// The newest finished run of that commit failed: said as failed.
f = gh({ tags: { 'v0.7.0': SHA }, runs: { [SHA]: [run(SHA, 'completed', 'failure', '2026-12-20T21:00:00Z', 65), run(SHA, 'completed', 'success', '2026-12-20T20:00:00Z', 63)] } });
v = await get(f, '0.7.0');
check(v.ok && v.conclusion === 'failure' && v.url.endsWith('/65'), 'a failed newest run is reported as failed');

// Still running, no finished run yet.
v = await get(gh({ tags: { 'v0.7.0': SHA }, runs: { [SHA]: [run(SHA, 'in_progress', null, '2026-12-20T20:00:00Z', 66)] } }), '0.7.0');
check(!v.ok && v.running && v.sha === SHA, 'a run still in progress is reported as running');

// Tag not created yet, GitHub unreachable, or no run: unavailable, never an older release's run.
v = await get(gh({ tags: { 'v0.6.0': OLD }, runs: { [OLD]: [run(OLD, 'completed', 'success', '2026-12-20T10:00:00Z', 58)] } }), '0.7.0');
check(!v.ok && !v.running && !v.sha && v.version === '0.7.0', 'no tag for the deployed release yet: unavailable');
v = await get(gh({ down: true }), '0.7.0');
check(!v.ok && v.version === '0.7.0', 'GitHub unreachable: unavailable');
v = await get(gh({ tags: { 'v0.7.0': SHA } }), '0.7.0');
check(!v.ok && !v.running, 'no run for the release: unavailable');

// The release file comes first: no API call when it's there and well-formed.
const file = { version: '0.7.0', sha: SHA, conclusion: 'success', url: 'https://github.com/D4LL457297/pipelinepass/actions/runs/64', at: '2026-12-20T20:05:14Z' };
f = gh({ files: { 'v0.7.0': file } });
v = await get(f, '0.7.0');
check(v.ok && v.sha === SHA && v.url === file.url && f.asked.length === 1 && f.asked[0] === 'https://github.com/D4LL457297/pipelinepass/releases/download/v0.7.0/verification.json', 'reads verification.json from the release, without the API');
v = await get(gh({ files: { 'v0.7.0': Object.assign({}, file, { version: '0.6.0' }) } }), '0.7.0');
check(!v.ok, 'a release file for another version is not used');
v = await get(gh({ files: { 'v0.7.0': Object.assign({}, file, { url: 'https://evil.example/x' }) } }), '0.7.0');
check(!v.ok, 'a release file with a link outside the repository\'s runs is not used');

// A development build: no release to look for; the newest finished run on dev, marked dev
const DEV = '1454184'.padEnd(40, '0'), drun = (sha, status, conclusion, at, n) => Object.assign(run(sha, status, conclusion, at, n), { html_url: 'https://github.com/D4LL457297/pipelinepass/actions/runs/' + n });
f = gh({ runs: { dev: [drun(DEV, 'in_progress', null, '2026-12-23T10:00:00Z', 91), drun(DEV, 'completed', 'success', '2026-12-23T09:00:00Z', 90), drun(OLD, 'completed', 'failure', '2026-12-22T09:00:00Z', 80)] } });
v = await get(f, '0.15.1-dev');
check(v.ok && v.dev && v.branch === 'dev' && v.sha === DEV && v.conclusion === 'success' && v.url.endsWith('/90') && f.asked.length === 1 && f.asked[0].includes('branch=dev') && !f.asked.some(u => /releases|commits/.test(u)), 'a dev build: the newest finished run on dev, marked dev, no release looked up');
v = await get(gh({ runs: { dev: [drun(DEV, 'queued', null, '2026-12-23T10:00:00Z', 92)] } }), '0.15.1-dev');
check(!v.ok && v.dev && v.running && v.url.endsWith('/92'), 'a dev build with its only run still going: running');
v = await get(gh({ down: true }), '0.15.1-dev');
check(!v.ok && v.dev && v.why === 'unreachable', 'a dev build, GitHub unreachable: unavailable, still marked dev');
v = await get(gh({ runs: { dev: [Object.assign(drun(DEV, 'completed', 'success', '2026-12-23T09:00:00Z', 90), { html_url: 'https://evil.example/x' })] } }), '0.15.1-dev');
check(!v.ok && v.dev, 'a dev run with a link outside the repository is not used');

process.exit(fails ? 1 : 0);
