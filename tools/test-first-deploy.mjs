// First-deployment failures found in real projects (tests/realworld, Benchmark 4), each turned into a rule:
// what the generated files do, and what the readiness check says before the first deploy.
//   node tools/test-first-deploy.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const K = require('../gen.js');
let failed = 0;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + what); if (!ok) failed++; };
// readiness() on files given here, as the page hands it a scanned folder
const rd = (cfg, files, det) => K.readiness(cfg, Object.assign({ lang: cfg.lang }, det || {}), { files, paths: Object.keys(files) });
const row = (r, name) => r.summary.find(x => x.check === name);
const has = (r, label) => r.checks.find(x => x.label === label || (label instanceof RegExp && label.test(x.label)));

// ---- Python's version follows the project
{
  const g = K.generate({ lang: 'python', fw: 'fastapi', ci: 'github', pyver: '3.14' });
  check(/^FROM python:3\.14-slim AS wheels$/m.test(g.files.Dockerfile) && /^FROM python:3\.14-slim$/m.test(g.files.Dockerfile) && !/python:3\.12/.test(g.files.Dockerfile), 'pyver 3.14: both Dockerfile stages use Python 3.14');
  check(/python-version: "3\.14"/.test(g.files['.github/workflows/ci.yml']) && !/3\.12/.test(g.files['.github/workflows/ci.yml']), 'pyver 3.14: setup-python on GitHub uses 3.14');
  for (const ci of ['gitlab', 'bitbucket', 'jenkins']) {
    const f = Object.entries(K.generate({ lang: 'python', ci, pyver: '3.13' }).files).find(([k]) => /gitlab-ci|bitbucket|Jenkinsfile/.test(k))[1];
    check(/python:3\.13\b/.test(f) && !/python:3\.12\b/.test(f), 'pyver 3.13: the ' + ci + ' test image is python:3.13');
  }
  check(/^FROM python:3\.12-slim$/m.test(K.generate({ lang: 'python' }).files.Dockerfile), 'no pyver: Python 3.12, as before');
  check(K.normalize({ lang: 'python', pyver: '2.7' }).pyver === '3.12' && K.normalize({ lang: 'node', pyver: '3.14' }).pyver === '3.12', 'pyver: an unknown version, or another language, falls back to 3.12');
  check(JSON.stringify(K.query({ lang: 'node', pyver: '3.14' })).indexOf('pyver') < 0 && K.query({ lang: 'python', pyver: '3.14' }).some(([k, v]) => k === 'pyver' && v === '3.14'), 'pyver: in the one-line command only for Python');
  const pyp = v => ({ 'pyproject.toml': '[project]\nname = "x"\nrequires-python = ">=' + v + '"\ndependencies = ["fastapi"]\n', 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' });
  let r = rd({ lang: 'python', fw: 'fastapi' }, pyp('3.13'));
  check(has(r, 'Python 3.13 required') && has(r, 'Python 3.13 required').status === 'unsupported' && /Choose Python 3\.13 under Customize/.test(JSON.stringify(r.actions)), 'requires-python >=3.13 with Python 3.12 chosen: blocked, with the fix');
  r = rd({ lang: 'python', fw: 'fastapi', pyver: '3.13' }, pyp('3.13'));
  check(!r.checks.some(x => /^Python 3/.test(x.label) && x.status !== 'ready') && has(r, 'Python 3.13 detected'), 'requires-python >=3.13 with Python 3.13 chosen: nothing to say, and Python 3.13 is named');
  r = rd({ lang: 'python', fw: 'fastapi', pyver: '3.14' }, pyp('3.15'));
  check(has(r, 'Python 3.15') && has(r, 'Python 3.15').status === 'unsupported', 'requires-python >=3.15: newer than PipelinePass has, blocked');
  r = rd({ lang: 'python', fw: 'fastapi' }, Object.assign(pyp('3.10'), { '.python-version': '3.14\n' }));
  check(has(r, 'Python 3.14') && /choose 3\.14 under Customize/.test(has(r, 'Python 3.14').detail), '.python-version 3.14 with 3.12 chosen: says to choose 3.14');
}

// ---- Go: a failing `go list` fails the step, instead of reading as "no tests"
{
  const ci = K.generate({ lang: 'go', ci: 'gitlab' }).files['.gitlab-ci.yml'];
  check(/- PP_GOTESTS="\$\(GOTOOLCHAIN=auto go list .*\)" \|\| exit \$\?; if \[ -z "\$PP_GOTESTS" \]; then/.test(ci), 'Go: a go list failure exits with its status, on the same line as its use (GitHub runs each line as its own step)');
  check(/go list -buildvcs=false -f/.test(ci) && !/go (vet|test) -buildvcs/.test(ci), 'Go: go list skips the version stamp (git refuses a checkout another user owns); vet and test are unchanged');
  const gh = K.generate({ lang: 'go', ci: 'github' }).files['.github/workflows/ci.yml'];
  check(/run: PP_GOTESTS=.*\|\| exit \$\?; if \[ -z "\$PP_GOTESTS" \]/.test(gh), 'Go on GitHub: the variable is set and used in one step');
}

// ---- Java: a Quarkus build (target/quarkus-app) runs, on PipelinePass's port
{
  const d = K.generate({ lang: 'java', fw: 'maven' }).files.Dockerfile;
  check(/if \[ -f target\/quarkus-app\/quarkus-run\.jar \]; then cp -r target\/quarkus-app\/\. \/out\/ && mv \/out\/quarkus-run\.jar \/out\/app\.jar/.test(d) && /else cp target\/\*\.jar \/out\/app\.jar; fi/.test(d), 'Maven: a Quarkus app folder, or the one jar, becomes /out/app.jar');
  check(/QUARKUS_HTTP_PORT=8080/.test(d) && /COPY --from=build \/out\/ \.\//.test(d), 'Maven: Quarkus listens on the port, and the whole app folder is copied');
  check(/SERVER_PORT=8080/.test(K.generate({ lang: 'java', fw: 'spring' }).files.Dockerfile), 'Spring Boot: SERVER_PORT as before');
}

// ---- Django: ALLOWED_HOSTS
{
  const dj = settings => ({ 'manage.py': 'import django\n', 'requirements.txt': 'Django==5.1\ngunicorn\n', 'shop/__init__.py': '', 'shop/wsgi.py': '', 'shop/settings.py': 'import os\n' + settings });
  let r = rd({ lang: 'python', fw: 'django' }, dj('ALLOWED_HOSTS = os.environ.get("ALLOWED_HOSTS", "").split(",")\n'));
  check(row(r, 'Environment variables').status === 'warn' && /ALLOWED_HOSTS/.test(row(r, 'Environment variables').detail) && /HTTP 400/.test(has(r, 'ALLOWED_HOSTS').detail), 'Django, ALLOWED_HOSTS from the environment: a setting to set, saying why');
  r = rd({ lang: 'python', fw: 'django' }, dj('if v := os.getenv("DJANGO_ALLOWED_HOSTS"):\n    ALLOWED_HOSTS = v.split(",")\nelse:\n    ALLOWED_HOSTS = ["localhost"]\n'));
  check(has(r, 'DJANGO_ALLOWED_HOSTS') && has(r, 'DJANGO_ALLOWED_HOSTS').status === 'missing', 'Django, ALLOWED_HOSTS from the environment with a local fallback: still to set');
  r = rd({ lang: 'python', fw: 'django', host: 'shop.example.org' }, dj('ALLOWED_HOSTS = ["localhost", "127.0.0.1"]\n'));
  check(has(r, 'Django ALLOWED_HOSTS') && /Add shop\.example\.org/.test(has(r, 'Django ALLOWED_HOSTS').detail) && row(r, 'Docker compatibility').status === 'warn', 'Django, ALLOWED_HOSTS with only local hosts: add the domain');
  r = rd({ lang: 'python', fw: 'django' }, dj('ALLOWED_HOSTS = []\n'));
  check(has(r, 'Django ALLOWED_HOSTS') && /an empty list/.test(has(r, 'Django ALLOWED_HOSTS').detail) && /your domain/.test(has(r, 'Django ALLOWED_HOSTS').detail), 'Django, ALLOWED_HOSTS empty: add the domain');
  r = rd({ lang: 'python', fw: 'django' }, dj('ALLOWED_HOSTS = ["*"]\n'));
  check(!has(r, 'Django ALLOWED_HOSTS') && !has(r, 'ALLOWED_HOSTS'), 'Django, ALLOWED_HOSTS = ["*"]: nothing to say');
  r = rd({ lang: 'python', fw: 'django' }, dj('ALLOWED_HOSTS = ["shop.example.org"]\n'));
  check(!has(r, 'Django ALLOWED_HOSTS'), 'Django, ALLOWED_HOSTS with a domain: nothing to say');
}

// ---- Node: packages downloaded from a registry other than npm's
{
  const lock = hosts => JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries(hosts.map((h, i) => ['node_modules/p' + i, { version: '1.0.0', resolved: 'https://' + h + '/p' + i + '/-/p' + i + '-1.0.0.tgz' }])) }, null, 2);
  const app = l => ({ 'package.json': '{"name":"x","dependencies":{"express":"4"},"scripts":{"start":"node index.js"}}', 'package-lock.json': l, 'index.js': '' });
  let r = rd({ lang: 'node', fw: 'express' }, app(lock(['registry.npmjs.org', 'npm.corp.example', 'npm.corp.example', 'registry.yarnpkg.com'])));
  check(has(r, 'Packages from npm.corp.example') && /2 packages from npm\.corp\.example/.test(has(r, 'Packages from npm.corp.example').detail) && row(r, 'Docker compatibility').status === 'warn', 'package-lock.json with a private registry: named, with how many packages');
  r = rd({ lang: 'node', fw: 'express' }, app(lock(['registry.npmjs.org', 'registry.npmjs.org'])));
  check(!has(r, /^Packages from/), 'package-lock.json from npm only: nothing to say');
  check(K.readinessWants('package-lock.json', 2 << 20) && !K.readinessWants('package-lock.json', 4 << 20) && !K.readinessWants('sub/package-lock.json', 300000), 'package-lock.json is read up to 3 MB, at the top of the project only');
}

// ---- Django pinned too old for the Python it's built with
{
  const dj = v => ({ 'manage.py': 'import django\n', 'requirements.txt': 'Django==' + v + '\nsix==1.10.0\n', 'shop/__init__.py': '', 'shop/wsgi.py': '', 'shop/settings.py': 'ALLOWED_HOSTS = ["*"]\n' });
  let r = rd({ lang: 'python', fw: 'django' }, dj('1.10.5'));
  check(has(r, 'Django 1.10 on Python 3.12') && has(r, 'Django 1.10 on Python 3.12').status === 'unsupported' && row(r, 'Docker compatibility').status === 'block', 'Django 1.10 pinned: stopped on Python 3.12 (it imports distutils), with the reason');
  check(!has(rd({ lang: 'python', fw: 'django' }, dj('4.2.16')), /on Python/), 'Django 4.2 pinned: fine on Python 3.12');
  check(has(rd({ lang: 'python', fw: 'django', pyver: '3.13' }, dj('4.0.10')), 'Django 4.0 on Python 3.13').status === 'unsupported' && /cgi, removed in Python 3\.13/.test(JSON.stringify(rd({ lang: 'python', fw: 'django', pyver: '3.13' }, dj('4.0.10')).checks)), 'Django 4.0 on Python 3.13: stopped (it imports cgi)');
  check(has(rd({ lang: 'python', fw: 'django' }, dj('4.0.10')), 'Django 4.0 on Python 3.12').status === 'config', 'Django 4.0 on Python 3.12: a note (unsupported there, but it may run)');
  check(has(rd({ lang: 'python', fw: 'django', pyver: '3.14' }, dj('5.1.4')), 'Django 5.1 on Python 3.14').status === 'config' && !has(rd({ lang: 'python', fw: 'django', pyver: '3.13' }, dj('5.1.4')), /on Python/), 'Django 5.1: fine on 3.13, a note on 3.14');
  check(!has(rd({ lang: 'python', fw: 'django' }, Object.assign(dj('x'), { 'requirements.txt': 'Django>=4.2\n' })), /on Python/), 'Django with a range: nothing to say');
}

// ---- Database tables a separate step creates: the container doesn't run it
{
  const tbl = r => has(r, 'Database tables');
  const djs = { 'manage.py': 'import django\n', 'requirements.txt': 'Django==5.1\n', 'shop/__init__.py': '', 'shop/wsgi.py': '', 'shop/settings.py': 'ALLOWED_HOSTS = ["*"]\nDATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": "db.sqlite3"}}\n' };
  let r = rd({ lang: 'python', fw: 'django' }, Object.assign({ 'orders/migrations/0001_initial.py': 'from django.db import migrations\n' }, djs));
  check(tbl(r) && /`python manage\.py migrate`/.test(tbl(r).detail) && has(r, 'SQLite') && row(r, 'Database').status === 'warn' && /python manage\.py migrate/.test(row(r, 'Database').detail), 'Django with migrations (and SQLite from its settings): migrate before the first request');
  r = rd({ lang: 'python', fw: 'django' }, djs);
  check(!tbl(r), 'Django without migrations: no tables to create');
  const fl = { 'requirements.txt': 'flask\nflask-sqlalchemy\n', 'app.py': 'from flask import Flask\napp = Flask(__name__)\nurl = "sqlite:///app.db"\n' };
  r = rd({ lang: 'python', fw: 'flask' }, Object.assign({ 'create_db.py': 'from app import db\ndb.create_all()\n' }, fl));
  check(tbl(r) && /`python create_db\.py`/.test(tbl(r).detail), 'Flask with create_db.py: run it first');
  r = rd({ lang: 'python', fw: 'flask' }, Object.assign({ 'models.py': 'with app.app_context():\n    db.create_all()\n' }, fl));
  check(!tbl(r), 'Flask creating its tables at startup (create_all): nothing to run');
  r = rd({ lang: 'python', fw: 'flask' }, Object.assign({ 'db.py': 'import click\n@click.command("init-db")\ndef init_db_command():\n    pass\n' }, fl));
  check(tbl(r) && /`flask init-db`/.test(tbl(r).detail), 'Flask with an init-db command: run it first');
  r = rd({ lang: 'python', fw: 'flask' }, Object.assign({ 'migrations/alembic.ini': '[alembic]\n' }, fl));
  check(tbl(r) && /`flask db upgrade`/.test(tbl(r).detail), 'Flask-Migrate: flask db upgrade first');
  const nd = { 'package.json': '{"name":"x","dependencies":{"express":"4","pg":"8"},"scripts":{"start":"node index.js"}}', 'package-lock.json': '{}', 'index.js': '' };
  r = rd({ lang: 'node', fw: 'express' }, Object.assign({ 'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n}\n', 'prisma/migrations/20260101_init/migration.sql': 'CREATE TABLE a ();\n' }, nd));
  check(tbl(r) && /`npx prisma migrate deploy`/.test(tbl(r).detail) && /then create its tables: npx prisma migrate deploy/.test(row(r, 'Database').detail), 'Prisma migrations: migrate deploy first, on the Database row too');
  r = rd({ lang: 'node', fw: 'express' }, nd);
  check(!tbl(r), 'Node app with no migrations: no tables to create');
}

// ---- A temporary MongoDB for CI tests (Node.js and Python), with an app account of its own
{
  const yaml = require('./node_modules/js-yaml');
  const job = lang => yaml.load(K.generate({ ci: 'github', lang, cimongo: true, deploy: 'none' }).files['.github/workflows/ci.yml']).jobs.test;
  for (const lang of ['node', 'python']) {
    const j = job(lang), steps = j.steps.filter(s => s.run).map(s => s.run);
    check(j.services.mongo.image === 'mongo:8.0' && /--health-cmd "mongosh/.test(j.services.mongo.options) && j.services.mongo.ports[0] === '127.0.0.1:27017:27017', lang + ': MongoDB 8.0 as a service on 127.0.0.1, with a health check');
    check(/^mongodb:\/\/app:app@localhost:27017\/app\?authSource=admin$/.test(j.env.MONGODB_URI) && !Object.values(j.env).some(v => /root/.test(v)), lang + ': the tests get the app account, never root');
    const setup = steps.find(x => /PP_MONGO/.test(x));
    check(!!setup && /createUser/.test(setup) && /readWriteAnyDatabase', 'dbAdminAnyDatabase/.test(setup) && !/'root'\]|userAdmin|clusterAdmin/.test(setup), lang + ': the app account reads and writes, manages collections and indexes, and nothing else');
    check(/--bind_ip_all/.test(setup) && /seq 60/.test(setup), lang + ': waits for the real server, not the image\'s temporary one (it answers on a shared network)');
    check(steps.indexOf(setup) > steps.findIndex(x => /did not answer within/.test(x)) && steps.indexOf(setup) < steps.length - 1 && /npm test|pytest/.test(steps[steps.length - 1]), lang + ': after the wait, before the tests');
    for (const ci of ['gitlab', 'bitbucket', 'jenkins']) {
      const f = Object.values(K.generate({ ci, lang, cimongo: true, deploy: 'none' }).files).join('\n');
      check(/mongo:8\.0/.test(f) && /PP_MONGO/.test(f), lang + ' on ' + ci + ': MongoDB and its setup step');
    }
  }
  const jk = K.generate({ ci: 'jenkins', lang: 'node', cimongo: true, deploy: 'none' }).files.Jenkinsfile;
  check(/-e MONGODB_URI="mongodb:\/\/app:app@localhost:27017\/app\?authSource=admin"/.test(jk), 'jenkins: a value with ? is quoted on the docker run line');
  for (const lang of ['go', 'java']) {
    check(!K.normalize({ lang, cimongo: true }).cimongo && !/mongo:/.test(Object.values(K.generate({ ci: 'github', lang, cimongo: true }).files).join('\n')), lang + ': no temporary MongoDB (Node.js and Python only)');
  }
  const mf = { 'package.json': '{"name":"x","dependencies":{"express":"4","mongoose":"8"},"scripts":{"start":"node index.js","test":"node --test"}}', 'package-lock.json': '{}', 'index.js': 'mongoose.connect(process.env.MONGODB_URI)\n' };
  let d = rd({ lang: 'node', fw: 'express' }, mf).testDbs.find(x => x.id === 'mongo');
  check(d && d.supported && d.key === 'cimongo' && d.recommended && !d.enabled, 'readiness: MongoDB detected in a Node.js app is offered, recommended, and off until switched on');
  check(rd({ lang: 'node', fw: 'express', cimongo: true }, mf).testDbs.find(x => x.id === 'mongo').enabled, 'readiness: switched on, it shows as on');
  d = rd({ lang: 'go' }, { 'go.mod': 'module x\n\nrequire go.mongodb.org/mongo-driver v1.17.0\n', 'main.go': 'package main\nfunc main() { _ = os.Getenv("MONGODB_URI") }\n' }).testDbs.find(x => x.id === 'mongo');
  check(d && !d.supported && /isn't available for Go projects yet: it is for Node\.js and Python\./.test(d.unsupported), 'readiness: MongoDB in a Go app says it is for Node.js and Python (got: ' + (d && d.unsupported) + ')');
}

// ---- Go: an app that exits without a .env file (the file holds secrets: it isn't in the image)
{
  const go = (main, more) => rd({ lang: 'go' }, Object.assign({ 'go.mod': 'module x\n\ngo 1.24\n', 'main.go': 'package main\n\n' + main }, more || {}));
  const env = r => r.checks.find(x => /file to start$/.test(x.label));
  let r = go('func main() {\n\terr := godotenv.Load(".env")\n\tif err != nil {\n\t\tlog.Fatal("error: failed to load the env file")\n\t}\n}\n');
  check(env(r) && env(r).status === 'unsupported' && r.verdict === 'unsupported' && /_ = godotenv\.Load\(\)/.test(JSON.stringify(r.actions)), 'Go: godotenv.Load then log.Fatal stops, with the fix (_ = godotenv.Load())');
  r = go('func main() {\n\tif err := godotenv.Load(); err != nil {\n\t\tpanic(err)\n\t}\n}\n');
  check(env(r) && /Needs a \.env file/.test(env(r).label), 'Go: if err := godotenv.Load(); err != nil { panic } stops');
  r = go('func main() {\n\tviper.SetConfigFile(".env")\n\terr := viper.ReadInConfig()\n\tif err != nil {\n\t\tlog.Fatal("Can\'t find the file .env : ", err)\n\t}\n}\n');
  check(env(r) && /viper\.AutomaticEnv/.test(JSON.stringify(r.actions)), 'Go: viper reading .env then log.Fatal stops, with the viper fix');
  for (const [what, main, more] of [
    ['_ = godotenv.Load()', 'func main() {\n\t_ = godotenv.Load()\n\tlog.Fatal(http.ListenAndServe(":"+os.Getenv("PORT"), nil))\n}\n'],
    ['godotenv.Load with only a log line', 'func main() {\n\terr := godotenv.Load()\n\tif err != nil {\n\t\tlog.Println("no .env file")\n\t}\n}\n'],
    ['viper reading a committed config.yaml', 'func main() {\n\tviper.SetConfigFile("config.yaml")\n\terr := viper.ReadInConfig()\n\tif err != nil {\n\t\tlog.Fatal(err)\n\t}\n}\n', { 'config.yaml': 'a: 1\n' }],
    ['checking for the file first', 'func main() {\n\tif _, err := os.Stat(".env"); err == nil {\n\t\terr := godotenv.Load(".env")\n\t\tif err != nil {\n\t\t\tlog.Fatal(err)\n\t\t}\n\t}\n}\n'],
    ['a committed app.env', 'func main() {\n\terr := godotenv.Load("app.env")\n\tif err != nil {\n\t\tlog.Fatal(err)\n\t}\n}\n', { 'app.env': 'A=1\n' }]
  ]) check(!env(go(main, more)), 'Go: ' + what + ': nothing to say');
}

// ---- A start script that runs the app in the background (pm2 start): the container would stop at once
{
  const app = sc => ({ 'package.json': JSON.stringify({ name: 'x', scripts: { start: sc }, dependencies: { express: '4', pm2: '5' } }), 'package-lock.json': '{}', 'src/index.js': 'require("express")().listen(process.env.PORT)\n' });
  const pm = r => r.checks.find(x => /in the background$/.test(x.label));
  let r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, app('cross-env NODE_ENV=production pm2 start ./src/index.js'));
  check(pm(r) && pm(r).status === 'unsupported' && /node src\/index\.js/.test(JSON.stringify(r.actions)), 'npm start with pm2 start: stopped, with node src/index.js as the start command');
  check(!pm(rd({ lang: 'node', fw: 'express', start: 'node src/index.js' }, app('pm2 start ./src/index.js'))), 'pm2 start, with the start command set to node: nothing to say');
  check(!pm(rd({ lang: 'node', fw: 'express', start: 'npm start' }, app('pm2-runtime start src/index.js'))), 'pm2-runtime (foreground): nothing to say');
  r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, app('pm2 start ecosystem.config.js'));
  check(pm(r) && /pm2-runtime/.test(JSON.stringify(r.actions)), 'pm2 start with an ecosystem file: stopped, suggesting pm2-runtime or node and the main file');
}

