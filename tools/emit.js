// Writes generated files for the real-runner checks in .github/workflows/verify.yml.
//   node tools/emit.js <sample> <outdir>  -> Dockerfile + .dockerignore into examples/<sample>, test.sh + meta.env into <outdir>
//     <sample> is a language (node, python, go, java), or language-framework (node-next, java-gradle, ...) for the
//     framework's sample app; node-generic uses examples/node.
//   node tools/emit.js lint <outdir>                   -> generated workflows and Dockerfiles for actionlint / hadolint
const KG = require('../gen.js');
const fs = require('fs'), path = require('path');
const [what, out] = process.argv.slice(2);
const FACTORY_START = 'gunicorn --bind 0.0.0.0:8000 app:create_app()';
const PYVER_START = 'uvicorn svc.main:app --host 0.0.0.0 --port 8000';
fs.mkdirSync(out, { recursive: true });

if (what === 'lint') {
  fs.mkdirSync(path.join(out, 'gh'), { recursive: true });
  fs.mkdirSync(path.join(out, 'docker'), { recursive: true });
  let i = 0;
  for (const lang of Object.keys(KG.LANGS)) {
    for (const fw of Object.keys(KG.FWS[lang])) {
      fs.writeFileSync(path.join(out, 'docker', 'Dockerfile.' + lang + '-' + fw), KG.generate({ ci: 'github', lang, fw }).files['Dockerfile']);
      const g = KG.generate({ ci: 'github', lang, fw, deploy: 'helm', envs: 'staging' });
      fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-${fw}.yml`), g.files['.github/workflows/ci.yml']);
    }
    for (const registry of ['builtin', 'generic']) for (const deploy of ['helm', 'none']) for (const scan of [true, false]) {
      const g = KG.generate({ ci: 'github', lang, registry, deploy, scan });
      fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-${registry}-${deploy}-${scan ? 'scan' : 'noscan'}.yml`), g.files['.github/workflows/ci.yml']);
    }
    const db = KG.generate({ ci: 'github', lang, cipg: true, pgver: '17', cimysql: true, ciredis: true, cimongo: true });  // temporary services for tests
    fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-testdb.yml`), db.files['.github/workflows/ci.yml']);
    const st = KG.generate({ ci: 'github', lang, deploy: 'helm', envs: 'staging', strict: true });
    fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-helm-staging-strict.yml`), st.files['.github/workflows/ci.yml']);
    for (const deploy of ['ecs', 'cloudrun', 'fly', 'render', 'ssh']) for (const envs of ['prod', 'staging']) {
      const g = KG.generate({ ci: 'github', lang, deploy, envs, ingress: true });
      fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-${deploy}-${envs}.yml`), g.files['.github/workflows/ci.yml']);
    }
  }
  console.log('wrote', i, 'workflows');
} else {
  // python-pyproject: a Flask app with only a pyproject.toml, started from an application factory
  // node-express-ts: TypeScript Express, started by its start script once the image has compiled it
  // node-ready: the page's "Ready to deploy" example (examples/try/ready), with the settings the page detects for it
  // python-factory: a Flask app factory in app.py, with the start command the page detects for it
  // (tools/test-readiness.mjs drops examples/python-factory and checks it gets exactly FACTORY_START)
  // java-quarkus: a Quarkus app (Maven, no Spring Boot), whose build makes target/quarkus-app/ instead of one jar
  // python-pyver: a FastAPI app in a package that requires Python 3.13 or newer, built with the 3.14 the page picks
  // from its .python-version
  const factory = what === 'python-factory', quarkus = what === 'java-quarkus', pyver = what === 'python-pyver';
  const pyproject = what === 'python-pyproject', expressTs = what === 'node-express-ts', ready = what === 'node-ready';
  // node-pnpm, node-yarn: installed with their own package manager. node-postinstall: npm, with an install script
  // that reads the source and runs git. Settings as the page detects them (tools/test-readiness.mjs checks)
  const NODEPM = { 'node-pnpm': { pm: 'pnpm@10', start: 'node --run start' }, 'node-yarn': { pm: 'yarn@1' }, 'node-postinstall': { srcfirst: true, buildtools: true } }[what];
  const [lang, fw] = NODEPM ? ['node', 'generic'] : pyproject || factory ? ['python', 'flask'] : ready ? ['node', 'express'] : quarkus ? ['java', 'maven'] : pyver ? ['python', 'fastapi'] : what.split('-');
  if (!KG.LANGS[lang] || (fw && !KG.FWS[lang][fw])) throw new Error('unknown sample ' + what);
  const S = Object.assign({ app: 'kg-sample', fw }, NODEPM || {}, pyproject ? { start: 'gunicorn --bind 0.0.0.0:8000 hello:create_app()' } : factory ? { start: FACTORY_START } : expressTs || ready ? { start: 'npm start' } : pyver ? { pyver: '3.14', start: PYVER_START } : {});
  const g = KG.generate(Object.assign({ ci: 'gitlab', lang, deploy: 'helm', ingress: true, hpa: true }, S));
  let dir = path.join(__dirname, '..', 'examples', ready ? 'try/ready' : what);
  if (!fs.existsSync(dir)) dir = path.join(__dirname, '..', 'examples', lang);
  fs.writeFileSync(path.join(dir, 'Dockerfile'), g.files['Dockerfile']);
  fs.writeFileSync(path.join(dir, '.dockerignore'), g.files['.dockerignore']);
  // Take the test commands straight from the generated .gitlab-ci.yml test job.
  const lines = g.files['.gitlab-ci.yml'].split('\n');
  const start = lines.indexOf('test:');
  const cmds = [];
  let inScript = false;
  for (const l of lines.slice(start + 1)) {
    if (l === '') break;
    if (l === '  script:') { inScript = true; continue; }
    if (inScript && l.startsWith('    - ')) cmds.push(l.slice(6));
  }
  const image = (lines.slice(start).find(l => l.startsWith('  image: ')) || '').slice(9);
  for (const [p, body] of Object.entries(g.files)) if (p.startsWith('chart/')) {
    fs.mkdirSync(path.join(out, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(out, p), body);
  }
  fs.writeFileSync(path.join(out, 'test.sh'), 'set -e\n' + cmds.join('\n') + '\n');
  // The same test step with Require tests on, and as GitHub Actions runs it, for the "no tests found" checks.
  const sl = KG.generate(Object.assign({ ci: 'gitlab', lang, strict: true }, S)).files['.gitlab-ci.yml'].split('\n');
  const strict = [];
  let on = false;
  for (const l of sl.slice(sl.indexOf('test:') + 1)) {
    if (l === '') break;
    if (l === '  script:') { on = true; continue; }
    if (on && l.startsWith('    - ')) strict.push(l.slice(6));
  }
  fs.writeFileSync(path.join(out, 'test-strict.sh'), 'set -e\n' + strict.join('\n') + '\n');
  const gl = KG.generate(Object.assign({ ci: 'github', lang }, S)).files['.github/workflows/ci.yml'].split('\n');
  const gcmds = gl.slice(gl.indexOf('  test:'), gl.indexOf('  build:')).filter(l => l.startsWith('      - run: ')).map(l => l.slice(13));
  fs.writeFileSync(path.join(out, 'test-github.sh'), 'set -e\n' + (g.config.buildtools ? 'apk add --no-cache git python3 make g++  # GitHub\'s runner has these; the image that stands in for it here doesn\'t\n' : '') + gcmds.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'meta.env'), [
    'TEST_IMAGE=' + image, 'PORT=' + g.config.port, 'SAMPLE_DIR=' + path.relative(path.join(__dirname, '..'), dir),
    'TRIVY_VERSION=' + KG.VERSIONS.trivy, 'TRIVY_FLAGS="' + KG.TRIVY_FLAGS + '"', ''].join('\n'));
  console.log(what, '->', image, 'port', g.config.port, '\n' + cmds.join('\n'));
}
