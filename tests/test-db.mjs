// Temporary services for CI tests (PostgreSQL, MySQL, Redis, MongoDB), run for real: for each CI provider, the generated
// test job is started the way that provider starts it, against sample apps whose tests need those services.
//   node tests/test-db.mjs <node-postgres|python-postgres|node-mysql|python-redis|node-mongo|python-mongo>
//   GitHub:    each service with its port published and its health check, the job's env, the run: steps (in the job's image)
//   GitLab:    each service on a network under its alias, with the job's variables (GitLab passes them to services
//              too) and its own, the job's script
//   Bitbucket: the services sharing the step's network (localhost), the script lines
//   Jenkins:   the Test stage's own shell, as Jenkins runs it, with docker on this machine
// Also checks that the sample really needs its service (its tests fail without it), that switching the services
// off leaves no trace in the files, and that Jenkins leaves no container or network behind. Isolation, as far as
// it can be shown on one machine: GitHub's ports answer on 127.0.0.1 and not on the machine's network address;
// Jenkins' services can't be reached from a container on Docker's default network. MySQL: the app account
// can't touch other databases, and root has a password. MongoDB: no anonymous access, and the app account can't
// manage users or roles, read the user table or run server commands.
import { createRequire } from 'node:module';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const K = require(path.join(root, 'gen.js'));
const yaml = require(path.join(root, 'tools/node_modules/js-yaml'));

