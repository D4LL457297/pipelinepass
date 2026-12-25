// First-deployment failures found in real projects (tests/realworld, Benchmark 4), each turned into a rule:
// what the generated files do, and what the readiness check says before the first deploy.
//   node tools/test-first-deploy.mjs
import { createRequire } from 'module'; import fs from 'fs';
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
  check(has(r, 'Packages from npm.corp.example') && /2 packages from npm\.corp\.example/.test(has(r, 'Packages from npm.corp.example').detail) && row(r, 'Dependencies').status === 'warn', 'package-lock.json with a private registry: named, with how many packages');
  r = rd({ lang: 'node', fw: 'express' }, app(lock(['registry.npmjs.org', 'registry.npmjs.org'])));
  check(!has(r, /^Packages from/), 'package-lock.json from npm only: nothing to say');
  check(K.readinessWants('package-lock.json', 2 << 20) && !K.readinessWants('package-lock.json', 4 << 20) && !K.readinessWants('sub/package-lock.json', 300000), 'package-lock.json is read up to 3 MB, at the top of the project only');
}

// ---- Django pinned too old for the Python it's built with
{
  const dj = v => ({ 'manage.py': 'import django\n', 'requirements.txt': 'Django==' + v + '\nsix==1.10.0\n', 'shop/__init__.py': '', 'shop/wsgi.py': '', 'shop/settings.py': 'ALLOWED_HOSTS = ["*"]\n' });
  let r = rd({ lang: 'python', fw: 'django' }, dj('1.10.5'));
  check(has(r, 'Django 1.10 on Python 3.12') && has(r, 'Django 1.10 on Python 3.12').status === 'unsupported' && row(r, 'Application entry point').status === 'block', 'Django 1.10 pinned: stopped on Python 3.12 (it imports distutils), with the reason');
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

// ---- Reading a large project (Benchmark 5, geopulse: the root pom.xml was file 813 of a scan that read 700)
{
  const mem = (tree, over) => { // tree: { path: text }; opened: every file asked for
    const opened = [], dirs = new Set(['']);
    for (const p of Object.keys(tree)) for (let d = p; d.includes('/');) { d = d.slice(0, d.lastIndexOf('/')); dirs.add(d); }
    return { opened, scan: () => K.scanProject(async rel => {
      if (over && over.has(rel)) throw new Error('denied');
      const pre = rel ? rel + '/' : '', kids = new Map();
      for (const p of Object.keys(tree)) if (p.startsWith(pre)) { const x = p.slice(pre.length).split('/'); kids.set(x[0], x.length > 1); }
      return [...kids];
    }, async p => { opened.push(p); const t = tree[p]; return { size: t.length, text: async () => t }; }) };
  };
  const fill = (n, f) => Object.fromEntries(Array.from({ length: n }, (_, i) => f(i)));
  const java = i => ['backend/src/main/java/org/x/C' + i + '.java', 'class C' + i + ' {}'];
  const pom = '<project><packaging>pom</packaging><modules><module>backend</module><module>frontend</module></modules></project>';
  const J = { lang: 'java', fw: 'maven' };
  let m = mem(Object.assign(fill(900, java), { 'pom.xml': pom, 'backend/pom.xml': '<project/>', '.env': 'X=secret' })), s = await m.scan();
  let r = K.readiness(J, { lang: 'java' }, s);
  check(s.files['pom.xml'] === pom && has(r, 'Multi-module Maven') && r.verdict === 'unsupported' && r.first.label === 'Multi-module Maven' && r.first.stage === 'structure', 'large project: the root pom.xml is read after 900 sources that sort before it, and is the first blocker');
  check(m.opened[0] === 'pom.xml' && m.opened[1] === 'backend/pom.xml', 'large project: manifests are opened first, nearest the top');
  check(!m.opened.includes('.env'), 'large project: .env is still never opened');
  check(Object.keys(s.files).length === K.RD_LIMITS.files && s.truncated && s.incomplete.unread.length === 202, 'large project: still 700 files at most, and the 202 left out are counted');
  // a scan cut short is never "ready"
  m = mem(Object.assign(fill(900, java), { 'pom.xml': '<project/>' })); s = await m.scan(); r = K.readiness(J, { lang: 'java' }, s);
  check(r.incomplete && r.verdict === 'review' && row(r, 'Project scan').status === 'warn' && /201 of 901 files/.test(row(r, 'Project scan').detail) && r.attention >= 1, 'incomplete scan with nothing else to say: "review", not "ready", and says how much was left out');
  check(K.readiness(J, { lang: 'java' }, { files: s.files, paths: s.paths }).verdict === 'ready', 'the same project read whole: "ready" (only the incomplete scan held it back)');
  check(!r.first && !r.sooner.some(x => /part of this project/.test(x.label)), 'incomplete scan: said, but not presented as something that stops the deploy');
  // tests and docs come last, and leaving only them out doesn't change the verdict
  m = mem(Object.assign(fill(400, i => ['a' + i + '.py', '']), fill(400, i => ['aaa/tests/test_' + i + '.py', '']), { 'requirements.txt': 'flask\n', 'zz.py': '' }));
  s = await m.scan(); r = K.readiness({ lang: 'python', fw: 'flask' }, { lang: 'python' }, s);
  check(s.files['zz.py'] === '' && s.incomplete.unread.every(p => p.includes('tests/')) && r.verdict === 'ready' && !r.incomplete && has(r, "Some tests and docs weren't read"), 'only tests left out: app code read first, the verdict stands, and it is noted');
  check(!has(r, 'No tests found'), 'tests found by path, even when not read');
  // path limit, depth, unreadable folders, large files
  m = mem(Object.assign(fill(6000, i => ['a/f' + i + '.txt', '']), { 'go.mod': 'module x\n', 'z/main.go': 'package main' })); s = await m.scan();
  r = K.readiness({ lang: 'go' }, { lang: 'go' }, s);
  check(!has(r, 'No tests found') && row(r, 'Application tests').result === 'None in the files listed', 'folders not listed: it doesn\'t claim that there are no tests');
  check(s.files['go.mod'] && s.incomplete.paths && s.truncated && s.paths.length === K.RD_LIMITS.paths, 'more files than can be listed: the top is always listed, and it says it stopped');
  m = mem({ 'go.mod': 'module x\n', ['d/'.repeat(20) + 'x.go']: '' }); s = await m.scan();
  check(s.truncated && s.incomplete.deep.length === 1, 'folders nested too deep are reported, not dropped in silence');
  m = mem({ 'go.mod': 'module x\n', 'priv/x.go': '' }, new Set(['priv'])); s = await m.scan(); r = K.readiness({ lang: 'go' }, { lang: 'go' }, s);
  check(r.incomplete && r.verdict !== 'ready' && /couldn't open: priv/i.test(row(r, 'Project scan').detail), 'a folder that can\'t be opened: said, and not "ready"');
  // ---- Files over the size limit: never read, and never "ready" when they are the app's own
  const READ = 'Only part of this project was read', NOTE = "Some tests and docs weren't read", scanRow = r => row(r, 'Project scan');
  const pad = (t, n) => t + ('// ' + 'x'.repeat(60) + '\n').repeat(Math.ceil((n || 270000) / 64));
  const go = { 'go.mod': 'module shop\n\ngo 1.24\n\nrequire github.com/joho/godotenv v1.5.1\n' };
  const goMain = 'package main\nimport ("log"; "net/http"; "os"; "github.com/joho/godotenv")\nfunc main() {\n\tif err := godotenv.Load(); err != nil {\n\t\tlog.Fatal("no .env")\n\t}\n\thttp.ListenAndServe(":"+os.Getenv("PORT"), nil)\n}\n';
  const read = async (cfg, tree) => { const x = await mem(tree).scan(); return { s: x, r: K.readiness(cfg, { lang: cfg.lang, startFound: true }, x) }; };
  // 1. application code
  let small = await read({ lang: 'go' }, { ...go, 'main.go': goMain }), big = await read({ lang: 'go' }, { ...go, 'main.go': pad(goMain) });
  check(small.r.verdict === 'unsupported' && small.r.first.label === 'Needs a .env file to start' && !small.r.incomplete, 'Go app that stops without .env: found when main.go is small');
  check(big.r.verdict === 'review' && big.r.incomplete && has(big.r, READ).status === 'config' && /1 file too large to read \(over 256 KB\): main\.go/i.test(scanRow(big.r).detail) && /\.env file/.test(scanRow(big.r).detail), 'the same app with main.go over 256 KB: incomplete, "review" and not "ready", and main.go is named');
  check(big.s.files['main.go'] === undefined && big.s.truncated, 'over the limit: still not read');
  check(/^Review required/.test(has(big.r, 'Deployment').detail) && row(big.r, 'Environment variables').result === 'None found in the files read' && row(big.r, 'Environment variables').status === 'note', 'incomplete: "Review required", and no row claims that nothing is required');
  // 2. settings
  const nd = { 'package.json': '{"scripts":{"start":"node index.js"},"dependencies":{"express":"4"}}', 'package-lock.json': '{}', 'index.js': 'require("./config/settings"); app.listen(process.env.PORT)' }, N = { lang: 'node', fw: 'express', start: 'npm start' };
  const set = 'if (!process.env.API_SECRET_KEY) throw new Error("API_SECRET_KEY is required");\n';
  small = await read(N, { ...nd, 'config/settings.js': set }); big = await read(N, { ...nd, 'config/settings.js': pad(set) });
  check(small.r.env.some(e => e.name === 'API_SECRET_KEY') && small.r.verdict !== 'ready' && big.r.verdict === 'review' && /config\/settings\.js/.test(scanRow(big.r).detail), 'Node.js settings file over the limit: "review", and named');
  big = await read({ lang: 'python', fw: 'django' }, { 'requirements.txt': 'django\n', 'manage.py': '', 'website/settings.py': pad('import os\n') });
  check(big.r.incomplete && big.r.verdict !== 'ready', 'a Django app called website: its settings aren\'t taken for docs');
  // 3. manifests and lockfiles
  big = await read(N, { ...nd, 'package.json': nd['package.json'] + ' '.repeat(270000) });
  check(big.r.incomplete && big.r.verdict !== 'ready' && /package\.json/.test(scanRow(big.r).detail), 'package.json over the limit: incomplete');
  big = await read(N, { ...nd, 'package-lock.json': ' '.repeat(3200000) });
  check(big.r.incomplete && big.r.verdict === 'review' && /3 MB for a lockfile/.test(scanRow(big.r).detail), 'package-lock.json over its own, larger limit: incomplete, with that limit');
  check(!(await read(N, { ...nd, 'package-lock.json': ' '.repeat(2000000) })).r.incomplete, 'package-lock.json under it: complete');
  big = await read({ lang: 'python', fw: 'flask' }, { 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["flask"]\n', 'app.py': '', 'uv.lock': ' '.repeat(3200000) });
  check(big.r.incomplete && /uv\.lock/.test(scanRow(big.r).detail) && !/\.env file/.test(scanRow(big.r).detail), 'uv.lock over the limit: incomplete, without advice to look for settings in a lockfile');
  // 4. a known blocker still decides, and tests and docs stay a note
  big = await read({ lang: 'go' }, { ...go, 'main.go': goMain, 'store.go': pad('package main\n') });
  check(big.r.verdict === 'unsupported' && big.r.first.label === 'Needs a .env file to start' && scanRow(big.r), 'a known blocker decides the verdict, and the unread file is still shown');
  big = await read(N, { ...nd, 'tests/big.test.js': pad(''), 'docs/api.js': pad(''), 'src/a.spec.js': pad('') });
  check(big.r.verdict === 'ready' && !big.r.incomplete && !scanRow(big.r) && has(big.r, NOTE).status === 'info' && /3 files \(3 too large\)/.test(has(big.r, NOTE).detail), 'only tests and docs over the limit: a note, and the verdict stands');
  big = await read({ ...N, start: 'node tests/server.js' }, { ...nd, 'tests/server.js': pad('') });
  check(big.r.incomplete, 'a file the start command runs is never taken for a test');
  // 5. every reason, when several limits are reached
  const many = Object.assign(fill(720, i => ['src/f' + i + '.js', '']), nd, { 'main.js': pad(''), ['d/'.repeat(20) + 'x.js']: '', 'priv/x.js': '', 'tests/t.js': pad('') });
  s = await mem(many, new Set(['priv'])).scan(); r = K.readiness(N, { lang: 'node', startFound: true }, s);
  const why = scanRow(r).detail;
  check(r.verdict === 'review' && /1 file too large to read \(over 256 KB\): main\.js/i.test(why) && /\d+ of \d+ files it looks for not read, because it reads up to 700/.test(why) && /nested too deep/.test(why) && /couldn't open: priv/i.test(why) && has(r, NOTE), 'several limits at once: every reason is shown, and the unread tests are noted apart');
  s = await mem(Object.assign(fill(40, i => ['src/f' + i + '.js', 'x'.repeat(250000)]), nd, { 'main.js': pad('') })).scan(); r = K.readiness(N, { lang: 'node', startFound: true }, s);
  check(/too large to read/i.test(scanRow(r).detail) && /not read, because it reads up to 8 MB in all/.test(scanRow(r).detail) && s.incomplete.over.length > 0, 'the 8 MB total is its own reason, next to an oversized file');
  // Limits count bytes, not characters: 3-byte characters used to let three times as much through
  { const N = { lang: 'node', fw: 'express', start: 'npm start' }, KB = 240 * 1024;
    const base = { 'package.json': '{"scripts":{"start":"node index.js"},"dependencies":{"express":"4"}}', 'package-lock.json': '{}', 'index.js': 'app.listen(process.env.PORT)' };
    const go = async (text, sized) => { const tree = Object.assign(fill(40, i => ['src/f' + String(i).padStart(2, '0') + '.js', text]), base), B = t => Buffer.byteLength(t);
      const s = await K.scanProject(async rel => rel === 'src' ? Object.keys(tree).filter(p => p.startsWith('src/')).map(p => [p.slice(4), false]) : [...Object.keys(base).map(p => [p, false]), ['src', true]],
        async p => ({ size: sized ? B(tree[p]) : undefined, text: async () => tree[p] }));
      return { s, r: K.readiness(N, { lang: 'node', startFound: true }, s), read: Object.values(s.files).reduce((n, t) => n + B(t), 0) }; };
    const latin = '//' + 'x'.repeat(KB - 2), chinese = '//' + '\u4e2d'.repeat((KB - 2) / 3 | 0);
    for (const [sized, how] of [[true, 'file size known'], [false, 'file size not given']]) {
      const a = await go(latin, sized), z = await go(chinese, sized);
      check(a.r.verdict === 'review' && z.r.verdict === 'review' && z.r.incomplete && a.s.incomplete.over.length === z.s.incomplete.over.length && a.read <= K.RD_LIMITS.bytes && z.read <= K.RD_LIMITS.bytes, 'the 8 MB limit counts bytes: 40 files of Chinese comments stop where the same bytes of ASCII do (' + how + ', ' + z.s.incomplete.over.length + ' left out)');
    }
    const one = '//' + '\u4e2d'.repeat(90000);
    const s = await K.scanProject(async () => [['index.js', false], ['package.json', false]], async p => ({ text: async () => p === 'index.js' ? one : base[p] }));
    check(one.length < K.RD_LIMITS.file && s.incomplete.large.join() === 'index.js', 'the 256 KB limit for one file counts bytes too, when its size isn\'t given'); }
  // a small project comes out in the same order as before: folder by folder
  m = mem({ 'b.py': '', 'a/z.py': '', 'a/b/c.py': '', 'c/tests/t.py': '' }); s = await m.scan();
  check(s.paths.join() === 'a/b/c.py,a/z.py,b.py,c/tests/t.py' && !s.truncated, 'a small project: every file, folder by folder');
}

// ---- The first likely blocker, in the order a developer meets them
{
  const pjs = (o, x) => Object.assign({ 'package.json': JSON.stringify(o), 'package-lock.json': '{}', 'index.js': 'process.env.PORT' }, x);
  const pg = { dependencies: { express: '4', pg: '8' }, scripts: { start: 'node index.js' } };
  let r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, pjs(pg), { startFound: true });
  check(r.first.stage === 'config' && r.first.label === 'PostgreSQL connection' && !r.sooner.length, 'only a database missing: it is the first blocker');
  r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, pjs(Object.assign({}, pg, { engines: { node: '26' } })), { startFound: true });
  check(r.first.label === 'Node.js 26' && r.first.stage === 'dependencies' && r.first.fix && r.then.some(x => x.label === 'PostgreSQL connection'), 'a toolchain it can\'t build with comes before the database, with its fix; the database follows');
  r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, pjs({ dependencies: { express: '4', pg: '8' }, devDependencies: { nodemon: '3' }, scripts: { start: 'nodemon index.js' } }), { startFound: true });
  check(r.first.stage === 'startup' && /nodemon/.test(r.first.label) && r.verdict === 'config', 'a start script that needs a dev dependency comes before the database');
  r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, pjs({ dependencies: { express: '4', nodemon: '3' }, scripts: { start: 'nodemon index.js' } }), { startFound: true });
  check(!r.first && r.sooner.some(x => /nodemon/.test(x.label)) && !/isn't installed/.test(has(r, /nodemon/).detail), 'nodemon in dependencies is in the image: a risk, not a blocker');
  const y = pjs(pg, { 'yarn.lock': '' }); delete y['package-lock.json'];
  r = rd({ lang: 'node', fw: 'express', start: 'npm start' }, y, { startFound: true });
  check(r.first.label === 'PostgreSQL connection' && r.sooner.some(x => x.label === 'npm, not Yarn'), 'something that only might fail is listed as earlier, not called the blocker');
  const src = { 'pyproject.toml': '[project]\nname = "shop"\ndependencies = ["django"]\n', 'src/shop/__init__.py': '', 'src/shop/wsgi.py': '' };
  const dj = start => rd({ lang: 'python', fw: 'django', start }, src, { startFound: true });
  r = dj('gunicorn --bind 0.0.0.0:8000 shop.wsgi');
  check(r.first && r.first.label === 'src layout' && /No module named shop/.test(r.first.detail) && /--pythonpath src/.test(r.first.detail) && row(r, 'Application entry point').status === 'warn', 'a start command naming a module only src/ has: the first blocker, with the fix');
  check(!dj('gunicorn --pythonpath src --bind 0.0.0.0:8000 shop.wsgi').first, 'src layout with --pythonpath src: not a blocker');
  r = rd({ lang: 'python', fw: 'flask' }, { 'requirements.txt': 'flask\npsycopg2\n', 'x.py': '' }, { startFound: false });
  check(r.first.label === 'Startup command' && r.first.stage === 'startup' && r.verdict === 'config', 'a start command that was assumed, not found: before the database');
  r = rd({ lang: 'node', fw: 'next' }, pjs({ dependencies: { next: '15' } }, { 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': 'allowBuilds:\n  sharp: false\n' }), { startFound: true });
  check(!has(r, 'pnpm workspace') && !r.first, 'pnpm-workspace.yaml with settings only is not a workspace');
  r = rd({ lang: 'node', fw: 'next' }, pjs({ dependencies: { next: '15' } }, { 'pnpm-workspace.yaml': 'packages:\n  - "apps/*"\n' }), { startFound: true });
  check(r.first && r.first.label === 'pnpm workspace', 'pnpm-workspace.yaml that lists packages is');
  const known = K.RD_STAGES.map(x => x[0]);
  check(r.checks.every(x => known.includes(x.stage)), 'every check has a stage');
}

// ---- Apps that worked although the report called something required (tests/realworld/results/false-alarms-0.16.3.md).
// Each rule with its counterpart: the case that must still be a requirement.
{
  const D = { lang: 'python', fw: 'django', start: 'gunicorn --bind 0.0.0.0:8000 shop.wsgi' }, F = { startFound: true };
  const sqlite = "DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': 'db.sqlite3'}}\n";
  const dj = (settings, more, req) => rd(D, Object.assign({ 'manage.py': '', 'requirements.txt': req || 'django\n', 'shop/wsgi.py': '', 'shop/settings.py': "import os\nALLOWED_HOSTS = ['*']\nINSTALLED_APPS = ['django.contrib.auth', 'shop']\n" + settings }, more), F);
  const needs = (r, l) => r.verdict === 'config' && !!r.first && r.first.label === l;
  // 1. a default in the code, and a listing in app.json
  const appjson = { 'app.json': '{"env":{"DJANGO_SECRET_KEY":{"generator":"secret"}}}' };
  let r = dj('SECRET_KEY = os.environ.get(\n    "DJANGO_SECRET_KEY",\n    default=secrets.token_urlsafe(64),\n)\n' + sqlite, appjson);
  check(!r.first && r.verdict !== 'config', 'a secret with a default in the code, also listed in app.json: not required');
  check(needs(dj('SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY")\n' + sqlite, appjson), 'Application secret: DJANGO_SECRET_KEY'), 'the same without a default: still required');
  // 2. only in an example file
  const ex = { '.env.sample': 'SECRET_KEY=<your key>\n' };
  r = dj("SECRET_KEY = '1234567890'\n" + sqlite, ex);
  check(!r.first && r.checks.some(x => /setting.* to review/.test(x.label) && /SECRET_KEY/.test(x.detail)), 'a secret listed only in .env.sample, while the code writes its own: to review, not required');
  check(needs(dj('SECRET_KEY = config("SECRET_KEY")\n' + sqlite, ex), 'Application secret: SECRET_KEY'), 'listed and read by the code: still required');
  r = rd({ lang: 'python', fw: 'fastapi' }, { 'requirements.txt': 'fastapi\n', '.env.example': 'SECRET_KEY=\n', 'main.py': 'class Settings(BaseSettings):\n    secret_key: str\n' }, F);
  check(needs(r, 'Application secret: SECRET_KEY'), 'listed, and mapped by a settings library (secret_key: str): still required');
  // 3. a driver nothing uses
  const pg = 'django\npsycopg2\n';
  r = dj("SECRET_KEY = 'x'\n" + sqlite, {}, pg);
  check(!r.first && has(r, 'PostgreSQL driver, not used') && !r.services.length, 'psycopg2 installed, SQLite in the settings: PostgreSQL is not required');
  check(needs(dj("SECRET_KEY = 'x'\n" + sqlite, { 'shop/models.py': 'from django.db import models\nclass A(models.Model): pass\n', 'shop/local.py': "ENGINE = 'django.db.backends.postgresql'\n" }, pg), 'PostgreSQL connection'), 'a settings file that names PostgreSQL: still required');
  r = rd({ lang: 'python', fw: 'flask' }, { 'requirements.txt': 'flask\npsycopg2\n', 'app.py': 'import psycopg2\n' }, F);
  check(needs(r, 'PostgreSQL connection'), 'code that imports the driver: still required');
  // 4. starts without its database, and only some pages need it
  const dburl = "DATABASES = {'default': dj_database_url.config(default='postgresql://postgres:postgres@localhost:5432/x')}\n", models = { 'shop/models.py': 'from django.db import models\nclass A(models.Model): pass\n' };
  r = dj("SECRET_KEY = 'x'\n" + dburl, {}, pg);
  check(!r.first && r.verdict === 'review' && /every page that uses the database fails/.test(has(r, 'PostgreSQL for some pages').detail) && row(r, 'Database').status === 'warn' && /some pages/.test(row(r, 'Database').result), 'Django with no models or queries: said on the Database row, not a blocker');
  check(r.testDbs.some(x => x.id === 'postgres'), 'a temporary PostgreSQL for CI tests is still offered');
  check(needs(dj("SECRET_KEY = 'x'\n" + dburl, models, pg), 'PostgreSQL connection'), 'Django with models: still required');
  check(needs(dj("SECRET_KEY = 'x'\nDATABASES = {'default': {'ENGINE': 'django.db.backends.postgresql', 'HOST': os.environ['DB_HOST']}}\n", {}, pg), 'PostgreSQL connection'), 'settings that stop without the address (os.environ["DB_HOST"]): still required');
  // Explicit connections at startup. Each was run with real Django 5.1 and gunicorn, and no database: "stops" didn't
  // start (or, for urls.py, answered every page with 500); "starts" answered 200.
  const conn = 'from django.db import connection\n', cfgApp = body => ({ 'demo/__init__.py': '', 'demo/apps.py': 'from django.apps import AppConfig\n' + conn + 'class DemoConfig(AppConfig):\n    name = "demo"\n\n    def ready(self):\n' + body });
  const base = "SECRET_KEY = 'x'\nINSTALLED_APPS += ['demo.apps.DemoConfig']\n" + dburl;
  const required = (r, w) => check(needs(r, 'PostgreSQL connection') && !has(r, 'PostgreSQL for some pages'), 'Django, still required: ' + w), deferred = (r, w) => check(!r.first && !!has(r, 'PostgreSQL for some pages'), 'Django, only some pages: ' + w);
  for (const [w, body] of [
    ['connection.ensure_connection() in ready()', '        connection.ensure_connection()\n'],
    ['connection.connect() in ready()', '        connection.connect()\n'],
    ['a cursor in ready()', '        with connection.cursor() as c:\n            c.execute("select 1")\n'],
    ['migrate in ready()', '        from django.core.management import call_command\n        call_command("migrate")\n']
  ]) required(dj(base, cfgApp(body), pg), w);
  const plain = (body, more) => Object.assign({ 'demo/__init__.py': '', 'demo/apps.py': 'from django.apps import AppConfig\nclass DemoConfig(AppConfig):\n    name = "demo"\n' + body }, more);
  required(dj(base, plain('    def ready(self):\n        from .boot import prepare\n        prepare()\n', { 'demo/boot.py': 'def prepare():\n    pass\n' }), pg), 'ready() that calls something this check can\'t follow');
  required(dj(base, plain('', { 'shop/wsgi.py': conn + 'connection.ensure_connection()\n' }), pg), 'a connection while wsgi.py is imported');
  required(dj(base, plain('', { 'shop/urls.py': conn + 'connection.ensure_connection()\n' }), pg), 'a connection while urls.py is imported');
  required(dj(base, plain('', { 'demo/db.py': 'from django.db import connections\nc = connections["default"]\nc.ensure_connection()\n' }), pg), 'connections["default"] in a module');
  required(dj(base, plain('', { 'demo/db.py': 'import psycopg2\npsycopg2.connect("x")\n' }), pg), 'the driver used directly');
  required(dj(base.replace("'demo.apps.DemoConfig'", "'demo.apps.DemoConfig', 'django_celery_beat'"), plain(''), pg), 'another package among the apps, whose startup code isn\'t visible');
  required(rd({ ...D, start: 'python manage.py runserver 0.0.0.0:8000' }, { 'manage.py': '', 'requirements.txt': pg, 'shop/settings.py': "import os\nALLOWED_HOSTS = ['*']\nINSTALLED_APPS = ['shop']\n" + dburl, 'shop/__init__.py': '' }, F), 'runserver, which checks the migrations when it starts');
  deferred(dj(base, plain(''), pg), 'an AppConfig without ready()');
  deferred(dj(base, plain('    def ready(self):\n        """Connect the signals."""\n        from . import signals\n', { 'demo/signals.py': '' }), pg), 'a ready() that only imports');
  deferred(dj(base, plain('', { 'demo/models.py': 'from django.db import models\n', 'demo/tests.py': '', 'demo/migrations/0001_initial.py': 'from django.db import migrations\n' }), pg), 'an empty models.py');

  // A mandatory read wins over a fallback elsewhere, in either order
  const K1 = 'Application secret: SECRET_KEY', must = 'SECRET_KEY = os.environ["SECRET_KEY"]\n', soft = 'preview = os.environ.get("SECRET_KEY", "fallback")\n', S1 = t => dj(t + sqlite);
  for (const [w, t] of [['alone', must], ['after a fallback read', soft + must], ['before a fallback read', must + soft],
    ['in a class body', soft + 'class Base:\n    KEY = os.environ["SECRET_KEY"]\n'], ['inside a dictionary', soft + 'X = {\n    "a": {\n        "k": os.environ["SECRET_KEY"],\n    }\n}\n'],
    ['env("SECRET_KEY")', soft + 'SECRET_KEY = env("SECRET_KEY")\n'], ['config("SECRET_KEY", cast=str)', soft + 'SECRET_KEY = config("SECRET_KEY", cast=str)\n'],
    ['with the value filled in only afterwards', must + 'os.environ.setdefault("SECRET_KEY", "x")\n'], ['with the value filled in only under another condition', 'if DEBUG:\n    os.environ["SECRET_KEY"] = "x"\n' + soft + must],
    ['and raise when it is missing', soft + 'if not os.getenv("SECRET_KEY"):\n    raise RuntimeError("SECRET_KEY")\n']]) check(needs(S1(t), K1), 'mandatory read ' + w + ': required');
  check(/stops the app when it isn't set \(a fallback elsewhere/.test(has(S1(soft + must), K1).detail), 'and the report says why the fallback doesn\'t help');
  r = rd(D, { 'manage.py': '', 'requirements.txt': 'django\n', 'shop/settings.py': "ALLOWED_HOSTS = ['*']\n" + sqlite + must, 'shop/a.py': soft, 'shop/z.py': soft }, F);
  check(needs(r, K1), 'fallback in other files: required');
  for (const [w, t] of [['only a fallback read', soft + 'SECRET_KEY = preview\n'], ['setdefault first', 'os.environ.setdefault("SECRET_KEY", "x")\n' + must], ['assigned first', 'os.environ["SECRET_KEY"] = "x"\n' + must],
    ['filled in when it is missing', 'if "SECRET_KEY" not in os.environ:\n    os.environ["SECRET_KEY"] = "x"\n' + must], ['read only when present', soft + 'if "SECRET_KEY" in os.environ:\n    K = os.environ["SECRET_KEY"]\n'],
    ['a conditional expression', soft + 'K = os.environ["SECRET_KEY"] if "SECRET_KEY" in os.environ else "x"\n'], ['in a try', soft + 'try:\n    K = os.environ["SECRET_KEY"]\nexcept KeyError:\n    K = "x"\n'],
    ['inside a function', soft + 'def f():\n    return os.environ["SECRET_KEY"]\n'], ['commented out', soft + '# ' + must], ['default after a cast with brackets', 'SECRET_KEY = config("SECRET_KEY", cast=Csv(), default="x")\n'],
    ['Env(SECRET_KEY=(str, "x"))', 'env = environ.Env(SECRET_KEY=(str, "x"))\nSECRET_KEY = env("SECRET_KEY")\n']]) check(!S1(t).first, 'not required: ' + w);
  check(!dj(must + sqlite, { 'shop/wsgi.py': 'import os\nos.environ.setdefault("SECRET_KEY", "x")\napplication = get_wsgi_application()\n' }).first, 'not required: filled in by wsgi.py, which runs before the settings');

  const J = { lang: 'java', fw: 'maven' }, dep = a => '<dependency><groupId>g</groupId><artifactId>' + a + '</artifactId></dependency>';
  const sp = (deps, props, more) => rd(J, Object.assign({ 'pom.xml': '<project><dependencies>' + ['spring-boot-starter-web', 'postgresql', ...deps].map(dep).join('') + '</dependencies></project>', 'src/main/resources/application.properties': props, 'src/main/java/A.java': 'class A {}' }, more));
  const url = 'spring.datasource.url=${JDBC_DATABASE_URL:jdbc:postgresql://example.com:5432/database}\n';
  r = sp(['spring-boot-starter-jdbc'], url);
  check(!r.first && has(r, 'PostgreSQL for some pages'), 'Spring JDBC with a default address: starts, so not a blocker');
  check(needs(sp(['spring-boot-starter-data-jpa'], url), 'PostgreSQL connection'), 'Spring Data JPA connects when it starts: still required');
  check(needs(sp(['spring-boot-starter-jdbc', 'flyway-core'], url), 'PostgreSQL connection'), 'Flyway migrates when it starts: still required');
  check(needs(sp(['spring-boot-starter-jdbc'], 'spring.datasource.url=${JDBC_DATABASE_URL}\n'), 'PostgreSQL connection'), 'an address with no default: still required');
  check(needs(sp(['spring-boot-starter-jdbc'], url, { 'src/main/resources/schema.sql': 'create table a()' }), 'PostgreSQL connection'), 'schema.sql: still required');
  for (const [w, t] of [['a CommandLineRunner', 'class A implements CommandLineRunner {}'], ['a constructor that connects', 'class A {\n  A(DataSource d) throws Exception {\n    d.getConnection();\n  }\n}'], ['a constructor that calls something else', 'class A {\n  private DataSource d;\n  public A(DataSource d) {\n    this.d = d;\n    load();\n  }\n}'],
    ['main() that connects', 'class A {\n  public static void main(String[] a) {\n    SpringApplication.run(A.class, a).getBean(DataSource.class).getConnection();\n  }\n}'], ['a @Bean', 'class A {\n  @Bean Object x(JdbcTemplate j) { return j.queryForList("x"); }\n}'], ['@EventListener', 'class A { @EventListener void on(Object e) {} }']])
    check(needs(sp(['spring-boot-starter-jdbc'], url, { 'src/main/java/A.java': t }), 'PostgreSQL connection'), 'Spring JDBC, still required: ' + w);
  check(!sp(['spring-boot-starter-jdbc'], url, { 'src/main/java/A.java': 'class A {\n  private final DataSource d;\n  @Autowired\n  public A(DataSource d) {\n    this.d = d;\n  }\n  @GetMapping("/db") String db() { d.getConnection(); }\n  public static void main(String[] args) {\n    SpringApplication.run(A.class, args);\n  }\n}' }).first, 'Spring JDBC, only some pages: a connection inside a request handler');
}

// ---- Python: what the image installs, and what it can't
{
  const U = { lang: 'python', fw: 'fastapi', start: 'uvicorn main:app --host 0.0.0.0 --port 8000' }, F = { startFound: true };
  const py = (f, cfg) => rd({ ...U, ...cfg }, Object.assign({ 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' }, f), F);
  const req = (t, more) => py(Object.assign({ 'requirements.txt': 'fastapi\nuvicorn\n' + t }, more));
  const pp = (deps, rest, more, cfg) => py(Object.assign({ 'pyproject.toml': '[project]\nname = "x"\ndependencies = [\n  "fastapi",\n' + deps + ']\n' + (rest || '') }, more), cfg);
  const first = (r, l) => !!r.first && r.first.label === l && r.first.stage === 'dependencies';
  // reading pyproject.toml
  const P = K.pyProject('[project]\ndependencies = [  # [not] a list\n  "a[x,y]>=1", # "no"\n  \'b_c; python_version < "3.13"\',\n]\n[project.optional-dependencies]\ntest = ["pytest"]\n[dependency-groups]\ndev = ["ruff", {include-group = "test"}]\n[tool.uv.sources]\nb-c = [\n  { index = "alt", marker = "x" },\n]\nd = { git = "https://g/x" }\n[[tool.uv.index]]\nname = "alt"\nurl = "https://alt.example/simple"\n[tool.poetry.group.docs.dependencies]\nmkdocs = "^1"\n');
  check(P.deps.map(K.pyName).join() === 'a,b-c' && P.groups.test.join() === 'pytest' && P.groups.dev[0] === 'ruff' && P.groups.docs.join() === 'mkdocs' && P.sources['b-c'].at === 'alt' && P.sources.d.kind === 'git' && P.indexes[0].url === 'https://alt.example/simple', 'pyproject.toml: dependencies, groups, sources and registries read apart');
  // requirement lines: each blocker was run with the image's own commands
  check(first(req('six @ git+https://github.com/benjaminp/six\n'), 'Packages from Git'), 'git+https: the image has no git, so it is the first blocker');
  check(first(req('git+ssh://git@github.com/acme/secret.git@v1#egg=secret\n'), 'Packages from private Git repositories'), 'git+ssh: a blocker, and says there is no key');
  check(first(req('-e ./libs/core\n'), 'Packages from a folder of this project') && first(req('./libs/core\n'), 'Packages from a folder of this project') && first(req('-r requirements/base.txt\n', { 'requirements/base.txt': '-e ./core\n' }), 'Packages from a folder of this project'), 'a local folder, also in an included file: a blocker');
  check(!req('six @ https://files.pythonhosted.org/six.tar.gz\n# git+https://x\n--extra-index-url https://download.pytorch.org/whl/cpu\n').first, 'a release archive, a comment and a public registry: no blocker');
  let r = req('--extra-index-url https://bob:hunter2@acme.jfrog.io/artifactory/api/pypi/simple\n');
  check(first(r, 'Private package registry') && !/hunter2|bob/.test(JSON.stringify(r)) && /acme\.jfrog\.io/.test(r.first.detail), 'a registry with a login: a blocker, and the login is never shown');
  check(first(req('--index-url https://${PIP_TOKEN}@pkgs.example.com/simple\n'), 'Private package registry'), 'a registry whose login is a variable: a blocker');
  r = req('--extra-index-url https://pypi.example.com/simple\n'); check(!r.first && has(r, 'Packages from another registry'), 'an unknown registry: to check, not a blocker');
  // uv
  const lock = '[[package]]\nname = "x"\nversion = "0"\nsource = { virtual = "." }\ndependencies = [\n    { name = "fastapi" },\n    { name = "tool" },\n]\n\n[package.dev-dependencies]\ndev = [\n    { name = "devonly" },\n]\n\n[[package]]\nname = "fastapi"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "tool"\nsource = { registry = "https://pypi.org/simple" }\ndependencies = [\n    { name = "deep" },\n]\n\n[[package]]\nname = "deep"\nsource = { registry = "https://alt.example/simple" }\n\n[[package]]\nname = "devonly"\nsource = { git = "https://g/dev" }\n';
  r = pp('  "tool",\n', '', { 'uv.lock': lock });
  const out = has(r, 'Packages from outside PyPI');
  check(out && /deep \(alt\.example\)/.test(out.detail) && !/devonly/.test(out.detail) && /uv export --frozen --no-dev/.test(out.detail), 'uv.lock: a package another one needs, locked from another registry, is named with the export command; a dev one isn\'t');
  r = pp('  "tool",\n', '[tool.uv.sources]\ntool = { workspace = true }\nunused = { git = "https://g/x" }\n', {});
  check(/tool \(a folder of this project\)/.test(has(r, 'Packages from outside PyPI').detail) && /can't install packages from a folder/.test(has(r, 'Packages from outside PyPI').detail) && !/unused/.test(has(r, 'Packages from outside PyPI').detail), 'a workspace package: named, without advice that wouldn\'t work');
  check(!has(pp('', '', { 'uv.lock': lock.replace('https://alt.example/simple', 'https://pypi.org/simple') }), 'Packages from outside PyPI'), 'uv.lock with everything from PyPI: nothing to say');
  check(!req('', { 'uv.lock': lock, 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["tool"]\n' }).checks.some(x => x.label === 'Packages from outside PyPI'), 'with a requirements.txt, uv.lock isn\'t what gets installed');
  // requirements/
  r = pp('', '', { 'requirements/base.txt': 'fastapi==0.1\nuvicorn[standard]==0.2\n# x==1\n' });
  check(/pins 2 versions/.test((has(r, 'Pinned versions not used') || {}).detail) && /-r requirements\/base\.txt$/.test(has(r, 'Pinned versions not used').detail), 'pins in requirements/ next to a pyproject.toml: said, with the line to add');
  r = py({ 'requirements/base.txt': 'fastapi\npsycopg2\n', 'requirements/dev.txt': '-r base.txt\npytest\n' });
  check(r.first.label === 'requirements.txt' && /-r requirements\/base\.txt/.test(r.first.fix) && r.services.some(x => x.id === 'postgres'), 'only requirements/: the one line to add, and the services in it are still found');
  // the app's dependencies and the development ones
  r = pp('', '[dependency-groups]\ndev = ["psycopg2-binary", "redis"]\n'); check(!r.first && !r.services.length, 'a database driver only in the dev group: not required');
  r = pp('  "psycopg2-binary",\n', '[dependency-groups]\ndev = ["pytest"]\n'); check(r.services.some(x => x.id === 'postgres') && r.verdict === 'config', 'the same driver in the main dependencies: required');
  r = req('', { 'requirements-dev.txt': 'redis\n' }); check(!r.services.length, 'requirements-dev.txt: not what the app is installed with');
  r = req('', { 'main.py': 'import yaml\nfrom fastapi import FastAPI\napp = FastAPI()\n', 'requirements-dev.txt': 'PyYAML\n' });
  check(!r.first && /pyyaml/.test(has(r, 'Packages the image doesn\'t install').detail) && /requirements-dev\.txt/.test(has(r, 'Packages the image doesn\'t install').detail), 'imported by the start file, listed only for development: said');
  r = py({ 'requirements.txt': 'numpy\n', 'requirements-app.txt': 'fastapi\n' }); check(first(r, 'Packages the image doesn\'t install'), 'the framework itself only in requirements-app.txt: a blocker');
  r = py({ 'requirements.txt': 'gradio\n', 'requirements-app.txt': 'fastapi\n' }); check(!r.first, 'the same with gradio, which brings FastAPI: not a blocker');
  // src/ and the start command
  const S2 = { 'src/shop/__init__.py': '', 'src/shop/api.py': 'from fastapi import FastAPI\napp = FastAPI()\n', 'requirements.txt': 'fastapi\n' };
  check(rd({ ...U, start: 'uvicorn shop.api:app' }, S2, F).first.label === 'src layout' && !rd({ ...U, start: 'uvicorn --app-dir src shop.api:app' }, S2, F).first, 'a module only src/ has, with requirements.txt too: a blocker without --app-dir src, fine with it');
  // a setting the start file or the settings can't do without, whatever its name
  const mf = 'import os\nfrom fastapi import FastAPI\nREGION = os.environ["PAYMENTS_REGION"]\napp = FastAPI()\n';
  r = req('', { 'main.py': mf }); check(r.first && r.first.label === 'PAYMENTS_REGION' && r.verdict === 'config', 'os.environ["PAYMENTS_REGION"] in the start file: required');
  r = req('', { 'other.py': 'import os\nREGION = os.environ["PAYMENTS_REGION"]\n' }); check(!r.first && r.verdict === 'review', 'the same in a file that may never be imported: to review');
}

// ---- Node.js: the package manager, install scripts, Next.js settings and folders without an app
{
  const nd = (pj, f, cfg) => rd({ lang: 'node', fw: 'express', start: 'npm start', ...cfg }, Object.assign({ 'package.json': JSON.stringify(Object.assign({ name: 'a', scripts: { start: 'node server.js' }, dependencies: { express: '4' } }, pj)), 'server.js': 'require("express")().listen(process.env.PORT)' }, f), { startFound: true });
  const L = { 'package-lock.json': '{}' }, blocks = (r, l) => !!r.first && r.first.label.startsWith(l);
  for (const [pm, lock, cmds] of [['pnpm@10', 'pnpm-lock.yaml', ['npm install -g pnpm@10', 'pnpm install --frozen-lockfile']], ['yarn@1', 'yarn.lock', ['yarn install --frozen-lockfile']]])
    for (const fw of ['express', 'next', 'nest', 'generic']) {
      const g = K.generate({ lang: 'node', fw, pm, ci: 'github' }), D = g.files.Dockerfile, all = Object.entries(g.files).filter(([k]) => !/\.sh$/.test(k)).map(x => x[1]).join('\n');
      check(cmds.every(x => D.includes(x) && g.files['.github/workflows/ci.yml'].includes(x)) && !/npm ci\b|package-lock\.json/.test(all) && !/npm ci\b/.test(K.install(g)), pm + ', ' + fw + ': its own lockfile everywhere, npm ci nowhere');
    }
  for (const ci of Object.keys(K.CIS)) check(/CI=true pnpm install --frozen-lockfile/.test(Object.entries(K.generate({ lang: 'node', pm: 'pnpm@10', ci }).files).find(([k]) => /ci\.yml|gitlab-ci|bitbucket|Jenkinsfile/.test(k))[1]), 'pnpm on ' + ci + ': never stops to ask in a reused workspace');
  check(K.normalize({ lang: 'node', pm: 'pnpm@10; rm -rf /' }).pm === 'npm' && K.normalize({ lang: 'python', pm: 'pnpm@10' }).pm === 'npm', 'an unknown package manager, or another language: npm');
  check(!/apk add/.test(K.generate({ lang: 'node' }).files.Dockerfile) && !/apk add/.test(K.generate({ lang: 'node', buildtools: true }).files.Dockerfile.split('\nFROM ').pop()), 'Git and the compiler: only when asked for, never in the final image');
  let r = nd({}, { 'pnpm-lock.yaml': '' }, { pm: 'pnpm@10' }); check(!r.first && !r.checks.some(x => /^npm, not|No package-lock/.test(x.label)), 'pnpm with its lockfile: nothing to warn about');
  check(blocks(nd({}, L, { pm: 'pnpm@10' }), 'No pnpm-lock.yaml') && nd({}, { 'bun.lock': '' }).checks.some(x => x.label === 'npm, not Bun'), 'no lockfile for the chosen one: a blocker; Bun: npm is used, and said');
  // devEngines
  const DE = { devEngines: { packageManager: { name: 'pnpm' } } };
  check(blocks(nd(DE, { 'pnpm-lock.yaml': '' }, { pm: 'pnpm@10' }), 'npm not allowed') && !nd(DE, { 'pnpm-lock.yaml': '' }, { pm: 'pnpm@10', start: 'node --run start' }).first, 'devEngines names pnpm: npm start is a blocker, node --run start isn\'t');
  check(!nd({ devEngines: { packageManager: { name: 'pnpm', onFail: 'warn' } } }, L).first, 'devEngines that only warns: no blocker');
  // scripts that call what isn't there
  check(blocks(nd({ scripts: { start: 'pnpm run serve' } }, { 'pnpm-lock.yaml': '' }, { pm: 'pnpm@10' }), 'Start script runs pnpm') && !nd({ scripts: { start: 'node pnpm.js' } }, L).first, 'a start script that calls pnpm: a blocker; a file with that name isn\'t');
  check(blocks(nd({ scripts: { start: 'node server.js', build: 'pnpm tsc' } }, L, { fw: 'generic' }), 'Build script runs pnpm') && !nd({ scripts: { start: 'node server.js', build: 'pnpm tsc' } }, { 'pnpm-lock.yaml': '' }, { fw: 'generic', pm: 'pnpm@10' }).first, 'a build script that calls pnpm: a blocker with npm, fine with pnpm');
  // install scripts
  const N = (s, fw, rc) => K.nodeNeeds({ scripts: s }, fw || '', rc || '');
  check(N({ postinstall: 'prisma generate' }).src && N({ prepare: 'husky && npm run build' }).src && !N({ prepare: 'husky' }).src && !N({ preinstall: 'npx only-allow pnpm' }).src && !N({ prepare: 'npm run build' }, 'express').src, 'install scripts: those that need the source, and those that don\'t');
  check(N({}, '', 'legacy-peer-deps=true\n').src && !N({}, '', '# legacy-peer-deps=true\nfund=false\n').src, '.npmrc settings that change the install');
  check(N({ postinstall: 'git config --global x y && gulp' }).tools && !N({ postinstall: 'git config --global x y' }).repo && N({ prepare: 'git config core.hooksPath .h' }).repo && !N({ prepare: 'git config core.hooksPath .h || true' }).repo && !N({ postinstall: 'node git.js' }).tools, 'git in install scripts: global settings need git, the rest a repository, unless failing is allowed');
  check(blocks(nd({ scripts: { start: 'node s', postinstall: 'git config --global x y' } }, L, { fw: 'generic' }), 'Install script needs Git') && !nd({ scripts: { start: 'node s', postinstall: 'git config --global x y' } }, L, { fw: 'generic', buildtools: true }).first, 'an install script that runs git: a blocker without Build tools, fine with them');
  check(blocks(nd({ scripts: { start: 'node s', prepare: 'git config core.hooksPath .h' } }, L, { fw: 'generic', buildtools: true }), 'Install script needs the Git repository') && !nd({ scripts: { start: 'node server.js', prepare: 'git config core.hooksPath .h' } }, L).first, 'one that needs the repository: a blocker, except in Express, whose image skips it');
  check(blocks(nd({ dependencies: { express: '4', 'node-sass': '^7' } }, L), 'node-sass') && !nd({ dependencies: { express: '4', sass: '1' } }, L).first && blocks(nd({ dependencies: { express: '4', canvas: '^2.11.2' } }, L), 'canvas') && !nd({ dependencies: { express: '4', canvas: '^3.0.0' } }, L).first, 'packages that can\'t be installed there, and their newer versions that can');
  // next.config
  const nx = (code, more, file) => nd({ scripts: { build: 'next build', start: 'next start' }, dependencies: { next: '15', react: '19' }, devDependencies: { '@next/bundle-analyzer': '15', typescript: '5' }, ...more }, { ...L, [file || 'next.config.js']: code }, { fw: 'next' });
  check(blocks(nx("const a = require('@next/bundle-analyzer')({});\nmodule.exports = a({});\n"), 'Development packages') && blocks(nx("import a from '@next/bundle-analyzer';\nexport default a({});\n", {}, 'next.config.mjs'), 'Development packages'), 'next.config loads a development package: a blocker (the app was run without it, and stops)');
  check(!nx("// require('@next/bundle-analyzer')\nmodule.exports = process.env.ANALYZE ? {\n  ...require('@next/bundle-analyzer')\n} : {};\n").first && !nx("import type { X } from 'typescript';\nexport default {};\n", {}, 'next.config.ts').first && !nx("const a = require('@next/bundle-analyzer');\n", { dependencies: { next: '15', '@next/bundle-analyzer': '15' } }).first, 'a comment, a conditional load, a type, or a package in dependencies: not');
  { const code = { 'next.config.js': "const w = require('webpack');\nmodule.exports = {};\n" }, pj = { scripts: { build: 'next build', start: 'next start' }, dependencies: { next: '15', plug: '^1' }, devDependencies: { webpack: '^5' } };
    const yl = d => '# yarn lockfile v1\n\n\nplug@^1:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/plug"\n  dependencies:\n' + d + '\n"webpack@^5", webpack@5:\n  version "5.0.0"\n', nl = dev => JSON.stringify({ packages: { 'node_modules/webpack': { version: '5', ...(dev ? { dev: true } : {}) } } });
    check(blocks(nd(pj, { ...code, 'yarn.lock': yl('    other "1"\n') }, { fw: 'next', pm: 'yarn@1' }), 'Development packages') && !nd(pj, { ...code, 'yarn.lock': yl('    webpack "5"\n') }, { fw: 'next', pm: 'yarn@1' }).first, 'yarn.lock: a development package that a runtime one needs too stays in the image');
    check(blocks(nd(pj, { ...code, 'package-lock.json': nl(true) }, { fw: 'next' }), 'Development packages') && !nd(pj, { ...code, 'package-lock.json': nl(false) }, { fw: 'next' }).first, 'package-lock.json: the same');
    check(nd({}, { 'yarn.lock': 'a@1:\n  resolved "https://npm.corp.example/a"\n' }, { pm: 'yarn@1' }).checks.some(x => x.label === 'Packages from npm.corp.example'), 'yarn.lock: packages from another registry are named'); }
  for (const x of [{}, { pm: 'pnpm@10' }, { pm: 'yarn@1' }, { srcfirst: true }]) {
    const D = K.generate({ lang: 'node', fw: 'next', ...x }).files.Dockerfile, a = D.indexOf('cp -rL node_modules/typescript'), b = D.search(/npm prune|pnpm prune|--production/), z = D.indexOf('cp -r /tmp/typescript');
    check(a > 0 && a < b && b < z && z < D.lastIndexOf('\nFROM ') && !/\/tmp\/typescript/.test(K.generate({ lang: 'node', fw: 'nest', ...x }).files.Dockerfile), 'Next.js, ' + JSON.stringify(x) + ': TypeScript survives the pruning, for next.config.ts'); }
  check(blocks(nd({ dependencies: { express: '4', bcrypt: '3.0.1' } }, L), 'bcrypt 3.0.1') && !nd({ dependencies: { express: '4', bcrypt: '^5.1.1' } }, L).first && K.nodeNeeds({ dependencies: { bcrypt: '^4.0.1' } }, 'express').tools && !K.nodeNeeds({ dependencies: { bcrypt: '^5.1.1' } }, 'express').tools, 'bcrypt: 3 can\'t be compiled for Node.js 24, 4 needs a compiler, 5 neither');
  // folders
  const sub = (d, dep) => ({ [d + '/package.json']: JSON.stringify({ scripts: { start: 'x' }, dependencies: { [dep]: '1' } }) });
  r = rd({ lang: 'node', fw: 'generic' }, { 'package.json': '{"name":"root","devDependencies":{"husky":"9"}}', ...sub('apps/server', 'fastify'), ...sub('apps/web', 'next') }, { startFound: false });
  check(r.first.label === 'No app in the top folder' && /apps\/server \(Fastify\), apps\/web \(Next\.js\)/.test(r.first.detail), 'a root without an app: says which folders have one');
  check(!nd({}, { ...L, ...sub('client', 'next') }).first && !nd({ scripts: {}, main: 'server.js' }, { ...L, ...sub('admin', 'express') }).checks.some(x => x.label === 'No app in the top folder'), 'an app at the top with another below: not');
  check(blocks(nd({ dependencies: { express: '4', '@acme/ui': 'workspace:*' } }, L), 'Packages from the workspace'), 'a package from the workspace around the folder: a blocker');
}

// ---- every project file the rules look at is one the scanner reads
{ const src = fs.readFileSync(new URL('../gen.js', import.meta.url), 'utf8'), names = new Set([...src.matchAll(/\btxt\('([^']+)'\)/g)].map(m => m[1])), missing = [...names].filter(n => !K.readinessWants(n, 10));
  check(names.size > 8 && !missing.length, 'every file a rule reads is read by the scanner' + (missing.length ? ', except ' + missing.join(', ') : ' (' + names.size + ')'));
  check(['base', 'production', 'prod', 'dev', 'common', 'local'].every(n => K.readinessWants('requirements/' + n + '.txt', 10)) && !K.readinessWants('notes/base.txt', 10) && !K.readinessWants('.env', 10), 'requirements/*.txt is read; other text files and .env aren\'t');
  const inc = K.reqIncludes('requirements/web/a.txt', '-r ../base.txt # c\n-rb.txt\n--constraint=c.txt\n-r ../../../x.txt\n-r /etc/x.txt\n-r https://u:p@h.example/r.txt\n# -r no.txt\nrequests\n--requirement\n').map(x => x.to || (x.url ? x.raw : 'outside'));
  check(inc.join() === 'requirements/base.txt,requirements/web/b.txt,requirements/web/c.txt,outside,outside,https://h.example/r.txt', 'includes are found from the including file\'s folder, stay in the project, and hide logins'); }

// ---- Django with several wsgi.py files: the same answer for every order the folders are listed in
{ const perms = a => a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(r => [x, ...r]));
  const w = s => 'import os\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "' + s + '")\nfrom django.core.wsgi import get_wsgi_application\napplication = get_wsgi_application()\n';
  const man = s => 'import os, django\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", ' + (/^[\w.]+\.\w+$/.test(s) ? '"' + s + '"' : s) + ')\n', app = m => 'WSGI_APPLICATION = "' + m + '.application"\n';
  const two = { 'demo/wsgi.py': w('demo.settings'), 'demo/settings.py': '', 'other/wsgi.py': w('other.settings'), 'other/settings.py': '' };
  const T = [
    ['manage.py names the settings', { ...two, 'manage.py': man('demo.settings') }, 'demo.wsgi'],
    ['the same, the other project', { ...two, 'manage.py': man('other.settings') }, 'other.wsgi'],
    ['no configuration', { ...two, 'manage.py': 'import django\n' }, ['demo.wsgi', 'other.wsgi']],
    ['three, no configuration', { ...two, 'alpha/wsgi.py': w('alpha.settings') }, ['alpha.wsgi', 'demo.wsgi', 'other.wsgi']],
    ['WSGI_APPLICATION in the settings', { ...two, 'manage.py': man('config.settings'), 'config/settings.py': app('other.wsgi') }, 'other.wsgi'],
    ['WSGI_APPLICATION in base settings', { ...two, 'manage.py': man('config.settings.local'), 'config/settings/__init__.py': '', 'config/settings/local.py': 'from .base import *\n', 'config/settings/base.py': app('demo.wsgi') }, 'demo.wsgi'],
    ['WSGI_APPLICATION deeper in the project', { ...two, 'manage.py': man('backend.conf.settings'), 'backend/conf/settings.py': app('backend.conf.wsgi'), 'backend/conf/wsgi.py': w('backend.conf.settings') }, 'backend.conf.wsgi'],
    ['commented-out WSGI_APPLICATION', { ...two, 'manage.py': man('demo.settings'), 'demo/settings.py': '# ' + app('other.wsgi') }, 'demo.wsgi'],
    ['commented-out settings in manage.py', { ...two, 'manage.py': '# ' + man('other.settings').split('\n')[1] + '\n' + man('demo.settings') }, 'demo.wsgi'],
    ['settings chosen by a variable, one project', { ...two, 'manage.py': 'mod = "demo.production" if x else "demo.settings"\n' + man('mod') }, 'demo.wsgi'],
    ['settings chosen by a variable, two projects', { ...two, 'manage.py': 'mod = "demo.settings" if x else "other.settings"\n' + man('mod') }, ['demo.wsgi', 'other.wsgi']],
    ['the Procfile', { ...two, 'manage.py': 'import django\n', 'Procfile': 'release: python manage.py migrate\nweb: gunicorn other.wsgi --log-file -\n' }, 'other.wsgi'],
    ['the Procfile and WSGI_APPLICATION disagree', { ...two, 'manage.py': man('demo.settings'), 'demo/settings.py': app('demo.wsgi'), 'Procfile': 'web: gunicorn other.wsgi:application\n' }, ['demo.wsgi', 'other.wsgi']],
    ['WSGI_APPLICATION names a file that starts other settings', { ...two, 'manage.py': man('demo.settings'), 'demo/settings.py': app('other.wsgi') }, ['demo.wsgi', 'other.wsgi']],
    ['its wsgi.py is missing, another project has one', { 'manage.py': man('demo.settings'), 'demo/settings.py': app('demo.wsgi'), 'other/wsgi.py': w('other.settings') }, []],
    ['one project', { 'manage.py': 'import django\n', 'mysite/wsgi.py': w('mysite.settings') }, 'mysite.wsgi'],
    ['one project, settings elsewhere', { 'manage.py': man('config.settings'), 'config/settings.py': '', 'mysite/wsgi.py': w('config.settings') }, 'mysite.wsgi'],
    ['tests and examples have one too', { 'manage.py': 'import django\n', 'mysite/wsgi.py': w('mysite.settings'), 'tests/wsgi.py': w('tests.settings'), 'examples/wsgi.py': w('examples.settings') }, 'mysite.wsgi'],
    ['under src/', { 'src/manage.py': man('demo.settings'), 'src/demo/wsgi.py': w('demo.settings'), 'src/other/wsgi.py': w('other.settings') }, '--pythonpath src demo.wsgi'],
    ['under src/, no configuration', { 'src/manage.py': 'import django\n', 'src/demo/wsgi.py': w('demo.settings'), 'src/other/wsgi.py': w('other.settings') }, ['--pythonpath src demo.wsgi', '--pythonpath src other.wsgi']],
    ['settings that import each other', { ...two, 'manage.py': man('demo.settings'), 'demo/settings.py': 'from .b import *\n', 'demo/b.py': 'from .settings import *\n' }, 'demo.wsgi']];
  for (const [what, f, want] of T) {
    const top = [...new Set(Object.keys(f).filter(p => p.includes('/')).map(p => p.split('/')[0]))], src = [...new Set(Object.keys(f).filter(p => /^src\/.+\//.test(p)).map(p => p.split('/')[1]))], got = new Set();
    for (const t of perms(top)) for (const s of perms(src)) { const e = await K.djangoEntry(t, s, async p => p in f ? f[p] : null); got.add(JSON.stringify(e.start || e.choices)); }
    check(got.size === 1 && got.has(JSON.stringify(want)), 'Django, ' + what + ': ' + [...got].join(' or '));
  } }

console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
