// Real-world check: PipelinePass on public repositories, as a user would use it.
//   node tests/realworld/run.mjs WORKDIR [filter]      (needs git, docker and Playwright's Chromium)
//     filter: part of a case id, or a case's index in cases.json (how .github/workflows/realworld.yml runs one)
// For each case in cases.json:
//   1. detect: the page's own folder detection (index.html, window.ppDetect) reads the checkout, as when the
//      folder is dropped on the page, and its result is compared with the expected answer in cases.json. The
//      page's readiness report for the folder is recorded too (its verdict and what it flagged), before anything runs
//   2. first deploy, with what was detected and nothing changed by hand: the project is prepared as the
//      setup helper does (package-lock.json, gunicorn/uvicorn), the generated Dockerfile and .dockerignore are
//      written (replacing the repository's own, as "Replace" would), the generated test step runs in the
//      generated CI image, the image is built, started with PORT set as the chart does, and must answer HTTP.
// RW_DETECT_ONLY=1 stops after detection (seconds instead of an hour).
// RW_CASES=holdout.json runs another list in tests/realworld/ (the holdout batch) instead of cases.json.
// Writes WORKDIR/results.json and prints a table. Not part of verify.yml: it clones ~45 repositories and
// builds their images, so it is run by hand (see tests/realworld/README.md).
import { createRequire } from 'module';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs'; import path from 'path'; import http from 'http';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const K = require(ROOT + '/gen.js');
const [WORK, FILTER] = process.argv.slice(2);
if (!WORK) { console.error('usage: node tests/realworld/run.mjs WORKDIR [filter]'); process.exit(2); }
fs.mkdirSync(WORK + '/src', { recursive: true }); fs.mkdirSync(WORK + '/run', { recursive: true });
const LIST = process.env.RW_CASES || 'cases.json', LEGACY = ['cases.json', 'holdout.json', 'benchmark-3.json'];
if (!/^[\w-]+\.json$/.test(LIST)) { console.error('RW_CASES: a file name in tests/realworld/'); process.exit(2); }
const cases = JSON.parse(fs.readFileSync(ROOT + '/tests/realworld/' + LIST, 'utf8'))
  .map(c => Object.assign({ id: (c.repo + (c.path ? '/' + c.path : '')).replace(/[^\w.-]+/g, '_') }, c))
  // The endpoint to call and the answers that count as correct are written down before a benchmark runs. Lists made
  // before that rule (cases.json, holdout.json, benchmark-3.json) use GET / answering 2xx, marked as a default.
  .map(c => {
    if (!c.endpoint && !LEGACY.includes(LIST)) throw new Error(c.repo + (c.path ? '/' + c.path : '') + ': no "endpoint" ({"path": "/", "status": [200]}): define it before the run');
    return Object.assign(c, { endpoint: c.endpoint || { path: '/', status: '2xx', defaulted: true } });
  })
  .filter((c, i) => !FILTER || (/^\d+$/.test(FILTER) ? i === +FILTER : c.id.includes(FILTER)));
// Proxy and CA for builds behind an intercepting proxy (empty when there is none).
const PX = process.env.https_proxy || process.env.HTTPS_PROXY || '', CA = process.env.PP_CA || '';
const sh = (cmd, args, opt = {}) => spawnSync(cmd, args, Object.assign({ encoding: 'utf8', maxBuffer: 1 << 28 }, opt));
const tail = (s, n = 25) => String(s || '').trim().split('\n').slice(-n).join('\n');

