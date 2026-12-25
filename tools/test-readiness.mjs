// The application readiness table: after a folder is dropped, the page says what the app needs before its first
// deploy (database, settings, cloud-dependent tests, a port written in the code, several programs, a missing
// lockfile), in both flows. Files holding real secrets (.env, .env.production) are never opened.
// A browser test on small projects written here, read through a directory handle like the browser's own.
//   python3 tools/build.py && node tools/test-readiness.mjs     (needs Playwright and Chromium)
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { createRequire } from 'module';
const require = createRequire(path.join(process.cwd(), 'x.js'));
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(0);
const url = 'http://127.0.0.1:' + server.address().port + '/';
let failed = 0;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + what); if (!ok) failed++; };

const W = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-rdy-'));
const make = (name, files) => { const d = path.join(W, name); for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); } return d; };
const SECRET = 'pp-must-never-be-read-' + Math.random().toString(36).slice(2);
const P = {
  django: make('shop', {
    'manage.py': 'import os\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "shop.settings")\nfrom django.core.management import execute_from_command_line\n',
    'requirements.txt': 'Django==5.1\npsycopg2-binary==2.9.9\ngunicorn\n',
    'shop/__init__.py': '', 'shop/wsgi.py': 'from django.core.wsgi import get_wsgi_application\napplication = get_wsgi_application()\n',
    'shop/settings.py': 'import os\nSECRET_KEY = os.environ["SECRET_KEY"]\nDATABASES = {"default": {"ENGINE": "django.db.backends.postgresql", "HOST": os.environ["DB_HOST"]}}\n',
    '.env': 'SECRET_KEY=' + SECRET + '\n', '.env.production': 'SECRET_KEY=' + SECRET + '\n'
  }),
  cloud: make('hello', {
    'package.json': JSON.stringify({ name: 'hello', scripts: { start: 'node index.js', test: 'mocha test/*.test.js' }, dependencies: { express: '^4.21.0' }, devDependencies: { mocha: '^10.0.0' } }),
    'package-lock.json': '{"lockfileVersion":3}',
    'index.js': 'const express = require("express");\nconst app = express();\napp.get("/", (q, r) => r.send("hi"));\napp.listen(parseInt(process.env.PORT) || 8080);\n',
    'test/system.test.js': 'const {GOOGLE_CLOUD_PROJECT} = process.env;\nif (!GOOGLE_CLOUD_PROJECT) throw Error("GOOGLE_CLOUD_PROJECT env var not found.");\n'
  }),
  port80: make('backend', {
    'go.mod': 'module example.com/backend\n\ngo 1.22\n',
    'main.go': 'package main\n\nimport "net/http"\n\nfunc main() {\n\thttp.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })\n\thttp.ListenAndServe(":80", nil)\n}\n'
  }),
  multi: make('service', {
    'go.mod': 'module example.com/service\n\ngo 1.22\n',
    'api/services/sales/main.go': 'package main\n\nimport "os"\n\nfunc main() { _ = os.Getenv("PORT") }\n',
    'api/services/auth/main.go': 'package main\n\nimport "os"\n\nfunc main() { _ = os.Getenv("PORT") }\n',
    'business/sales.go': 'package business\n'
  }),
  nolock: make('cats', {
    'package.json': JSON.stringify({ name: 'cats', scripts: { build: 'nest build', start: 'node dist/main', test: 'jest' }, dependencies: { '@nestjs/core': '^11.0.0' }, devDependencies: { typescript: '5.9.3' } }),
    'src/main.ts': 'async function bootstrap() { const app = await NestFactory.create(AppModule); await app.listen(process.env.PORT ?? 3000); }\n',
    'src/app.spec.ts': 'it("works", () => {});\n'
  }),
  mysqlredis: make('orders', {
    'package.json': JSON.stringify({ name: 'orders', scripts: { start: 'node server.js', test: 'node --test' }, dependencies: { express: '^4.21.0', mysql2: '^3.11.0', ioredis: '^5.4.0' } }),
    'package-lock.json': '{}',
    'server.js': 'const mysql = require("mysql2/promise");\nconst Redis = require("ioredis");\nconst db = mysql.createPool(process.env.DATABASE_URL);\nconst cache = new Redis(process.env.REDIS_URL);\nrequire("express")().listen(process.env.PORT || 3000);\n',
    'test/orders.test.js': 'require("node:test")("works", () => {});\n'
  }),
  mongo: make('notes', {
    'package.json': JSON.stringify({ name: 'notes', scripts: { start: 'node server.js', test: 'node --test' }, dependencies: { express: '^4.21.0', mongoose: '^8.9.0' } }),
    'package-lock.json': '{}',
    'server.js': 'const mongoose = require("mongoose");\nmongoose.connect(process.env.MONGODB_URI);\nrequire("express")().listen(process.env.PORT || 3000);\n',
    'test/notes.test.js': 'require("node:test")("works", () => {});\n'
  }),
  gomongo: make('gonotes', {
    'go.mod': 'module example.com/notes\n\ngo 1.24\n\nrequire go.mongodb.org/mongo-driver/v2 v2.2.0\n',
    'main.go': 'package main\n\nimport (\n\t"os"\n\t"go.mongodb.org/mongo-driver/v2/mongo"\n)\n\nfunc main() { _ = os.Getenv("MONGODB_URI"); _ = mongo.Connect }\n'
  }),
  factory: make('tutorial', {
    'requirements.txt': 'flask\ngunicorn\n',
    'flaskr/__init__.py': 'from flask import Flask\n\ndef create_app(test_config=None):\n    app = Flask(__name__)\n    return app\n'
  })
};

const browser = await chromium.launch();
const opened = [];
let listed = null;  // the order folders are listed in; null: the disk's own
async function drop(page, dir) {
  // A directory handle like the browser's File System Access API gives, backed by the folder; every file read is logged.
  return page.evaluate(async name => {
    const handle = (rel, n) => ({
      kind: 'directory', name: n,
      entries: async function* () { for (const [k, d] of (await window.rdList(rel)) || []) yield [k, d ? handle(rel + '/' + k, k) : { kind: 'file', name: k }]; },
      getFileHandle: async f => { const t = await window.rdRead(rel + '/' + f); if (t == null) throw new Error('none'); return { getFile: async () => ({ size: t.length, text: async () => t }) }; },
      getDirectoryHandle: async d => { const l = await window.rdList(rel + '/' + d); if (!l) throw new Error('none'); return handle(rel + '/' + d, d); },
      readPath: async p => window.rdRead(rel + '/' + p)
    });
    await window.ppDetect(handle('.', name));
    return window.ppReadiness();
  }, path.basename(dir));
}
// A real folder chosen through the page's own <input webkitdirectory>: the browser walks it, the page reads it
async function choose(page, dir) {
  await page.evaluate(() => { document.getElementById('found').textContent = ''; });
  await page.locator('#drop-input').setInputFiles(dir);
  await page.waitForFunction(() => document.getElementById('found').textContent && !document.getElementById('rdy').hidden, null, { timeout: 20000 });
  return page.evaluate(() => { const r = window.ppReadiness(); return { start: ppState().start, verdict: r.verdict, first: r.first && r.first.label, checks: r.checks.map(x => [x.label, x.status, x.detail]) }; });
}
async function newPage(dir) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const inside = x => { const f = path.resolve(dir, x); return f.startsWith(dir) ? f : null; };
  await page.exposeFunction('rdList', x => { try { const l = fs.readdirSync(inside(x), { withFileTypes: true }).map(e => [e.name, e.isDirectory()]); return listed ? listed(l) : l; } catch (e) { return null; } });
  await page.exposeFunction('rdRead', x => { const f = inside(x); try { if (!fs.statSync(f).isFile()) return null; opened.push(path.relative(dir, f)); return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } });
  await page.goto(url);
  return { page, errors };
}
// smooth scrolling takes longer on a longer page: wait up to 3 s for the element to be fully in view
const inView = async (page, sel) => { for (let i = 0; i < 30; i++) { if (await page.locator(sel).evaluate(e => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })) return true; await page.waitForTimeout(100); } return false; };
const row = async (page, name) => page.evaluate(n => { const tr = [...document.querySelectorAll('#rdy-t tr')].find(r => r.cells[0].textContent === n); return tr ? { status: tr.dataset.status, text: tr.cells[1].textContent } : null; }, name);

