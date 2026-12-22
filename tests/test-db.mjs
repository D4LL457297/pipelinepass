// The temporary PostgreSQL for CI tests, run for real: for each CI provider, the generated test job is started
// the way that provider starts it, against a sample app whose tests need the database and its migration.
//   node tests/test-db.mjs <node-postgres|python-postgres>
//   GitHub:    the service with its port published, the job's env, the run: steps (in the job's image)
//   GitLab:    the service on a network under its alias, the job's variables (GitLab passes them to services too)
//   Bitbucket: the service sharing the step's network (localhost), the script lines
//   Jenkins:   the Test stage's own shell, as Jenkins runs it, with docker on this machine
// Also checks that the sample really needs the database (its tests fail without it), that switching the
// database off leaves no trace in the files, and that Jenkins leaves no container behind.
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const K = require(path.join(root, 'gen.js'));
const yaml = require(path.join(root, 'tools/node_modules/js-yaml'));

const sample = process.argv[2];
const lang = { 'node-postgres': 'node', 'python-postgres': 'python' }[sample];
if (!lang) throw new Error('usage: node tests/test-db.mjs node-postgres|python-postgres');
const src = path.join(root, 'examples', sample);
let failed = 0;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + sample + ': ' + what); if (!ok) failed++; };
const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const tag = 'ppdb' + process.pid;
const copy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), tag + '-')); fs.cpSync(src, d, { recursive: true }); return d; };
const gen = (ci, more) => K.generate(Object.assign({ ci, lang, deploy: 'none', cipg: true }, more)).files;
const envArgs = env => Object.entries(env || {}).flatMap(([k, v]) => ['-e', k + '=' + v]);
const run = (args, script) => {
  const r = spawnSync('docker', ['run', '--rm', ...args, 'sh', '-ec', script], { encoding: 'utf8' });
  if (r.status !== 0) console.log((r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
  return r.status;
};
const waitHealthy = name => { for (let i = 0; i < 60; i++) { if (docker('exec', name, 'pg_isready', '-U', 'app').status === 0) return true; execFileSync('sleep', ['1']); } return false; };

try {
  // ---- switched off: nothing about a database in any file
  for (const ci of ['github', 'gitlab', 'bitbucket', 'jenkins']) {
    const off = Object.values(gen(ci, { cipg: false })).join('\n');
    check(!/postgres:\d|PGHOST|Temporary PostgreSQL/.test(off), ci + ': switched off, the generated files start no database');
  }

  // ---- GitHub
  { const wf = yaml.load(gen('github')['.github/workflows/ci.yml']), job = wf.jobs.test, svc = job.services.postgres;
    check(svc.image === 'postgres:16-alpine' && /pg_isready/.test(svc.options), 'github: a postgres service with a health check');
    const ver = yaml.load(gen('github', { pgver: '17' })['.github/workflows/ci.yml']).jobs.test.services.postgres.image;
    check(ver === 'postgres:17-alpine', 'github: the chosen version is used (' + ver + ')');
    const steps = job.steps.filter(s => s.run).map(s => s.run).join('\n'), img = K.LANGS[lang].image;
    // Without the database the same tests fail: the sample really needs it (nothing is listening yet)
    const off = gen('github', { cipg: false })['.github/workflows/ci.yml'];
    check(run(['--network', 'host', '-v', copy() + ':/src', '-w', '/src', img], yaml.load(off).jobs.test.steps.filter(s => s.run).map(s => s.run).join('\n')) !== 0, 'github: without the database the tests fail (the sample needs it)');
    const name = tag + '-gh', port = String(svc.ports[0]).split(':');
    docker('run', '-d', '--name', name, '-p', '127.0.0.1:' + port[0] + ':' + port[1], ...envArgs(svc.env), svc.image);
    check(waitHealthy(name), 'github: the service answers');
    check(run(['--network', 'host', ...envArgs(job.env), '-v', copy() + ':/src', '-w', '/src', img], steps) === 0, 'github: wait, migrate and the tests pass against the temporary database');
    docker('rm', '-f', name); }

  // ---- GitLab
  { const gl = yaml.load(gen('gitlab')['.gitlab-ci.yml']), job = gl.test, svc = job.services[0], net = tag + '-gl';
    docker('network', 'create', net);
    docker('run', '-d', '--name', tag + '-gl', '--network', net, '--network-alias', svc.alias, ...envArgs(job.variables), svc.name);
    check(run(['--network', net, ...envArgs(job.variables), '-v', copy() + ':/src', '-w', '/src', job.image], job.script.join('\n')) === 0, 'gitlab: the service reached by its alias; migrate and the tests pass');
    docker('rm', '-f', tag + '-gl'); docker('network', 'rm', net); }

  // ---- Bitbucket
  { const bb = yaml.load(gen('bitbucket')['bitbucket-pipelines.yml']), svc = bb.definitions.services.postgres;
    const step = bb.definitions.steps[0].step;
    check(step.services.includes('postgres'), 'bitbucket: the test step uses the postgres service');
    docker('run', '-d', '--name', tag + '-bb', ...envArgs(svc.variables), svc.image);
    check(run(['--network', 'container:' + tag + '-bb', '-v', copy() + ':/src', '-w', '/src', step.image], step.script.join('\n')) === 0, 'bitbucket: on localhost; migrate and the tests pass');
    docker('rm', '-f', tag + '-bb'); }

  // ---- Jenkins: the Test stage's shell, run as Jenkins runs it
  { const jf = gen('jenkins').Jenkinsfile;
    const stage = jf.slice(jf.indexOf("stage('Test')"), jf.indexOf("stage('Build')"));
    const sh = stage.match(/script: '''\n([\s\S]*?)\n\s*'''\)/)[1];
    check(/post \{\s*always \{\s*sh 'docker rm -f/.test(stage), 'jenkins: the database is also removed when the build is aborted');
    const build = tag + '-jk', w = copy();
    const r = spawnSync('sh', ['-xe', '-c', sh], { encoding: 'utf8', env: Object.assign({}, process.env, { WORKSPACE: w, BUILD_TAG: build }) });
    if (r.status !== 0) console.log((r.stdout || '').slice(-3000) + (r.stderr || '').slice(-3000));
    check(r.status === 0, 'jenkins: the Test stage starts the database, migrates and the tests pass');
    check(docker('ps', '-aq', '--filter', 'label=pipelinepass-build=' + build).stdout.trim() === '', 'jenkins: no database container left behind'); }
} finally {
  for (const n of [tag + '-gh', tag + '-gl', tag + '-bb']) docker('rm', '-f', n);
  docker('network', 'rm', tag + '-gl');
}
if (failed) { console.log(failed + ' check(s) failed'); process.exit(1); }
console.log('all temporary database checks passed');