// ---------- 1. detection in the page
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
}).listen(0);
const browser = await chromium.launch();
async function detect(dir, name) {
  const p = await browser.newPage(); const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto('http://localhost:' + srv.address().port + '/');
  const inside = x => { const f = path.resolve(dir, x); return f.startsWith(dir) ? f : null; };
  await p.exposeFunction('rwList', x => { const f = inside(x); try { return fs.readdirSync(f, { withFileTypes: true }).map(e => [e.name, e.isDirectory()]); } catch (e) { return null; } });
  await p.exposeFunction('rwRead', x => { const f = inside(x); try { return fs.statSync(f).isFile() ? fs.readFileSync(f, 'utf8') : null; } catch (e) { return null; } });
  const out = await p.evaluate(async name => {
    // A directory handle like the browser's File System Access API gives, backed by the checkout.
    const handle = (rel, n) => ({
      kind: 'directory', name: n,
      entries: async function* () { for (const [k, d] of (await window.rwList(rel)) || []) yield [k, d ? handle(rel + '/' + k, k) : { kind: 'file', name: k }]; },
      getFileHandle: async f => { const t = await window.rwRead(rel + '/' + f); if (t == null) throw new Error('none'); return { getFile: async () => ({ text: async () => t }) }; },
      getDirectoryHandle: async d => { const l = await window.rwList(rel + '/' + d); if (!l) throw new Error('none'); return handle(rel + '/' + d, d); },
      readPath: async x => window.rwRead(rel + '/' + x)
    });
    await window.ppDetect(handle('.', name));
    // The readiness report the page shows for that folder and those settings, before anything is run: what it
    // predicts is compared with the first run afterwards (summary.mjs)
    const r = await window.ppReadinessScan(handle('.', name));
    const readiness = r ? { verdict: r.verdict, flagged: r.checks.filter(x => ['unsupported', 'missing', 'config'].includes(x.status)).map(x => ({ label: x.label, status: x.status })),
      first: r.first && { stage: r.first.stage, label: r.first.label }, sooner: (r.sooner || []).map(x => ({ stage: x.stage, label: x.label })), incomplete: !!r.incomplete } : null;
    return { state: window.ppState(), found: document.getElementById('found').textContent, cmd: window.ppOneLiner(), readiness };
  }, name);
  await p.close();
  return Object.assign(out, { errors });
}

// ---------- 2. first deploy
function testStep(g) {  // the generated test job's image and commands, from .gitlab-ci.yml as tools/emit.js does
  const lines = g.files['.gitlab-ci.yml'].split('\n'), start = lines.indexOf('test:'), cmds = [];
  let inScript = false;
  for (const l of lines.slice(start + 1)) {
    if (l === '') break;
    if (l === '  script:') { inScript = true; continue; }
    if (inScript && l.startsWith('    - ')) cmds.push(l.slice(6));
    else if (inScript && !l.startsWith('      ')) inScript = false;
  }
  return { image: (lines.slice(start).find(l => l.startsWith('  image: ')) || '').slice(9), script: 'set -e\n' + cmds.join('\n') + '\n' };
}
const proxyArgs = () => PX ? ['-e', 'HTTPS_PROXY=' + PX, '-e', 'https_proxy=' + PX, '-e', 'HTTP_PROXY=' + PX, '-e', 'http_proxy=' + PX, '-e', 'NO_PROXY=localhost,127.0.0.1'] : [];
const caArgs = () => CA ? ['-v', CA + ':/pp-ca.crt:ro', '-e', 'PIP_CERT=/pp-ca.crt', '-e', 'NODE_EXTRA_CA_CERTS=/pp-ca.crt', '-e', 'SSL_CERT_FILE=/pp-ca.crt', '-e', 'REQUESTS_CA_BUNDLE=/pp-ca.crt',
  ...(process.env.PP_JKS ? ['-v', process.env.PP_JKS + ':/pp.jks:ro', '-e', 'JAVA_TOOL_OPTIONS=-Djavax.net.ssl.trustStore=/pp.jks'] : [])] : [];