try {
  // Django with PostgreSQL and required settings, in Quick start
  { opened.length = 0; const { page, errors } = await newPage(P.django);
    await page.click('.mswitch button[data-mode="easy"]');
    const r = await drop(page, P.django);
    check(await page.locator('#rdy').isVisible(), 'Quick start: the readiness table is shown after the folder is read');
    check(/Django detected/.test((await row(page, 'Framework')).text), 'Django: framework detected');
    const db = await row(page, 'Database'); check(db.status === 'warn' && /PostgreSQL required/.test(db.text), 'Django: PostgreSQL required');
    const env = await row(page, 'Environment variables'); check(env.status === 'warn' && /2 missing/.test(env.text) && /SECRET_KEY/.test(env.text) && /DB_HOST/.test(env.text), 'Django: 2 settings missing, named');
    check((await row(page, 'Deployment port')).text.includes('8000'), 'Django: deployment port 8000');
    check(/^\d+ requirements? needs? attention before your first deployment\.$/.test(await page.locator('#rdy-n').textContent()) && r.attention >= 2, 'Django: says how many requirements need attention');
    check(!opened.includes('.env') && !opened.includes('.env.production'), '.env and .env.production are never opened (' + opened.filter(f => /env/.test(f)).join(', ') + ')');
    check(!(await page.content()).includes(SECRET), 'no secret value anywhere on the page');
    await page.click('#rdy-review'); check(await page.locator('#rdy-d').isVisible() && /SECRET_KEY/.test(await page.locator('#rdy-d').textContent()), 'Review requirements opens the details and what to do');
    await page.click('#rdy-go');
    check(await page.locator('#r-one').isVisible() && await inView(page, '#r-one'), 'Generate pipeline brings the install command into view');
    // Customize: the same table, under the configuration
    await page.click('.mswitch button[data-mode="pro"]');
    check(await page.locator('#rdy').isVisible() && await page.locator('#check #rdy').count() === 1, 'Customize: the readiness table stays shown (one section for both flows)');
    check(await page.locator('#c-pick').isVisible() && await page.locator('#drop-pick').isVisible(), 'Customize: a folder button right in the configuration step, and the one in Check your application');
    await page.click('#rdy-go');
    check(await inView(page, '#c-one'), 'Customize: Generate pipeline brings the install command into view');
    check(errors.length === 0, 'Django: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }

  // A large project (Benchmark 5's geopulse): the root pom.xml is read although 900 sources sort before it
  { const big = make('bigapp', Object.assign(Object.fromEntries(Array.from({ length: 900 }, (_, i) => ['backend/src/main/java/org/x/C' + i + '.java', 'class C' + i + ' {}'])),
      { 'pom.xml': '<project><packaging>pom</packaging><modules><module>backend</module></modules></project>', 'backend/pom.xml': '<project/>' }));
    const { page, errors } = await newPage(big); await page.click('.mswitch button[data-mode="easy"]');
    const r = await drop(page, big), box = await page.locator('#rdy-first').textContent();
    check(r.verdict === 'unsupported' && /^First likely blocker: Multi-module Maven/.test(box) && /To fix it: /.test(box), 'large project: the page names multi-module Maven as the first likely blocker, with the fix');
    const sc = await row(page, 'Project scan'); check(sc && sc.status === 'warn' && /Incomplete/.test(sc.text) && /202 of 902/.test(sc.text), 'large project: the page says the scan is incomplete, and by how much');
    check(errors.length === 0, 'large project: no page errors'); await page.close(); }
  { const { page } = await newPage(P.django); await page.click('.mswitch button[data-mode="easy"]'); await drop(page, P.django);
    const box = await page.locator('#rdy-first').textContent();
    check(/^First likely blocker: PostgreSQL connection \(configuration\)/.test(box) && /After that: /.test(box) && !(await row(page, 'Project scan')), 'Django with only settings missing: PostgreSQL first, the rest after it, no scan row');
    await page.close(); }

  // Node.js: the sample apps CI builds are detected with the settings CI builds them with
  for (const [n, want, found] of [['node-pnpm', ['pnpm@10', false, false, 'node --run start'], 'pnpm 10'], ['node-yarn', ['yarn@1', false, false, 'npm start'], 'Yarn 1'], ['node-postinstall', ['npm', true, true, 'npm start'], 'copies your source first']]) {
    const d = path.join(ROOT, 'examples', n), { page, errors } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); const r = await drop(page, d);
    const s = await page.evaluate(() => { const s = ppState(); return [s.pm, !!s.srcfirst, !!s.buildtools, s.start]; }), t = await page.locator('#found').textContent();
    check(JSON.stringify(s) === JSON.stringify(want) && t.includes(found) && !errors.length && !r.first, 'examples/' + n + ': ' + JSON.stringify(s)); await page.close(); }
  // which package manager
  { const P = x => JSON.stringify({ name: 'a', scripts: { start: 'node server.js' }, dependencies: { express: '4' }, ...x }), Y1 = '# yarn lockfile v1\n';
    for (const [n, files, want] of [
      ['pmboth', { 'package.json': P(), 'package-lock.json': '{}', 'yarn.lock': Y1 }, 'npm'],
      ['pmnamed', { 'package.json': P({ packageManager: 'pnpm@9.1.0' }), 'package-lock.json': '{}', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" }, 'pnpm@9'],
      ['pm8', { 'package.json': P(), 'pnpm-lock.yaml': "lockfileVersion: '6.0'\n" }, 'pnpm@8'],
      ['pmold', { 'package.json': P(), 'pnpm-lock.yaml': 'lockfileVersion: 5.4\n' }, 'npm'],
      ['pmberry', { 'package.json': P({ packageManager: 'yarn@4.1.0' }), 'yarn.lock': '# x\n\n__metadata:\n  version: 8\n' }, 'npm'],
      ['pmbun', { 'package.json': P(), 'bun.lock': '{}' }, 'npm']]) {
      const d = make(n, { ...files, 'server.js': '' }), { page } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); const r = await drop(page, d);
      const pm = await page.evaluate(() => ppState().pm), cmd = await page.locator('#c-one').textContent();
      check(pm === want && (want === 'npm' ? !/pm=/.test(cmd) : cmd.includes('pm=' + encodeURIComponent(want)) || cmd.includes('pm=' + want)), 'package manager, ' + n + ': ' + pm); await page.close(); } }

  // Real folder selection: what the scanner reads must reach the rules
  { const FA = { 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' }, GIT = 'fastapi\nuvicorn\nsix @ git+https://example.org/a.git\n', OK = 'fastapi\nuvicorn\n';
    const pages = async (name, files, want, what) => { const d = make('pick-' + name, files), { page, errors } = await newPage(d); const r = await choose(page, d);
      check(want(r) && !errors.length, 'folder upload, ' + (what || name) + ': ' + r.verdict + ', ' + (r.first || 'no blocker')); await page.close(); };
    const lab = l => r => r.checks.some(x => x[0] === l), first = l => r => r.first === l && r.verdict !== 'ready', clean = r => !r.first && r.verdict === 'ready';
    await pages('direct', { ...FA, 'requirements.txt': GIT }, first('Packages from Git'), 'a Git package in requirements.txt');
    await pages('base', { ...FA, 'requirements.txt': '-r requirements/base.txt\n', 'requirements/base.txt': GIT }, first('Packages from Git'), 'the same in requirements/base.txt');
    await pages('base-ok', { ...FA, 'requirements.txt': '-r requirements/base.txt\n', 'requirements/base.txt': OK }, clean, 'ordinary packages in requirements/base.txt');
    await pages('chain', { ...FA, 'requirements.txt': '-rrequirements/production.txt\n', 'requirements/production.txt': '--requirement=./common/web.txt\n', 'requirements/common/web.txt': '-r ../base.txt\n', 'requirements/base.txt': GIT }, first('Packages from Git'), 'a chain of includes, each from its own folder');
    await pages('dev', { ...FA, 'requirements.txt': '-r requirements/base.txt\n', 'requirements/base.txt': OK, 'requirements/dev.txt': '-r base.txt\npsycopg2\nx @ git+ssh://git@example.org/x.git\n' }, clean, 'a Git package and a database driver only in requirements/dev.txt');
    await pages('dev-import', { 'main.py': 'import yaml\nfrom fastapi import FastAPI\napp = FastAPI()\n', 'requirements.txt': '-r requirements/base.txt\n', 'requirements/base.txt': OK, 'requirements/dev.txt': 'PyYAML\n' }, lab('Packages the image doesn\'t install'), 'an import only requirements/dev.txt has');
    const CP = (y, more) => ({ 'app.py': (y ? 'import yaml\n' : '') + 'from werkzeug.middleware.proxy_fix import ProxyFix\nfrom flask import Flask\napp = Flask(__name__)\n', 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["flask", "gunicorn"]\n', 'requirements/base.txt': 'flask==3.1.0\n    # via x (pyproject.toml)\nwerkzeug==3.1.3\n    # via\n    #   flask\n    #   flask-login\n' + (more || '') });
    await pages('compiled', CP(false), r => !lab('Packages the image doesn\'t install')(r) && lab('Pinned versions not used')(r), 'a compiled file that says Flask brings Werkzeug: not missing');
    await pages('compiled-miss', CP(true, 'pyyaml==6.0\n    # via -r requirements/base.in\n'), r => r.checks.some(x => x[0] === 'Packages the image doesn\'t install' && /pyyaml/.test(x[2]) && !/werkzeug/.test(x[2])), 'the same with a package nothing brings: named');
    await pages('driver', { ...FA, 'db.py': 'import os, psycopg2\ndb = psycopg2.connect(os.environ["DATABASE_URL"])\n', 'requirements.txt': '-r requirements/prod.txt\n', 'requirements/prod.txt': OK + 'psycopg2\n' }, first('PostgreSQL connection'), 'a database driver in requirements/prod.txt');
    await pages('pins', { ...FA, 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["fastapi", "uvicorn"]\n', 'requirements/base.txt': 'fastapi==0.115.0\nuvicorn==0.30.0\n' }, r => !r.first && lab('Pinned versions not used')(r), 'pins in requirements/base.txt beside a pyproject.toml');
    await pages('loop', { ...FA, 'requirements.txt': '-r requirements/a.txt\n', 'requirements/a.txt': OK + '-r b.txt\n', 'requirements/b.txt': '-r a.txt\n' }, first('Requirements files include each other'), 'files that include each other');
    await pages('twice', { ...FA, 'requirements.txt': '-r requirements/a.txt\n-r requirements/b.txt\n', 'requirements/a.txt': OK + '-r c.txt\n', 'requirements/b.txt': '-r c.txt\n', 'requirements/c.txt': 'six\n' }, clean, 'one file included twice, which pip accepts');
    await pages('missing', { ...FA, 'requirements.txt': OK + '-r requirements/nope.txt\n' }, first('Requirements file not found'), 'an included file that isn\'t there');
    await pages('up', { ...FA, 'requirements.txt': OK + '-r ../shared.txt\n' }, first('Requirements file not found'), 'an included file outside the project');
    await pages('elsewhere', { ...FA, 'requirements.txt': '-r reqs/prod.txt\n', 'reqs/prod.txt': OK }, first('Requirements file outside requirements/'), 'an included file the image build doesn\'t keep');
    await pages('constraint', { ...FA, 'requirements.txt': OK + '-c requirements/limits.txt\n', 'requirements/limits.txt': 'psycopg2==2.9\n' }, clean, 'a constraints file: limits, not packages');
    await pages('big', { ...FA, 'requirements.txt': '-r requirements/base.txt\n', 'requirements/base.txt': OK + '# ' + 'x'.repeat(270000) + '\n' }, r => r.verdict !== 'ready' && r.checks.some(x => /requirements\/base\.txt/.test(x[2])), 'an included file too large to read: never ready');
    // .env is never opened, even when a requirements file names it
    { const d = make('pick-env', { ...FA, 'requirements.txt': OK + '-r .env\n', '.env': 'SECRET=' + SECRET + '\n' }), { page } = await newPage(d), at = opened.length; await page.click('.mswitch button[data-mode="easy"]'); await drop(page, d);
      check(!opened.slice(at).includes('.env'), 'a requirements file that names .env: it still isn\'t opened'); await page.close(); }

    // Django: only the entry point that is started can give a setting its value
    const st = n => 'import os\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "demo.settings")\nfrom django.core.' + n + ' import get_' + n + '_application\n', EN = 'os.environ.setdefault("SECRET_KEY", "x")\n', run = n => 'application = get_' + n + '_application()\n';
    const dj = o => ({ 'requirements.txt': 'django\ngunicorn\nuvicorn\n', 'manage.py': 'import os, django\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "demo.settings")\n', 'demo/__init__.py': '', 'demo/settings.py': 'import os\nSECRET_KEY = os.environ["SECRET_KEY"]\n', 'demo/wsgi.py': st('wsgi') + run('wsgi'), 'demo/asgi.py': st('asgi') + run('asgi'), ...o });
    const need = r => /demo\.wsgi$/.test(r.start) && /SECRET_KEY/.test(r.first || ''), free = r => /demo\.wsgi$/.test(r.start) && !r.first;
    await pages('dj-none', dj({}), need, 'SECRET_KEY with no value anywhere');
    await pages('dj-before', dj({ 'demo/wsgi.py': st('wsgi') + EN + run('wsgi') }), free, 'set in the started wsgi.py, before Django loads');
    await pages('dj-after', dj({ 'demo/wsgi.py': st('wsgi') + run('wsgi') + EN }), need, 'set there after Django has loaded');
    await pages('dj-imported', dj({ 'demo/wsgi.py': 'from demo import settings\n' + st('wsgi') + EN + run('wsgi') }), need, 'set there after the settings were imported');
    await pages('dj-asgi', dj({ 'demo/asgi.py': st('asgi') + EN + run('asgi') }), need, 'set only in asgi.py, which isn\'t started');
    await pages('dj-other', dj({ 'other/asgi.py': st('asgi') + EN + run('asgi') }), need, 'set only in another project\'s asgi.py');
    await pages('dj-other-wsgi', dj({ 'other/wsgi.py': st('wsgi') + EN + run('wsgi') }), need, 'set only in another project\'s wsgi.py');
    await pages('dj-settings', dj({ 'demo/settings.py': 'import os\n' + EN + 'SECRET_KEY = os.environ["SECRET_KEY"]\n' }), free, 'set in the settings before it is read');
    // several wsgi.py files and nothing that says which: the developer chooses, and only then is one of them evaluated
    { const other = { 'manage.py': 'import django\n', 'other/wsgi.py': st('wsgi') + EN + run('wsgi') }, d = make('pick-dj-ask', dj(other)), { page, errors } = await newPage(d), r = await choose(page, d);
      check(!/(demo|other)\.wsgi/.test(r.start) && r.first === 'Startup command: 2 possible entry points' && r.verdict !== 'ready' && r.checks.some(x => /`demo\.wsgi`, `other\.wsgi`/.test(x[2])), 'folder upload, two wsgi.py files, no configuration: asks (' + r.first + ')');
      const set = async v => { await page.evaluate(v => { const i = document.getElementById('f-start'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }, v); await page.waitForTimeout(500); return page.evaluate(() => { const r = window.ppReadiness(); return r.verdict + ' ' + (r.first ? r.first.label : '-'); }); };
      const a = await set('gunicorn --bind 0.0.0.0:8000 demo.wsgi'), b = await set('gunicorn --bind 0.0.0.0:8000 other.wsgi'), c = await set('gunicorn --bind 0.0.0.0:8000 nothere.wsgi'), e = await set('');
      check(/SECRET_KEY/.test(a) && b === 'ready -' && /possible entry points/.test(c) && /possible entry points/.test(e) && !errors.length, 'choosing settles it: demo needs its secret, other has one, a module that isn\'t there or no choice still asks (' + [a, b, c, e].join(' / ') + ')'); await page.close(); }
    // the same folder, whatever order the disk lists it in
    { const up = (a, b) => a[0] < b[0] ? -1 : 1, ORD = [l => l.sort(up), l => l.sort(up).reverse(), l => l.sort((a, b) => up([a[0].split('').reverse().join('')], [b[0].split('').reverse().join('')])), l => { l.sort(up); return l.slice(l.length >> 1).concat(l.slice(0, l.length >> 1)); }];
      const go = 'package main\nfunc main() {}\n', fa2 = 'from fastapi import FastAPI\napp = FastAPI()\n', fl = 'from flask import Flask\napp = Flask(__name__)\n';
      for (const [n, files, want] of [
        ['django', dj({ 'other/wsgi.py': st('wsgi') + EN + run('wsgi') }), /demo\.wsgi .*SECRET_KEY/],
        ['django-ask', dj({ 'manage.py': 'import django\n', 'other/wsgi.py': st('wsgi') + EN + run('wsgi') }), /^gunicorn \S+ \S+ order_django_ask\.wsgi config Startup command: 2 possible entry points/],
        ['django-many', dj({ ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['app' + i + '/models.py', ''])), 'other/wsgi.py': st('wsgi') + EN + run('wsgi') }), /demo\.wsgi .*SECRET_KEY/],
        ['flask', { 'requirements.txt': 'flask\ngunicorn\n', 'a/__init__.py': fl, 'b/__init__.py': fl }, /2 possible entry points/],
        ['fastapi', { 'requirements.txt': 'fastapi\nuvicorn\n', 'a/main.py': fa2, 'b/main.py': fa2 }, /2 possible entry points/],
        ['go', { 'go.mod': 'module x\ngo 1.22\n', 'alpha/main.go': go, 'beta/main.go': go }, /\.\/alpha .*2 programs in this module/]]) {
        const d = make('order-' + n, files), { page, errors } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); const got = new Set();
        for (const o of ORD) { listed = o; await drop(page, d); got.add(await page.evaluate(() => { const s = ppState(), r = window.ppReadiness(); return (s.start || (s.gomain && s.gomain !== '.' ? s.gomain : '') || '-') + ' ' + r.verdict + ' ' + r.checks.filter(x => x.status !== 'ready' && x.status !== 'info').map(x => x.label + (/SECRET_KEY/.test(x.detail) ? ' SECRET_KEY' : '')).join(', '); })); }
        listed = null;
        check(got.size === 1 && want.test([...got][0]) && !errors.length, 'the same answer in ' + ORD.length + ' folder orders, ' + n + ': ' + [...got].join(' | ').slice(0, 160)); await page.close(); } }
    // the same files, started through ASGI: the answers swap
    { const d = make('pick-dj-asgi-run', dj({ 'demo/asgi.py': st('asgi') + EN + run('asgi') })), { page } = await newPage(d); await choose(page, d);
      const lbl = async v => { await page.evaluate(v => { const i = document.getElementById('f-start'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }, v); await page.waitForTimeout(500); return page.evaluate(() => (window.ppReadiness().first || {}).label || ''); };
      check(await lbl('uvicorn demo.asgi:application --host 0.0.0.0 --port 8000') === '' && /SECRET_KEY/.test(await lbl('gunicorn --bind 0.0.0.0:8000 demo.wsgi')), 'started with uvicorn demo.asgi, its value counts; with gunicorn demo.wsgi it doesn\'t'); await page.close(); }
  }

  // Python entry points in the places larger projects put them. Each command was also started for real.
  { const fa = 'from fastapi import FastAPI\n', R = { 'requirements.txt': 'fastapi\nuvicorn\n' }, FL = { 'requirements.txt': 'flask\ngunicorn\n' };
    const cases = [
      ['fsrc', { ...R, 'src/dtk/__init__.py': '', 'src/dtk/api/app.py': fa + 'def create_app(settings: Settings | None = None) -> FastAPI:\n    return FastAPI()\n' }, 'uvicorn --factory --app-dir src dtk.api.app:create_app --host 0.0.0.0 --port 8000'],
      ['froot', { ...R, 'deploy_api.py': fa + 'app = FastAPI()\n', 'other.py': '' }, 'uvicorn deploy_api:app --host 0.0.0.0 --port 8000'],
      ['fsrcmain', { ...R, 'src/main.py': fa + 'from src.db import x\napp = FastAPI()\n', 'src/db.py': '' }, 'uvicorn src.main:app --host 0.0.0.0 --port 8000'],
      ['fsrcplain', { ...R, 'src/main.py': fa + 'from db import x\napp = FastAPI()\n', 'src/db.py': '' }, 'uvicorn --app-dir src main:app --host 0.0.0.0 --port 8000'],
      ['fsrcrel', { ...R, 'src/main.py': fa + 'from .db import x\napp = FastAPI()\n', 'src/db.py': '' }, 'uvicorn src.main:app --host 0.0.0.0 --port 8000'],
      ['flpkg', { ...FL, 'shop/__init__.py': '', 'shop/app.py': 'from flask import Flask\ndef create_app(\n    cfg: Optional[str] = None,\n) -> Flask:\n    return Flask(__name__)\n' }, 'gunicorn --bind 0.0.0.0:8000 shop.app:create_app()'],
      ['djsrc', { 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["django"]\n', 'src/manage.py': 'import django', 'src/shop/wsgi.py': '', 'src/shop/__init__.py': '' }, 'gunicorn --pythonpath src --bind 0.0.0.0:8000 shop.wsgi'],
      ['devflask', { 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["fastapi"]\n[dependency-groups]\ndev = ["flask", "django"]\n', 'main.py': fa + 'app = FastAPI()\n' }, 'uvicorn main:app --host 0.0.0.0 --port 8000']
    ];
    for (const [n, files, want] of cases) { const d = make(n, files), { page, errors } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); await drop(page, d);
      const got = await page.evaluate(() => ppState().start); check(got === want && !errors.length, 'entry point, ' + n + ': ' + got); await page.close(); }
    // what it can't be sure of: ask, or say it wasn't found
    for (const [n, files, label] of [['ftwo', { ...R, 'a_api.py': fa + 'app = FastAPI()\n', 'b_api.py': fa + 'app = FastAPI()\n' }, /2 possible entry points/], ['fargs', { ...R, 'src/x/app.py': fa + 'def create_app(settings) -> FastAPI:\n    return FastAPI()\n' }, /^Startup command$/]]) {
      const d = make(n, files), { page } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); const r = await drop(page, d);
      check(r.verdict === 'config' && r.first && label.test(r.first.label), 'entry point, ' + n + ': not guessed (' + (r.first || {}).label + ')'); await page.close(); } }

  // The CI database checkbox stays beside its label on a phone
  { const { page } = await newPage(P.django); await page.click('.mswitch button[data-mode="easy"]'); await drop(page, P.django);
    for (const w of [320, 390]) { await page.setViewportSize({ width: w, height: 800 });
      const g = await page.evaluate(() => { const l = document.querySelector('#rdy-db label'), i = l.querySelector('input').getBoundingClientRect(), t = document.createRange(); t.selectNodeContents(l); const r = [...t.getClientRects()].filter(x => x.width > 30)[0]; return { side: i.right <= r.left, line: Math.abs((i.top + i.bottom) / 2 - (r.top + Math.min(r.height, 22) / 2)), wide: document.documentElement.scrollWidth > innerWidth }; });
      check(g.side && g.line < 8 && !g.wide, 'CI database checkbox beside its label at ' + w + 'px ' + JSON.stringify(g)); }
    await page.close(); }

  // An oversized main.go (a .env it can't start without goes unseen): the page says so, and isn't "ready"
  { const d = make('biggo', { 'go.mod': 'module shop\n\ngo 1.24\n\nrequire github.com/joho/godotenv v1.5.1\n', 'main.go': 'package main\nfunc main() { if err := godotenv.Load(); err != nil { log.Fatal("no .env") } }\n' + ('// ' + 'x'.repeat(60) + '\n').repeat(4300) });
    const { page, errors } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); const r = await drop(page, d);
    const sc = await row(page, 'Project scan');
    check(r.verdict === 'review' && sc && sc.status === 'warn' && /main\.go/.test(sc.text) && /needs attention/.test(await page.locator('#rdy-n').textContent()), 'main.go too large to read: the page shows an incomplete scan that names it, not "ready"');
    check(errors.length === 0, 'main.go too large to read: no page errors'); await page.close(); }

  // What might stop the install comes before a database that is known to be missing
  { const d = make('yarnapp', { 'package.json': JSON.stringify({ scripts: { start: 'node server.js' }, dependencies: { express: '4', pg: '8' } }), 'bun.lock': '', 'server.js': 'require("express")().listen(process.env.PORT)' });
    const { page } = await newPage(d); await page.click('.mswitch button[data-mode="easy"]'); await drop(page, d);
    const box = await page.locator('#rdy-first').textContent();
    check(/^Check first: npm, not Bun \(dependencies\)/.test(box) && /Then, known to stop it: PostgreSQL connection \(configuration\)/.test(box), 'an install that may fail is shown before the missing database');
    await page.close(); }

  // A temporary PostgreSQL for CI tests: recommended when detected, added only when the developer ticks it
  { const { page, errors } = await newPage(P.django);
    await page.click('.mswitch button[data-mode="easy"]');
    await drop(page, P.django);
    const box = page.locator('#rdy-db [data-db="postgres"]');
    check(await box.isVisible() && /PostgreSQL detected/.test(await box.textContent()) && /Recommended/.test(await box.textContent()), 'test database: PostgreSQL detected, temporary database recommended');
    check(/No production database is created or modified/.test(await box.textContent()), 'test database: says no production database is touched');
    check(!(await page.locator('#rdy-cipg').isChecked()) && !(await page.evaluate(() => window.ppState())).cipg, 'test database: recommended, never switched on by itself');
    check(!/cipg/.test(await page.locator('#r-one').textContent()), 'test database: not in the install command until chosen');
    await page.check('#rdy-cipg'); await page.waitForTimeout(200);
    check((await page.evaluate(() => window.ppState())).cipg === true && /cipg=1/.test(await page.locator('#r-one').textContent()), 'test database: ticking it adds it to the generated pipeline');
    await page.click('.mswitch button[data-mode="pro"]');
    check(await page.locator('#ct-cipg').isChecked() && /PostgreSQL 16/.test(await page.locator('#testdb-note').textContent()), 'Customize: database type and version shown (' + await page.locator('#testdb-note').textContent() + ')');
    await page.selectOption('#f-pgver', '17'); await page.waitForTimeout(100);
    check((await page.evaluate(() => window.ppState())).pgver === '17' && /pgver=17/.test(await page.locator('#c-one').textContent()), 'Customize: the PostgreSQL version can be chosen');
    check(!(await page.locator('#ct-cimysql').isChecked()) && !(await page.locator('#ct-ciredis').isChecked()), 'Customize: MySQL and Redis offered, off (not detected in this project)');
    await page.uncheck('#ct-cipg'); await page.waitForTimeout(300);
    check(!(await page.evaluate(() => window.ppState())).cipg && !(await page.locator('#rdy-cipg').isChecked()), 'Customize: unticking switches it off, and the readiness checkbox follows');
    check(errors.length === 0, 'test database: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }

  // MySQL and Redis: each recommended on its own, chosen one at a time
  { const { page, errors } = await newPage(P.mysqlredis);
    await page.click('.mswitch button[data-mode="easy"]');
    await drop(page, P.mysqlredis);
    for (const [id, key] of [['mysql', 'cimysql'], ['redis', 'ciredis']]) {
      const t = await page.locator('#rdy-db [data-db="' + id + '"]').textContent();
      check(/detected/.test(t) && /Recommended/.test(t) && !(await page.locator('#rdy-' + key).isChecked()), id + ': detected and recommended, not switched on');
    }
    await page.check('#rdy-ciredis'); await page.waitForTimeout(200);
    let st = await page.evaluate(() => window.ppState());
    check(st.ciredis && !st.cimysql && /ciredis=1/.test(await page.locator('#r-one').textContent()) && !/cimysql/.test(await page.locator('#r-one').textContent()), 'several services: each one chosen individually (Redis on, MySQL still off)');
    await page.check('#rdy-cimysql'); await page.waitForTimeout(200);
    await page.click('.mswitch button[data-mode="pro"]');
    const note = await page.locator('#testdb-note').textContent();
    check(/MySQL 8\.4 and Redis 7/.test(note) && /MYSQL_\*/.test(note) && /REDIS_URL and REDIS_\* point at them/.test(note) && await page.locator('#ct-cimysql').isChecked() && await page.locator('#ct-ciredis').isChecked(), 'Customize: both shown with their versions (' + note + ')');
    await page.selectOption('#f-mysqlver', '8.0'); await page.waitForTimeout(100);
    check((await page.evaluate(() => window.ppState())).mysqlver === '8.0', 'Customize: the MySQL version can be chosen');
    check(errors.length === 0, 'MySQL and Redis: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }

  // MongoDB: offered for Node.js (and Python), with its own account; for other languages, said not to be available
  { const { page, errors } = await newPage(P.mongo);
    await page.click('.mswitch button[data-mode="easy"]');
    await drop(page, P.mongo);
    const t = await page.locator('#rdy-db [data-db="mongo"]').textContent();
    check(/MongoDB detected/.test(t) && /Recommended/.test(t) && !(await page.locator('#rdy-cimongo').isChecked()), 'mongo: detected and recommended, not switched on');
    await page.check('#rdy-cimongo'); await page.waitForTimeout(200);
    check((await page.evaluate(() => window.ppState())).cimongo === true && /cimongo=1/.test(await page.locator('#r-one').textContent()), 'mongo: ticking it adds it to the generated pipeline');
    await page.click('.mswitch button[data-mode="pro"]');
    const note = await page.locator('#testdb-note').textContent();
    check(await page.locator('#ct-cimongo').isVisible() && /MongoDB 8\.0/.test(note) && /MONGODB_URI/.test(note), 'Customize: MongoDB shown with its version and the names it sets (' + note + ')');
    await page.selectOption('#f-mongover', '7.0'); await page.waitForTimeout(100);
    check((await page.evaluate(() => window.ppState())).mongover === '7.0', 'Customize: the MongoDB version can be chosen');
    await page.click('#s-lang-go'); await page.waitForTimeout(200);
    const lg = await page.evaluate(() => [window.ppState().lang, document.getElementById('s-lang-go').disabled]);
    check(!(await page.locator('#ct-cimongo').isVisible()) && await page.locator('#ct-cipg').isVisible(), 'Customize: MongoDB not offered for Go (PostgreSQL still is; ' + lg + ')');
    check(errors.length === 0, 'MongoDB: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }
  { const { page, errors } = await newPage(P.gomongo);
    await page.click('.mswitch button[data-mode="easy"]');
    await drop(page, P.gomongo);
    const t = await page.locator('#rdy-db [data-db="mongo"]').textContent().catch(() => '');
    check(/isn't available for Go projects yet: it is for Node\.js and Python/.test(t) && !(await page.locator('#rdy-cimongo').count()), 'mongo in a Go project: said to be for Node.js and Python, no checkbox (' + t + ')');
    check(errors.length === 0, 'MongoDB in Go: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }

  // Back from an example: your project's check returns as it was, without choosing the folder again
  { const { page, errors } = await newPage(P.django);
    await drop(page, P.django);
    await page.locator('#ex-b button', { hasText: 'Ready' }).click(); await page.waitForTimeout(300);
    check(/^Nothing that PipelinePass can see needs attention/.test(await page.locator('#rdy-n').textContent()) && await page.locator('#rdy-back').textContent() === 'Return to my project', 'example over your project: Return to my project offered');
    check(await page.locator('#rdy-go').textContent() === 'Continue with my settings', 'while an example is shown, the button says it continues with your settings');
    await page.click('#ex-b button[data-ex="go"]'); await page.waitForTimeout(300);
    await page.click('#rdy-back'); await page.waitForTimeout(200);
    check(/PostgreSQL required/.test((await row(page, 'Database')).text) && /SECRET_KEY/.test((await row(page, 'Environment variables')).text), 'Return to my project: your project\'s report is back, after two examples');
    check(await page.locator('#rdy-ex').isHidden() && await page.locator('#rdy-back').isHidden() && await page.locator('#ex-b button[aria-pressed="true"]').count() === 0, 'Return to my project: the example note and button are gone');
    check(/Django/.test(await page.locator('#found').textContent()), 'Return to my project: what was detected in your folder is shown again');
    check(await page.locator('#rdy-go').textContent() === 'Generate pipeline', 'Return to my project: the button is Generate pipeline again');
    await page.check('#rdy-cipg'); await page.waitForTimeout(200);
    check((await page.evaluate(() => window.ppState())).cipg === true, 'after returning, the report works as before (checkboxes change your settings)');
    check(errors.length === 0, 'Return to my project: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }
  { const { page } = await newPage(P.django);
    await page.locator('#ex-b button', { hasText: 'Django' }).click(); await page.waitForTimeout(300);
    check(await page.locator('#rdy-back').textContent() === 'Close the example', 'no project of yours checked yet: Close the example');
    await page.click('#rdy-back'); await page.waitForTimeout(200);
    check(await page.locator('#rdy').isHidden(), 'Close the example: the report closes');
    await page.close(); }

  // The hero leads with readiness; examples work without a folder and change nothing
  { const { page, errors } = await newPage(P.django);
    check(/Is your application ready to deploy\?/.test(await page.locator('.hero h1').textContent()), 'hero: asks whether your application is ready to deploy');
    check(await page.locator('#cta-check').getAttribute('href') === '#check' && await page.locator('#cta-gen').getAttribute('href') === '#start', 'hero: Check my application and Generate a pipeline');
    check(/No account required/.test(await page.locator('.hero .priv').textContent()), 'hero: free, no account, code stays on your computer');
    await page.click('.mswitch button[data-mode="easy"]');
    check(await page.locator('#drop-pick').isVisible(), 'Quick start: Choose folder is visible (every browser: picker or folder field)');
    check(await page.locator('#ex-b button').count() === 4, 'four example projects offered');
    const before = JSON.stringify(await page.evaluate(() => window.ppState()));
    await page.locator('#ex-b button', { hasText: 'Django' }).click(); await page.waitForTimeout(300);
    check(await page.locator('#rdy').isVisible() && /PostgreSQL required/.test((await row(page, 'Database')).text) && /missing/.test((await row(page, 'Environment variables')).text), 'Django example: PostgreSQL and missing settings shown');
    check(/Example project "shop"/.test(await page.locator('#rdy-ex').textContent()), 'Django example: labelled as an example');
    check(await page.locator('#rdy-cipg').isDisabled(), 'Django example: the test database is shown, but an example changes nothing');
    check(JSON.stringify(await page.evaluate(() => window.ppState())) === before, 'trying an example leaves your own settings unchanged');
    await page.locator('#ex-b button', { hasText: 'no lockfile' }).click(); await page.waitForTimeout(300);
    check(/No lockfile/.test((await row(page, 'Dependencies')).text), 'Node example: missing lockfile shown');
    await page.locator('#ex-b button', { hasText: 'port' }).click(); await page.waitForTimeout(300);
    check(/80/.test((await row(page, 'Deployment port')).text) && /main\.go/.test((await row(page, 'Deployment port')).text), 'Go example: the port written in the code shown');
    await page.locator('#ex-b button', { hasText: 'Ready' }).click(); await page.waitForTimeout(300);
    check(/^Nothing that PipelinePass can see needs attention/.test(await page.locator('#rdy-n').textContent()), 'ready example: nothing needs attention (' + await page.locator('#rdy-n').textContent() + ')');
    check(JSON.stringify(await page.evaluate(() => window.ppState())) === before, 'after four examples, your settings are still unchanged');
    await page.click('.mswitch button[data-mode="pro"]');
    check(await page.locator('#ex-b').isVisible() && await page.locator('#rdy').isVisible(), 'Customize: examples and the readiness table are there too');
    check(errors.length === 0, 'examples: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }

  // Tests that need Google Cloud settings
  { const { page } = await newPage(P.cloud); await drop(page, P.cloud);
    const t = await row(page, 'Application tests'); check(t.status === 'warn' && /External service required/.test(t.text) && /GOOGLE_CLOUD_PROJECT/.test(t.text), 'cloud-dependent tests: flagged, the setting named');
    const r = await page.evaluate(() => window.ppReadiness());
    check(r.actions.some(a => /GOOGLE_CLOUD_PROJECT/.test(a.text) && /CI provider/.test(a.text)), 'cloud-dependent tests: says to set it in CI, never to skip the tests');
    await page.close(); }

  // A port written in the code
  { const { page } = await newPage(P.port80); await drop(page, P.port80);
    check(String((await page.evaluate(() => window.ppState())).port) === '80', 'port written in the code: the generated files use it (80)');
    const p = await row(page, 'Deployment port'); check(p.status === 'ok' && /80/.test(p.text) && /main\.go/.test(p.text), 'port written in the code: shown with the file');
    await page.close(); }

  // Several programs: the user chooses
  { const { page } = await newPage(P.multi); await drop(page, P.multi);
    const e = await row(page, 'Application entry point'); check(e.status === 'warn' && /2 programs: choose one/.test(e.text), 'several Go programs: the user is asked to choose');
    await page.locator('#rdy-pick button', { hasText: './api/services/sales' }).click();
    const st = await page.evaluate(() => window.ppState());
    check(st.gomain === './api/services/sales' && st.fw === 'custom', 'several Go programs: choosing one sets the build path');
    check(await page.locator('#rdy-pick button[aria-pressed=true]').textContent() === './api/services/sales', 'several Go programs: the choice is shown');
    await page.close(); }

  // No lockfile
  { const { page } = await newPage(P.nolock); await drop(page, P.nolock);
    const d = await row(page, 'Dependencies'); check(d.status === 'warn' && /No lockfile/.test(d.text), 'no package-lock.json: flagged');
    check(/never forces|PipelinePass never forces/.test(JSON.stringify(await page.evaluate(() => window.ppReadiness().checks))), 'no package-lock.json: says it never forces the install');
    await page.close(); }

  // A Flask application factory
  { const { page } = await newPage(P.factory); await drop(page, P.factory);
    check((await page.evaluate(() => window.ppState())).start.endsWith(' flaskr:create_app()'), 'Flask application factory: gunicorn calls flaskr:create_app()');
    await page.close(); }

  // Flask entry points: what gunicorn runs, and the readiness row says Detected (not "Assumed") when it's found
  const FL = 'from flask import Flask\n', REQ = 'flask\ngunicorn\n';
  const flaskCases = [
    ['app.py with app = Flask(...)', { 'app.py': FL + '\napp = Flask(__name__)\n' }, 'app:app'],
    ['app.py with create_app()', { 'app.py': FL + '\n\ndef create_app():\n    app = Flask(__name__)\n    return app\n' }, 'app:create_app()'],
    ['app.py with make_app()', { 'app.py': FL + '\n\ndef make_app(config=None):\n    return Flask(__name__)\n' }, 'app:make_app()'],
    ['wsgi.py with the application', { 'wsgi.py': 'from shop import create_app\n\napp = create_app()\n', 'shop/__init__.py': FL + '\ndef create_app():\n    return Flask(__name__)\n' }, 'wsgi:app'],
    ['wsgi.py next to app.py', { 'app.py': FL + '\napp = Flask(__name__)\n', 'wsgi.py': 'from app import app\n' }, 'wsgi:app'],
    ['a package with create_app()', { 'shop/__init__.py': FL + '\n\ndef create_app():\n    return Flask(__name__)\n', 'shop/views.py': '' }, 'shop:create_app()'],
    ['run.py using a package factory', { 'run.py': 'from shop import create_app\n\napp = create_app()\n', 'shop/__init__.py': FL + '\ndef create_app():\n    return Flask(__name__)\n' }, 'run:app'],
  ];
  for (const [what, files, want] of flaskCases) {
    const d = make('flask-' + what.replace(/\W+/g, '-'), Object.assign({ 'requirements.txt': REQ }, files));
    const { page } = await newPage(d); await drop(page, d);
    const start = (await page.evaluate(() => window.ppState())).start, r = await row(page, 'Application entry point');
    check(start === 'gunicorn --bind 0.0.0.0:8000 ' + want && r.status === 'ok' && /Detected/.test(r.text), 'Flask, ' + what + ': ' + want + ', detected (got ' + start + '; ' + r.text + ')');
    await page.close();
  }
  // Two separate definitions: PipelinePass asks instead of guessing
  for (const [what, files, list] of [
    ['app.py and server.py each create an app', { 'app.py': FL + 'app = Flask(__name__)\n', 'server.py': FL + 'def create_app():\n    return Flask(__name__)\n' }, /app:app, server:create_app\(\)/],
    ['two packages with create_app()', { 'api/__init__.py': FL + 'def create_app():\n    return Flask(__name__)\n', 'admin/__init__.py': FL + 'def create_app():\n    return Flask(__name__)\n' }, /(api|admin):create_app\(\), (api|admin):create_app\(\)/]]) {
    const d = make('flask-' + what.replace(/\W+/g, '-'), Object.assign({ 'requirements.txt': REQ }, files));
    const { page } = await newPage(d); await drop(page, d);
    const r = await row(page, 'Application entry point');
    check(r.status === 'warn' && /2 possible entry points: choose one/.test(r.text) && list.test(r.text), 'Flask, ' + what + ': asks to choose (' + r.text + ')');
    await page.click('#rdy-review');
    check(/won't guess/.test(await page.locator('#rdy-d').textContent()), 'Flask, ' + what + ': the details say what to set');
    await page.close();
  }
  // The factory sample CI builds and starts as a container (tools/emit.js python-factory) gets this exact command
  { const d = path.join(ROOT, 'examples', 'python-factory');
    const { page } = await newPage(d); await drop(page, d);
    check((await page.evaluate(() => window.ppState())).start === 'gunicorn --bind 0.0.0.0:8000 app:create_app()', 'examples/python-factory: detected as app:create_app(), the command its CI image starts with');
    await page.close(); }
  // Real projects from Benchmark 4 (tests/realworld): their shapes, written here
  const detected = async (name, files) => {
    const d = make(name, files); const { page } = await newPage(d); await drop(page, d);
    const st = await page.evaluate(() => window.ppState()), r = await row(page, 'Application entry point'), found = await page.locator('#found').textContent();
    await page.close(); return { st, r, found };
  };
  // A start script that runs pm2 in the background (danielfsousa/express-rest-boilerplate): start the file instead
  { const pj = sc => JSON.stringify({ name: 'api', scripts: { start: sc }, dependencies: { express: '^4.21.0', pm2: '^5.4.0' } });
    let { st, found } = await detected('pp-pm2', { 'package.json': pj('cross-env NODE_ENV=production pm2 start ./src/index.js'), 'yarn.lock': '', 'src/index.js': 'require("express")().listen(process.env.PORT);\n' });
    check(st.start === 'node src/index.js' && /runs pm2 in the background/.test(found), 'pm2 start ./src/index.js: starts node src/index.js, and says why (got ' + st.start + ')');
    ({ st } = await detected('pp-pm2rt', { 'package.json': pj('pm2-runtime start src/index.js'), 'src/index.js': 'require("express")().listen(process.env.PORT);\n' }));
    check(st.start === 'npm start', 'pm2-runtime stays in the foreground: npm start, as before (got ' + st.start + ')'); }
  // The readiness report follows Customize: a change of settings recomputes it, and changing back restores it
  { const d = make('pp-dj40', { 'manage.py': 'import os\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "shop.settings")\n', 'requirements.txt': 'Django==4.0.10\ngunicorn\n',
      'shop/__init__.py': '', 'shop/wsgi.py': 'from django.core.wsgi import get_wsgi_application\napplication = get_wsgi_application()\n', 'shop/settings.py': 'ALLOWED_HOSTS = ["*"]\n' });
    const { page, errors } = await newPage(d); await drop(page, d);
    const rep = () => page.evaluate(() => { const r = window.ppReadiness(); return { verdict: r.verdict, dj: r.checks.filter(x => /^Django 4\.0 on Python/.test(x.label)).map(x => x.label + ':' + x.status) }; });
    let r = await rep();
    check(r.dj.join() === 'Django 4.0 on Python 3.12:config' && r.verdict !== 'unsupported', 'Customize: Django 4.0 on Python 3.12 is a note (' + r.dj + ')');
    await page.click('.mswitch button[data-mode="pro"]');
    await page.selectOption('#f-pyver', '3.13'); await page.waitForTimeout(200);
    r = await rep();
    check(r.dj.join() === 'Django 4.0 on Python 3.13:unsupported' && r.verdict === 'unsupported' && /pyver=3\.13/.test(await page.locator('#c-one').textContent()), 'Customize: choosing Python 3.13 updates the report to a stop, as loading it with 3.13 does (' + r.dj + ')');
    await page.selectOption('#f-pyver', '3.12'); await page.waitForTimeout(200);
    r = await rep();
    check(r.dj.join() === 'Django 4.0 on Python 3.12:config' && r.verdict !== 'unsupported', 'Customize: back to Python 3.12, the stop goes and the note returns (' + r.dj + ')');
    check(errors.length === 0, 'Customize and readiness: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }
  { const d = make('pp-pm2c', { 'package.json': JSON.stringify({ name: 'api', scripts: { start: 'cross-env NODE_ENV=production pm2 start ./src/index.js' }, dependencies: { express: '^4.21.0', pm2: '^5.4.0' } }), 'package-lock.json': '{}', 'src/index.js': 'require("express")().listen(process.env.PORT);\n' });
    const { page, errors } = await newPage(d); await drop(page, d);
    const pm = () => page.evaluate(() => { const r = window.ppReadiness(); return { verdict: r.verdict, stop: r.checks.some(x => / in the background$/.test(x.label) && x.status === 'unsupported') }; });
    let e = await row(page, 'Application entry point'), r = await pm();
    check(e.status === 'ok' && /Detected · automatically corrected/.test(e.text) && /node src\/index\.js/.test(e.text) && /pm2 in the background/.test(e.text) && !/Assumed/.test(e.text) && !r.stop, 'pm2: entry point detected and automatically corrected, with the reason (' + e.text + ')');
    await page.click('.mswitch button[data-mode="pro"]');
    await page.fill('#f-start', 'npm start'); await page.waitForTimeout(600);
    e = await row(page, 'Application entry point'); r = await pm();
    check(r.stop && r.verdict === 'unsupported' && e.status === 'block' && /container would stop/.test(e.text), 'Customize: start command changed back to npm start, the pm2 stop appears (' + e.text + ')');
    await page.fill('#f-start', 'node src/index.js'); await page.waitForTimeout(600);
    e = await row(page, 'Application entry point'); r = await pm();
    check(!r.stop && e.status === 'ok' && /automatically corrected/.test(e.text), 'Customize: back to node src/index.js, the stop goes and the corrected entry point returns');
    check(errors.length === 0, 'pm2 and Customize: no page errors' + (errors.length ? ' (' + errors[0] + ')' : ''));
    await page.close(); }
  // Dependencies on one line in pyproject.toml (dependencies = ["flask"]), the app in a package
  { const { st, r } = await detected('pp-oneline', { 'pyproject.toml': '[project]\nname = "js_example"\ndescription = "Requests to Flask."\ndependencies = ["flask"]\n', 'js_example/__init__.py': FL + '\napp = Flask(__name__)\n\nfrom js_example import views\n', 'js_example/views.py': '', 'tests/test_js.py': '' });
    check(st.fw === 'flask' && st.start === 'gunicorn --bind 0.0.0.0:8000 js_example:app' && r.status === 'ok', 'Flask listed on one line in pyproject.toml, app in a package: js_example:app (got ' + st.fw + ', ' + st.start + ')'); }
  for (const [what, files, want] of [
    ['main.py with app = FastAPI()', { 'main.py': 'from fastapi import FastAPI\n\napp = FastAPI()\n' }, 'main:app'],
    ['app.py with a typed app', { 'app.py': 'import fastapi\n\napp: fastapi.FastAPI = fastapi.FastAPI()\n' }, 'app:app'],
    ['a package building it in create_app()', { 'svc/__init__.py': '', 'svc/main.py': 'from fastapi import FastAPI\n\ndef create_app() -> FastAPI:\n    app = FastAPI()\n    return app\n\n\napp = create_app()\n' }, 'svc.main:app'],
    ['app/main.py', { 'app/__init__.py': '', 'app/main.py': 'from fastapi import FastAPI\napi = FastAPI()\n' }, 'app.main:api']]) {
    const { st, r } = await detected('fa-' + what.replace(/\W+/g, '-'), Object.assign({ 'requirements.txt': 'fastapi\nuvicorn\n' }, files));
    check(st.fw === 'fastapi' && st.start === 'uvicorn ' + want + ' --host 0.0.0.0 --port 8000' && r.status === 'ok' && /Detected/.test(r.text), 'FastAPI, ' + what + ': ' + want + ' (got ' + st.start + '; ' + r.text + ')');
  }
  { const d = make('fa-two', { 'requirements.txt': 'fastapi\n', 'api/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n', 'admin/main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' });
    const { page } = await newPage(d); await drop(page, d); const r = await row(page, 'Application entry point');
    check(r.status === 'warn' && /2 possible entry points/.test(r.text), 'FastAPI, two packages each creating an app: asks to choose');
    await page.click('#rdy-review'); check(/uvicorn (api|admin)\.main:app --host 0\.0\.0\.0 --port 8000/.test(await page.locator('#rdy-d').textContent()), 'FastAPI, two apps: the example is a uvicorn command');
    await page.close(); }
  // Python's version from the project
  for (const [what, files, want, from] of [
    ['.python-version 3.14', { '.python-version': '3.14\n' }, '3.14', '.python-version'],
    ['requires-python >=3.13', { 'pyproject.toml': '[project]\nname = "x"\nrequires-python = ">=3.13"\ndependencies = ["fastapi"]\n' }, '3.13', 'requires-python'],
    ['.python-version 3.13 below requires-python >=3.14', { '.python-version': '3.13\n', 'pyproject.toml': '[project]\nname = "x"\nrequires-python = ">=3.14"\ndependencies = ["fastapi"]\n' }, '3.14', 'requires-python'],
    ['.python-version 3.11', { '.python-version': '3.11\n' }, '3.12', ''],
    ['nothing said', {}, '3.12', '']]) {
    const { st, found } = await detected('pyv-' + what.replace(/\W+/g, '-'), Object.assign({ 'requirements.txt': 'fastapi\n', 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' }, files));
    check(st.pyver === want && (from ? found.includes('Python ' + want + ' (from ' + from + ')') : /Python 3\.12/.test(found)), 'Python version, ' + what + ': ' + want + (from ? ' from ' + from : ', the default') + ' (got ' + st.pyver + '; ' + found + ')');
  }
  { const d = make('pyv-customize', { 'requirements.txt': 'fastapi\n', '.python-version': '3.13\n', 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' });
    const { page } = await newPage(d); await drop(page, d);
    await page.click('.mswitch button[data-mode="pro"]');
    check(await page.locator('#f-pyver').inputValue() === '3.13' && await page.locator('#w-pyver').getAttribute('hidden') === null, 'Customize: the detected Python version is selected');
    await page.selectOption('#f-pyver', '3.14'); await page.waitForTimeout(100);
    check((await page.evaluate(() => window.ppState())).pyver === '3.14' && /pyver=3\.14/.test(await page.locator('#c-one').textContent()), 'Customize: another Python version can be chosen, and is in the command');
    await page.close(); }
  // The sample CI builds with Python 3.14 (tools/emit.js python-pyver) is detected exactly as CI builds it
  { const d = path.join(ROOT, 'examples', 'python-pyver');
    const { page } = await newPage(d); await drop(page, d); const st = await page.evaluate(() => window.ppState());
    check(st.pyver === '3.14' && st.start === 'uvicorn svc.main:app --host 0.0.0.0 --port 8000', 'examples/python-pyver: Python 3.14 and svc.main:app, as its CI build uses (got ' + st.pyver + ', ' + st.start + ')');
    await page.close(); }
  // A Spring (not Spring Boot) project whose pom only links to Spring Boot in a comment: built as plain Maven
  { const { st } = await detected('spring-comment', { 'pom.xml': '<project>\n  <!-- versions: https://github.com/spring-projects/spring-boot/blob/main/gradle.properties -->\n  <packaging>jar</packaging>\n</project>\n', 'src/main/java/A.java': 'class A {}\n' });
    check(st.lang === 'java' && st.fw === 'maven', 'pom.xml mentioning spring-boot only in a comment: Maven, not Spring Boot (got ' + st.fw + ')'); }
  { const { st } = await detected('spring-boot', { 'pom.xml': '<project>\n  <parent><artifactId>spring-boot-starter-parent</artifactId></parent>\n</project>\n', 'src/main/java/A.java': 'class A {}\n' });
    check(st.fw === 'spring', 'pom.xml with spring-boot-starter-parent: Spring Boot'); }
  // A development build: the release check says so and links the newest verification of dev
  for (const [what, body, want] of [
    ['passed', { ok: true, dev: true, version: '0.15.1-dev', branch: 'dev', sha: 'a'.repeat(40), conclusion: 'success', url: 'https://github.com/D4LL457297/pipelinepass/actions/runs/90', at: new Date(Date.now() - 3600e3).toISOString() }, /Development build.*v0\.15\.1-dev, not a release.*latest verification of the dev branch passed.*aaaaaaa/],
    ['unavailable', { ok: false, dev: true, version: '0.15.1-dev', why: 'unreachable' }, /Development build.*not a release.*unavailable right now/]]) {
    const page = await browser.newPage();
    await page.route('**/verified', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }));
    await page.goto(url);
    const t = page.locator('#t-run'); await t.waitFor({ state: 'attached' }); await page.waitForFunction(() => !document.getElementById('t-run').hidden);
    const text = await t.textContent(), cls = await t.getAttribute('class'), href = await t.locator('a').last().getAttribute('href');
    check(want.test(text) && /\bdev\b/.test(cls) && !/unavailable/.test(what === 'passed' ? text : '') && (what === 'passed' ? href === body.url : /branch%3Adev/.test(href)), 'dev build, verification ' + what + ': ' + text);
    check(await page.locator('#vb b').textContent() === '✓', 'dev build, verification ' + what + ': the "How this stack is tested" badge is unchanged');
    await page.close();
  }
} finally { await browser.close(); server.close(); fs.rmSync(W, { recursive: true, force: true }); }
console.log(failed ? failed + ' check(s) failed' : 'all readiness checks passed');
process.exit(failed ? 1 : 0);