// ---- node-config: settings files kept out of git, so CI and the image don't have them
{
  const base = more => Object.assign({ 'package.json': JSON.stringify({ name: 'x', scripts: { start: 'node server.js' }, dependencies: { express: '4', config: '3' } }), 'package-lock.json': '{}',
    'server.js': 'const config = require("config");\nconst db = config.get("mongoURI");\nconst s = config.get("jwtSecret");\n' }, more);
  const cf = r => r.checks.find(x => x.label === 'Settings file not in the repository');
  let r = rd({ lang: 'node', fw: 'express' }, base({ '.gitignore': 'node_modules/\nconfig/default.json\nconfig/production.json\n' }));
  check(cf(r) && cf(r).status === 'unsupported' && /mongoURI, jwtSecret/.test(cf(r).detail) && r.actions.some(a => /"mongoURI": "MONGO_URI"/.test(a.text)), 'config package, no config file: stopped, naming the settings and the custom-environment-variables.json fix');
  r = rd({ lang: 'node', fw: 'express' }, base({ 'config/default.json': null, '.gitignore': 'config/default.json\n' }));
  check(cf(r) && /config\/default\.json is in \.gitignore/.test(cf(r).detail), 'config/default.json on your machine but in .gitignore: stopped (CI won\'t have it)');
  r = rd({ lang: 'node', fw: 'express' }, base({ 'config/default.json': null, '.gitignore': 'config/*.json\n!config/default.json\n' }));
  check(!cf(r), 'config/*.json ignored but default.json re-included with !: nothing to say');
  check(!cf(rd({ lang: 'node', fw: 'express' }, base({ 'config/default.json': null }))), 'config/default.json committed: nothing to say');
  check(!cf(rd({ lang: 'node', fw: 'express' }, base({ 'config/custom-environment-variables.json': null, '.gitignore': '/config/default.json\n' }))), 'custom-environment-variables.json committed: nothing to say');
  const noCfgPkg = { 'package.json': JSON.stringify({ name: 'x', scripts: { start: 'node server.js' }, dependencies: { express: '4' } }), 'package-lock.json': '{}', 'server.js': 'const config = require("./config");\n' };
  check(!cf(rd({ lang: 'node', fw: 'express' }, noCfgPkg)), 'a local ./config module, not the config package: nothing to say');
}

console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