async function deploy(c, st, dir, log) {
  const cfg = Object.assign({}, st, { ci: 'gitlab', deploy: 'helm', app: 'rw-app' });
  const g = K.generate(cfg), n = K.normalize(cfg), port = n.port;
  const step = (name, r) => { fs.writeFileSync(path.join(log, name + '.log'), (r.stdout || '') + (r.stderr || '')); return r.status === 0; };
  // setup helper, step 1 (tools/up.tpl.sh): package-lock.json for Node, gunicorn/uvicorn in requirements.txt for Python
  if (n.lang === 'node' && n.pm === 'npm' && !fs.existsSync(dir + '/package-lock.json')) {
    const r = sh('docker', ['run', '--rm', '--network', 'host', ...proxyArgs(), ...caArgs(), '-v', dir + ':/src', '-w', '/src', 'node:24-alpine', 'npm', 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
    if (!step('0-lockfile', r)) return { stage: 'prepare', why: 'npm install --package-lock-only failed', log: tail(r.stderr) };
  }
  if (n.lang === 'python') {
    // as the helper does: requirements.txt gets the server added; pyproject.toml alone (a [project] table) is left as
    // it is, and the image adds the server
    const pyproject = !fs.existsSync(dir + '/requirements.txt') && fs.existsSync(dir + '/pyproject.toml') && /^\[project\]\s*$/m.test(fs.readFileSync(dir + '/pyproject.toml', 'utf8'));
    if (!fs.existsSync(dir + '/requirements.txt') && !pyproject) return { stage: 'prepare', why: 'setup helper stops: no requirements.txt, and no pyproject.toml with a [project] table' };
    const srvr = (/^(gunicorn|uvicorn)\b/.exec(n.start) || [])[1];
    if (!pyproject && srvr && !new RegExp('^' + srvr, 'im').test(fs.readFileSync(dir + '/requirements.txt', 'utf8'))) fs.appendFileSync(dir + '/requirements.txt', '\n' + srvr + '\n');
  }
  if (n.lang === 'java' && n.fw !== 'gradle' && !fs.existsSync(dir + '/pom.xml')) return { stage: 'prepare', why: 'setup helper stops: no pom.xml' };
  if (n.lang === 'go' && !fs.existsSync(dir + '/go.mod')) return { stage: 'prepare', why: 'setup helper stops: no go.mod' };
  fs.writeFileSync(dir + '/Dockerfile', g.files['Dockerfile']); fs.writeFileSync(dir + '/.dockerignore', g.files['.dockerignore']);
  // What the setup helper changed is committed, as it would be: each CI job then starts from that commit
  sh('git', ['-C', dir, 'add', '-A']); sh('git', ['-C', dir, '-c', 'user.email=rw@x', '-c', 'user.name=rw', 'commit', '-qm', 'setup', '--allow-empty']);
  // CI test job
  const t = testStep(g); fs.writeFileSync(log + '/test.sh', t.script);
  let r = sh('docker', ['run', '--rm', '--network', 'host', ...proxyArgs(), ...caArgs(), '-v', dir + ':/src', '-v', log + ':/kg', '-w', '/src', t.image, 'sh', '-e', '/kg/test.sh'], { timeout: 1200e3 });
  const tested = step('1-test', r), testCode = r.status;  // 77 = "no tests found", a warning in CI
  const testOut = tail((r.stdout || '') + (r.stderr || ''), 30);
  // The build job is a separate CI job with its own checkout: what the tests wrote is gone. Files they created
  // (node_modules, target/) and tracked files they changed (a committed SQLite database a test emptied, say).
  sh('git', ['-C', dir, 'reset', '-q', '--hard']);
  sh('git', ['-C', dir, 'clean', '-fdxq', '-e', 'Dockerfile', '-e', '.dockerignore', '-e', 'package-lock.json']);
  // build job
  const img = 'rw-' + c.id.toLowerCase().slice(0, 60);
  r = sh('docker', ['build', '--network', 'host', ...(PX ? ['--build-arg', 'HTTPS_PROXY=' + PX, '--build-arg', 'https_proxy=' + PX] : []), '-t', img, dir], { timeout: 1800e3 });
  if (!step('2-build', r)) return { stage: 'build', tested, testCode, testOut, why: 'image build failed', log: tail(r.stderr || r.stdout, 30) };
  // deploy: run it as the chart does (PORT set) and wait for an HTTP answer
  sh('docker', ['rm', '-f', img]);
  r = sh('docker', ['run', '-d', '--name', img, '-e', 'PORT=' + port, '-p', '127.0.0.1::' + port, img]);
  if (r.status !== 0) return { stage: 'run', tested, testCode, testOut, why: 'container did not start', log: tail(r.stderr) };
  let answer = null, hostPort = null;
  for (let i = 0; i < 45 && answer == null; i++) {
    await new Promise(ok => setTimeout(ok, 2000));
    const ps = sh('docker', ['inspect', '-f', '{{.State.Running}}', img]).stdout.trim();
    if (ps !== 'true') break;
    hostPort = hostPort || (sh('docker', ['port', img, port + '/tcp']).stdout.trim().split('\n')[0] || '').split(':').pop();
    const cu = sh('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--noproxy', '*', '-m', '5', 'http://127.0.0.1:' + hostPort + c.endpoint.path]);
    if (cu.stdout && cu.stdout !== '000') answer = +cu.stdout;
  }
  const logs = sh('docker', ['logs', img]); fs.writeFileSync(log + '/3-run.log', logs.stdout + logs.stderr);
  sh('docker', ['rm', '-f', img]);
  if (answer == null) return { stage: 'run', tested, testCode, testOut, why: 'no HTTP answer on port ' + port, log: tail(logs.stdout + logs.stderr) };
  const want = c.endpoint.status, correct = want === '2xx' ? answer >= 200 && answer < 300 : want.includes(answer);
  return Object.assign({ stage: 'ok', tested, testCode, testOut, http: answer, endpoint: c.endpoint.path, correct }, correct ? {} : { log: tail(logs.stdout + logs.stderr) });
}

// ---------- run
const results = [];
for (const c of cases) {
  const repoDir = path.join(WORK, 'src', c.repo.replace('/', '__'));
  // the same commit on every run: cases.json pins it once known
  // "sparse": a large monorepo, where only the case's folder is checked out (the repository root's files too)
  if (!fs.existsSync(repoDir)) execFileSync('git', ['clone', '-q', '--depth', '1', ...(c.sparse ? ['--filter=blob:none', '--sparse'] : []), 'https://github.com/' + c.repo, repoDir]);
  if (c.sparse) execFileSync('git', ['-C', repoDir, 'sparse-checkout', 'add', c.path]);
  if (c.sha && execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== c.sha) {
    execFileSync('git', ['-C', repoDir, 'fetch', '-q', '--depth', '1', 'origin', c.sha]);
    execFileSync('git', ['-C', repoDir, 'checkout', '-q', c.sha]);
  }
  const sha = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dir = path.join(WORK, 'run', c.id), log = dir + '.logs';
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(log, { recursive: true, force: true }); fs.mkdirSync(log, { recursive: true });
  execFileSync('cp', ['-a', path.join(repoDir, c.path || ''), dir]);
  if (!c.path) fs.rmSync(dir + '/.git', { recursive: true, force: true });
  sh('git', ['-C', dir, 'init', '-q']); sh('git', ['-C', dir, 'add', '-A']); sh('git', ['-C', dir, '-c', 'user.email=rw@x', '-c', 'user.name=rw', 'commit', '-qm', 'x']);
  const name = c.path ? path.basename(c.path) : c.repo.split('/')[1];
  const d = await detect(dir, name);
  const e = c.expect, s = d.state;
  // the language detection picked, if any: the page names it in what it found ("Picked: Python 3.12, ...")
  // (its name without the version: Python's follows the project)
  const lang = /^Picked: /.test(d.found) && d.found.includes(K.LANGS[s.lang].label.replace(/ \(.*\)/, '').replace(/ [\d.]+$/, '')) ? s.lang : null;
  const miss = [];
  if (lang !== e.lang) miss.push('language ' + (lang || 'none') + ' (expected ' + (e.lang || 'none') + ')');
  if (e.lang && lang === e.lang) {
    if (e.fw && s.fw !== e.fw) miss.push('framework ' + s.fw + ' (expected ' + e.fw + ')');
    if (e.start && !s.start.includes(e.start)) miss.push('start "' + s.start + '" (expected ' + e.start + ')');
    if (e.gomain && s.gomain !== e.gomain) miss.push('build path ' + (s.gomain || 'none') + ' (expected ' + e.gomain + ')');
  }
  const res = { id: c.id, repo: c.repo, path: c.path || '', sha, expected: c.expect, endpoint: c.endpoint, layout: c.layout || 'standard', needs: c.needs || '', detected: { lang, fw: s.fw, start: s.start, gomain: s.gomain, port: s.port, found: d.found }, detectOk: miss.length === 0, miss, readiness: d.readiness, pageErrors: d.errors };
  if (lang && !process.env.RW_DETECT_ONLY) { try { res.deploy = await deploy(c, s, dir, log); } catch (x) { res.deploy = { stage: 'harness', why: x.message }; } }
  results.push(res);
  console.log([c.id.padEnd(58), res.detectOk ? 'detect ok ' : 'DETECT ✗  ', res.deploy ? (res.deploy.stage === 'ok' ? 'container ok (' + res.deploy.endpoint + ' HTTP ' + res.deploy.http + (res.deploy.correct ? ', as expected)' : ', not as expected)') : 'deploy ✗ ' + res.deploy.stage + ': ' + res.deploy.why) : '-', res.deploy && res.deploy.testCode != null ? ({ 0: '[tests pass]', 77: '[no tests: warning]' }[res.deploy.testCode] || '[tests failed]') : ''].join(' '), miss.join('; '));
  fs.writeFileSync(path.join(WORK, 'results.json'), JSON.stringify(results, null, 1));
  // on a failure, what went wrong goes in the log too (artifacts aren't always reachable)
  if (res.deploy && (res.deploy.stage !== 'ok' || !res.deploy.correct || ![0, 77].includes(res.deploy.testCode))) {
    if (![0, 77].includes(res.deploy.testCode)) console.log('--- test step (exit ' + res.deploy.testCode + '):\n' + (res.deploy.testOut || ''));
    if (res.deploy.log) console.log('--- ' + res.deploy.stage + ':\n' + res.deploy.log);
  }
}
await browser.close(); srv.close();