// Each sample with the services switched on: one alone, and combinations (Redis runs next to a database)
const SAMPLES = {
  'node-postgres': { lang: 'node', on: { cipg: true } },
  'python-postgres': { lang: 'python', on: { cipg: true, ciredis: true } },
  'node-mysql': { lang: 'node', on: { cimysql: true, ciredis: true } },
  'python-redis': { lang: 'python', on: { ciredis: true } },
  'node-mongo': { lang: 'node', on: { cimongo: true } },
  'python-mongo': { lang: 'python', on: { cimongo: true, ciredis: true } }
};
const sample = process.argv[2], S = SAMPLES[sample];
if (!S) throw new Error('usage: node tests/test-db.mjs ' + Object.keys(SAMPLES).join('|'));
const lang = S.lang, src = path.join(root, 'examples', sample);
let failed = 0;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + sample + ': ' + what); if (!ok) { failed++; services(); } };
// After a failed check: is each service still running, how did it end, and what did it log last (test logins only)
const services = () => { for (const n of started) { const s = docker('inspect', '-f', '{{.State.Status}}, exit code {{.State.ExitCode}}, out of memory {{.State.OOMKilled}}, {{.State.Error}}', n); if (s.status !== 0) continue; const l = docker('logs', '--tail', '40', n); console.log('--- ' + n + ': ' + s.stdout.trim() + '\n' + (l.stdout + l.stderr).slice(-6000)); } };
const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const tag = 'ppdb' + process.pid, started = [], nets = [];
const copy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), tag + '-')); fs.cpSync(src, d, { recursive: true }); return d; };
const OFF = { cipg: false, cimysql: false, ciredis: false, cimongo: false };
const gen = (ci, more) => K.generate(Object.assign({ ci, lang, deploy: 'none' }, OFF, S.on, more)).files;
const envArgs = env => Object.entries(env || {}).flatMap(([k, v]) => ['-e', k + '=' + v]);
const start = (name, ...args) => { started.push(name); const r = docker('run', '-d', '--name', name, ...args); if (r.status !== 0) console.log(r.stderr); };
const run = (args, script) => {
  const r = spawnSync('docker', ['run', '--rm', ...args, 'sh', '-ec', script], { encoding: 'utf8' });
  if (r.status !== 0) console.log((r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
  return r.status;
};
// Can this machine (or a container on Docker's default network) open host:port?
const reach = (host, port) => spawnSync('node', ['-e', `require('net').connect(${port}, '${host}').on('connect', () => process.exit(0)).on('error', () => process.exit(1)); setTimeout(() => process.exit(2), 3000)`]).status === 0;
const reachFromBridge = (host, port) => docker('run', '--rm', 'node:24-alpine', 'node', '-e', `require('net').connect(${port}, '${host}').on('connect', () => process.exit(0)).on('error', () => process.exit(1)); setTimeout(() => process.exit(2), 3000)`).status === 0;
const healthy = (name, cmd) => { for (let i = 0; i < 120; i++) { if (docker('exec', name, 'sh', '-c', cmd).status === 0) return true; execFileSync('sleep', ['1']); } return false; };
const labels = Object.keys(S.on).map(k => Object.values(K.TEST_SVCS).find(t => t.key === k).label).join(' + ');

try {
  // ---- switched off: nothing about a service in any file
  for (const ci of ['github', 'gitlab', 'bitbucket', 'jenkins']) {
    const off = Object.values(K.generate(Object.assign({ ci, lang, deploy: 'none' }, OFF)).files).join('\n');
    check(!/(postgres|mysql|redis|mongo):[\d.]+|PGHOST|MYSQL_HOST|REDIS_HOST|MONGO_HOST|Temporary (PostgreSQL|MySQL|Redis|MongoDB)/.test(off), ci + ': switched off, the generated files start no service');
    const on = Object.values(gen(ci)).join('\n');
    check(!/nothing outside this job can reach|MYSQL_ALLOW_EMPTY_PASSWORD|-uroot"|mysql:\/\/root|MONGO(DB)?_UR[IL][=:]\s*"?mongodb:\/\/root/.test(on) && /self-hosted runner/.test(on), ci + ': no unqualified isolation claim, no empty MySQL password, no root in the tests\' MongoDB settings; self-hosted runners named');
  }

  // ---- The real GitHub run (verify.yml, test-services-github) uses exactly the generated services and settings
  if (sample === 'node-mysql') {
    const real = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/verify.yml'), 'utf8')).jobs['test-services-github'];
    const want = yaml.load(gen('github')['.github/workflows/ci.yml']).jobs.test;
    check(JSON.stringify(real.services) === JSON.stringify(want.services) && JSON.stringify(real.env) === JSON.stringify(want.env), 'verify.yml runs the generated MySQL and Redis services on GitHub itself, unchanged');
  }

  // ---- GitHub
  { const wf = yaml.load(gen('github')['.github/workflows/ci.yml']), job = wf.jobs.test, img = K.LANGS[lang].image;
    const ids = Object.keys(job.services);
    check(ids.length === Object.keys(S.on).length && ids.every(i => /--health-cmd/.test(job.services[i].options)), 'github: ' + labels + ' as services, each with a health check');
    // Without the services the same tests fail: the sample really needs them (nothing is listening yet)
    const off = yaml.load(K.generate(Object.assign({ ci: 'github', lang, deploy: 'none' }, OFF)).files['.github/workflows/ci.yml']);
    check(run(['--network', 'host', '-v', copy() + ':/src', '-w', '/src', img], off.jobs.test.steps.filter(s => s.run).map(s => s.run).join('\n')) !== 0 && docker('image', 'inspect', img).status === 0, 'github: without the services the tests fail (the sample needs them)');
    const addr = execFileSync('hostname', ['-I'], { encoding: 'utf8' }).trim().split(/\s+/).find(a => /^\d+\.\d+\.\d+\.\d+$/.test(a) && !a.startsWith('127.'));
    for (const id of ids) {
      const svc = job.services[id], m = String(svc.ports[0]).match(/^127\.0\.0\.1:(\d+):(\d+)$/), name = tag + '-gh-' + id;
      check(!!m, 'github: ' + id + ' is published on 127.0.0.1 only (' + svc.ports[0] + ')');
      if (!m) continue;
      start(name, '-p', svc.ports[0], ...envArgs(svc.env), svc.image);
      check(healthy(name, svc.options.match(/--health-cmd "([^"]+)"/)[1]), 'github: ' + id + ' passes its health check');
      check(reach('127.0.0.1', m[1]) && (!addr || !reach(addr, m[1])), 'github: ' + id + ' answers on 127.0.0.1, not on the machine\'s address (' + (addr || 'none found') + ')');
    }
    check(run(['--network', 'host', ...envArgs(job.env), '-v', copy() + ':/src', '-w', '/src', img], job.steps.filter(s => s.run).map(s => s.run).join('\n')) === 0, 'github: wait, migrate and the tests pass against the temporary services');
    if (ids.includes('mysql')) {
      const q = (user, sql) => docker('exec', tag + '-gh-mysql', 'mysql', '-u' + user, ...(user === 'app' ? ['-papp'] : []), '-e', sql).status === 0;
      const up = q('app', 'SELECT 1');  // a server that isn't there refuses everything: that proves nothing
      check(up && !q('root', 'SELECT 1'), 'mysql: root has a password (no login without one)');
      check(up && !q('app', 'CREATE DATABASE other_db') && !q('app', 'SELECT * FROM mysql.user'), 'mysql: the app account can\'t create other databases or read the system tables');
      check(q('app', 'CREATE DATABASE test_app; DROP DATABASE test_app'), 'mysql: the app account can create and drop test_* databases (test runners such as Django\'s)');
    }
    if (ids.includes('mongo')) {
      // mongosh in the service's own image, as root (with its password), as app, and with no login at all
      const q = (user, js) => docker('exec', tag + '-gh-mongo', 'mongosh', '--quiet', ...(user ? ['-u', user, '-p', user === 'root' ? 'test-only-root' : 'app', '--authenticationDatabase', 'admin'] : []), '--eval', js).status === 0;
      check(q('root', 'db.adminCommand({ ping: 1 })') && !q('', 'db.adminCommand({ listDatabases: 1 })'), 'mongo: no anonymous access (root logs in with its password only)');
      check(q('app', 'db.runCommand({ ping: 1 })') && !q('app', 'db.getSiblingDB("admin").createUser({ user: "x", pwd: "x", roles: ["root"] })') && !q('app', 'db.getSiblingDB("admin").grantRolesToUser("app", ["root"])')
        && !q('app', 'db.getSiblingDB("admin").system.users.findOne()') && !q('app', 'db.adminCommand({ setParameter: 1, logLevel: 2 })'), 'mongo: the app account can\'t manage users or roles, read the user table or change the server');
      check(q('app', 'db.getSiblingDB("test_x").a.insertOne({ a: 1 }); db.getSiblingDB("test_x").dropDatabase()'), 'mongo: the app account can create and drop its own test databases');
    }
    for (const id of ids) docker('rm', '-f', tag + '-gh-' + id); }

  // ---- GitLab
  { const job = yaml.load(gen('gitlab')['.gitlab-ci.yml']).test, net = tag + '-gl';
    docker('network', 'create', net); nets.push(net);
    for (const svc of job.services) start(tag + '-gl-' + svc.alias, '--network', net, '--network-alias', svc.alias, ...envArgs(Object.assign({}, job.variables, svc.variables)), svc.name);
    check(run(['--network', net, ...envArgs(job.variables), '-v', copy() + ':/src', '-w', '/src', job.image], job.script.join('\n')) === 0, 'gitlab: the services reached by their aliases; migrate and the tests pass');
    for (const svc of job.services) docker('rm', '-f', tag + '-gl-' + svc.alias); }

  // ---- Bitbucket
  { const bb = yaml.load(gen('bitbucket')['bitbucket-pipelines.yml']), step = bb.definitions.steps[0].step, first = tag + '-bb';
    check(Object.keys(S.on).length === step.services.length, 'bitbucket: the test step uses ' + step.services.join(', '));
    step.services.forEach((id, i) => { const svc = bb.definitions.services[id]; start(i ? first + '-' + id : first, ...(i ? ['--network', 'container:' + first] : []), ...envArgs(svc.variables), svc.image); });
    check(run(['--network', 'container:' + first, '-v', copy() + ':/src', '-w', '/src', step.image], step.script.join('\n')) === 0, 'bitbucket: on localhost; migrate and the tests pass');
    step.services.forEach((id, i) => docker('rm', '-f', i ? first + '-' + id : first)); }

  // ---- Jenkins: the Test stage's shell, run as Jenkins runs it
  { const jf = gen('jenkins').Jenkinsfile;
    const stage = jf.slice(jf.indexOf("stage('Test')"), jf.indexOf("stage('Build')"));
    // as Groovy hands it to the shell: in a ''' string, \\ is one backslash
    const sh = stage.match(/script: '''\n([\s\S]*?)\n\s*'''\)/)[1].replace(/\\\\/g, '\\');
    check(/post \{\s*always \{\s*sh 'docker rm -f/.test(stage), 'jenkins: the services are also removed when the build is aborted');
    check(!/\s(-p|--publish)\s/.test(sh), 'jenkins: no port published on the agent');
    const build = tag + '-jk';
    // output to a file, not a pipe: the checks below block this process for a while
    const logf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pp-jk-')), 'log'), fd = fs.openSync(logf, 'w');
    const p = spawn('sh', ['-xe', '-c', sh], { stdio: ['ignore', fd, fd], env: Object.assign({}, process.env, { WORKSPACE: copy(), BUILD_TAG: build }) });
    const done = new Promise(res => p.on('exit', res));
    // While the stage runs: its services are on a network of their own, out of reach from Docker's default one
    let netName = '';
    for (let i = 0; i < 90 && !netName; i++) { netName = docker('network', 'ls', '--format', '{{.Name}}', '--filter', 'label=pipelinepass-build=' + build).stdout.trim().split('\n')[0]; if (!netName) execFileSync('sleep', ['1']); }
    let ip = '';
    for (let i = 0; i < 30 && netName && !ip; i++) { ip = (Object.values(JSON.parse(docker('network', 'inspect', netName).stdout)[0].Containers || {})[0] || {}).IPv4Address || ''; if (!ip) execFileSync('sleep', ['1']); }
    if (ip) {
      const port = Object.values(K.TEST_SVCS).find(t => t.key === Object.keys(S.on)[0]).port;
      check(netName.startsWith('pipelinepass-') && !reachFromBridge(ip.split('/')[0], port), 'jenkins: on its own network (' + netName + '), not reachable from Docker\'s default network');
    } else check(false, 'jenkins: the services started');
    const code = await done;
    fs.closeSync(fd);
    if (code !== 0) console.log(fs.readFileSync(logf, 'utf8').slice(-4000));
    check(code === 0, 'jenkins: the Test stage starts ' + labels + ', migrates and the tests pass');
    check(docker('ps', '-aq', '--filter', 'label=pipelinepass-build=' + build).stdout.trim() === '' && docker('network', 'ls', '-q', '--filter', 'label=pipelinepass-build=' + build).stdout.trim() === '', 'jenkins: no service container or network left behind'); }
} finally {
  for (const n of started) docker('rm', '-f', n);
  for (const n of nets) docker('network', 'rm', n);
}
if (failed) { console.log(failed + ' check(s) failed'); process.exit(1); }
console.log('all temporary service checks passed');
