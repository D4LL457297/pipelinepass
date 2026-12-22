// Temporary services for CI tests (PostgreSQL, MySQL, Redis), run for real: for each CI provider, the generated
// test job is started the way that provider starts it, against sample apps whose tests need those services.
//   node tests/test-db.mjs <node-postgres|python-postgres|node-mysql|python-redis>
//   GitHub:    each service with its port published and its health check, the job's env, the run: steps (in the job's image)
//   GitLab:    each service on a network under its alias, with the job's variables (GitLab passes them to services
//              too) and its own, the job's script
//   Bitbucket: the services sharing the step's network (localhost), the script lines
//   Jenkins:   the Test stage's own shell, as Jenkins runs it, with docker on this machine
// Also checks that the sample really needs its service (its tests fail without it), that switching the services
// off leaves no trace in the files, and that Jenkins leaves no container behind.
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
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
  'python-redis': { lang: 'python', on: { ciredis: true } }
};
const sample = process.argv[2], S = SAMPLES[sample];
if (!S) throw new Error('usage: node tests/test-db.mjs ' + Object.keys(SAMPLES).join('|'));
const lang = S.lang, src = path.join(root, 'examples', sample);
let failed = 0;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + sample + ': ' + what); if (!ok) failed++; };
const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const tag = 'ppdb' + process.pid, started = [], nets = [];
const copy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), tag + '-')); fs.cpSync(src, d, { recursive: true }); return d; };
const OFF = { cipg: false, cimysql: false, ciredis: false };
const gen = (ci, more) => K.generate(Object.assign({ ci, lang, deploy: 'none' }, OFF, S.on, more)).files;
const envArgs = env => Object.entries(env || {}).flatMap(([k, v]) => ['-e', k + '=' + v]);
const start = (name, ...args) => { started.push(name); const r = docker('run', '-d', '--name', name, ...args); if (r.status !== 0) console.log(r.stderr); };
const run = (args, script) => {
  const r = spawnSync('docker', ['run', '--rm', ...args, 'sh', '-ec', script], { encoding: 'utf8' });
  if (r.status !== 0) console.log((r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
  return r.status;
};
const healthy = (name, cmd) => { for (let i = 0; i < 120; i++) { if (docker('exec', name, 'sh', '-c', cmd).status === 0) return true; execFileSync('sleep', ['1']); } return false; };
const labels = Object.keys(S.on).map(k => Object.values(K.TEST_SVCS).find(t => t.key === k).label).join(' + ');

try {
  // ---- switched off: nothing about a service in any file
  for (const ci of ['github', 'gitlab', 'bitbucket', 'jenkins']) {
    const off = Object.values(K.generate(Object.assign({ ci, lang, deploy: 'none' }, OFF)).files).join('\n');
    check(!/(postgres|mysql|redis):[\d.]+|PGHOST|MYSQL_HOST|REDIS_HOST|Temporary (PostgreSQL|MySQL|Redis)/.test(off), ci + ': switched off, the generated files start no service');
  }

  // ---- GitHub
  { const wf = yaml.load(gen('github')['.github/workflows/ci.yml']), job = wf.jobs.test, img = K.LANGS[lang].image;
    const ids = Object.keys(job.services);
    check(ids.length === Object.keys(S.on).length && ids.every(i => /--health-cmd/.test(job.services[i].options)), 'github: ' + labels + ' as services, each with a health check');
    // Without the services the same tests fail: the sample really needs them (nothing is listening yet)
    const off = yaml.load(K.generate(Object.assign({ ci: 'github', lang, deploy: 'none' }, OFF)).files['.github/workflows/ci.yml']);
    check(run(['--network', 'host', '-v', copy() + ':/src', '-w', '/src', img], off.jobs.test.steps.filter(s => s.run).map(s => s.run).join('\n')) !== 0, 'github: without the services the tests fail (the sample needs them)');
    for (const id of ids) {
      const svc = job.services[id], port = String(svc.ports[0]).split(':'), name = tag + '-gh-' + id;
      start(name, '-p', '127.0.0.1:' + port[0] + ':' + port[1], ...envArgs(svc.env), svc.image);
      check(healthy(name, svc.options.match(/--health-cmd "([^"]+)"/)[1]), 'github: ' + id + ' passes its health check');
    }
    check(run(['--network', 'host', ...envArgs(job.env), '-v', copy() + ':/src', '-w', '/src', img], job.steps.filter(s => s.run).map(s => s.run).join('\n')) === 0, 'github: wait, migrate and the tests pass against the temporary services');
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
    const sh = stage.match(/script: '''\n([\s\S]*?)\n\s*'''\)/)[1];
    check(/post \{\s*always \{\s*sh 'docker rm -f/.test(stage), 'jenkins: the services are also removed when the build is aborted');
    const build = tag + '-jk';
    const r = spawnSync('sh', ['-xe', '-c', sh], { encoding: 'utf8', env: Object.assign({}, process.env, { WORKSPACE: copy(), BUILD_TAG: build }) });
    if (r.status !== 0) console.log((r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
    check(r.status === 0, 'jenkins: the Test stage starts ' + labels + ', migrates and the tests pass');
    check(docker('ps', '-aq', '--filter', 'label=pipelinepass-build=' + build).stdout.trim() === '', 'jenkins: no service container left behind'); }
} finally {
  for (const n of started) docker('rm', '-f', n);
  for (const n of nets) docker('network', 'rm', n);
}
if (failed) { console.log(failed + ' check(s) failed'); process.exit(1); }
console.log('all temporary service checks passed');
