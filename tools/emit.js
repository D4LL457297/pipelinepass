// Writes generated files for the real-runner checks in .github/workflows/verify.yml.
//   node tools/emit.js <node|python|go|java> <outdir>  -> Dockerfile + .dockerignore into examples/<lang>, test.sh + meta.env into <outdir>
//   node tools/emit.js lint <outdir>                   -> generated workflows and Dockerfiles for actionlint / hadolint
const KG = require('../gen.js');
const fs = require('fs'), path = require('path');
const [what, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });

if (what === 'lint') {
  fs.mkdirSync(path.join(out, 'gh'), { recursive: true });
  fs.mkdirSync(path.join(out, 'docker'), { recursive: true });
  let i = 0;
  for (const lang of Object.keys(KG.LANGS)) {
    fs.writeFileSync(path.join(out, 'docker', 'Dockerfile.' + lang), KG.generate({ ci: 'github', lang }).files['Dockerfile']);
    for (const registry of ['builtin', 'generic']) for (const deploy of ['helm', 'none']) for (const scan of [true, false]) {
      const g = KG.generate({ ci: 'github', lang, registry, deploy, scan });
      fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-${registry}-${deploy}-${scan ? 'scan' : 'noscan'}.yml`), g.files['.github/workflows/ci.yml']);
    }
    const st = KG.generate({ ci: 'github', lang, deploy: 'helm', envs: 'staging', strict: true });
    fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-helm-staging-strict.yml`), st.files['.github/workflows/ci.yml']);
    for (const deploy of ['ecs', 'cloudrun', 'fly', 'render', 'ssh']) for (const envs of ['prod', 'staging']) {
      const g = KG.generate({ ci: 'github', lang, deploy, envs, ingress: true });
      fs.writeFileSync(path.join(out, 'gh', `${++i}-${lang}-${deploy}-${envs}.yml`), g.files['.github/workflows/ci.yml']);
    }
  }
  console.log('wrote', i, 'workflows');
} else {
  const lang = what;
  const g = KG.generate({ ci: 'gitlab', lang, app: 'kg-sample', deploy: 'helm', ingress: true, hpa: true });
  const dir = path.join(__dirname, '..', 'examples', lang);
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
  const sl = KG.generate({ ci: 'gitlab', lang, app: 'kg-sample', strict: true }).files['.gitlab-ci.yml'].split('\n');
  const strict = [];
  let on = false;
  for (const l of sl.slice(sl.indexOf('test:') + 1)) {
    if (l === '') break;
    if (l === '  script:') { on = true; continue; }
    if (on && l.startsWith('    - ')) strict.push(l.slice(6));
  }
  fs.writeFileSync(path.join(out, 'test-strict.sh'), 'set -e\n' + strict.join('\n') + '\n');
  const gl = KG.generate({ ci: 'github', lang, app: 'kg-sample' }).files['.github/workflows/ci.yml'].split('\n');
  const gcmds = gl.slice(gl.indexOf('  test:'), gl.indexOf('  build:')).filter(l => l.startsWith('      - run: ')).map(l => l.slice(13));
  fs.writeFileSync(path.join(out, 'test-github.sh'), 'set -e\n' + gcmds.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'meta.env'), [
    'TEST_IMAGE=' + image, 'PORT=' + g.config.port,
    'TRIVY_VERSION=' + KG.VERSIONS.trivy, 'TRIVY_FLAGS="' + KG.TRIVY_FLAGS + '"', ''].join('\n'));
  console.log(lang, '->', image, 'port', g.config.port, '\n' + cmds.join('\n'));
}
