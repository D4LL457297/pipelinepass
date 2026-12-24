// Checks every generator combination: YAML parses, shell lines parse, rendered chart.
const KG = require('../gen.js');
const yaml = require('js-yaml');
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kgv-'));
const fails = [], lintNotes = new Set(), seenDocker = new Set(), seenGh = new Set();
let n = 0, chartN = 0, platformN = 0;
const seenScript = new Set();
const bad = (c, m) => fails.push(JSON.stringify(c) + ' :: ' + m);
const sub = s => s.replace(/\$\{\{[^}]*\}\}/g, 'X');
function shCheck(c, label, script) {
  const r = spawnSync('bash', ['-n'], { input: script });
  if (r.status) bad(c, label + ' shell syntax: ' + r.stderr + '\n' + script);
}

// Require tests only changes the test step, so it is checked on every CI × language × lint, with and without deploys,
// rather than multiplying every stack.
const strictSamples = [];
for (const ci of Object.keys(KG.CIS)) for (const lang of Object.keys(KG.LANGS)) for (const lint of [true, false])
  for (const d of [{ deploy: 'none' }, { deploy: 'helm', envs: 'staging' }, { deploy: 'ssh', envs: 'staging' }])
    strictSamples.push(Object.assign({ ci, lang, lint, registry: 'generic', scan: true, postgres: false, redis: false, strict: true }, d));
// Frameworks change the Dockerfile, start command and (Gradle) the test step: every framework other than the
// default, on every CI, with and without deploys.
const fwSamples = [];
for (const ci of Object.keys(KG.CIS)) for (const lang of Object.keys(KG.LANGS)) for (const fw of Object.keys(KG.FWS[lang]).slice(1))
  for (const d of [{ deploy: 'none' }, { deploy: 'helm', envs: 'staging', ingress: true }, { deploy: 'ssh', envs: 'prod' }, { deploy: 'cloudrun', envs: 'staging' }])
    fwSamples.push(Object.assign({ ci, lang, fw, gomain: 'cmd/server', lint: true, registry: 'generic', scan: true, postgres: true, redis: false }, d));
// Node.js with each package manager, and with the source first and build tools, on every CI
for (const ci of Object.keys(KG.CIS)) for (const fw of Object.keys(KG.FWS.node)) for (const x of KG.PMS.map(pm => ({ pm })).concat({ srcfirst: true, buildtools: true }, { buildtools: true, strict: true, pm: 'pnpm@10' }))
  fwSamples.push(Object.assign({ ci, lang: 'node', fw, deploy: 'helm', cipg: true }, x));
const extra = strictSamples.length + fwSamples.length;
for (const combo of KG.combos().concat(strictSamples, fwSamples)) {
  const cfg = Object.assign({ app: 'My Cool_App!' }, combo);
  const { ci, deploy, postgres } = cfg;
  n++;
  const g = KG.generate(cfg), f = g.files, c = g.config;

  // Setup helper and one-paste installer: parse, no leftover template markers, secrets never on a command line.
  const up = f['pipelinepass-up.sh'];
  if (!up) bad(cfg, 'pipelinepass-up.sh missing');
  else {
    shCheck(cfg, 'pipelinepass-up.sh', up);
    if (/@[A-Z]+@|#@if|#@end|\$\\\{|\\`/.test(up)) bad(cfg, 'up.sh has template leftovers');
    if (/--docker-password|--body "\$PP_REGISTRY_PASSWORD|-u "\$PP_BB/.test(up)) bad(cfg, 'up.sh puts a secret on a command line');
  }
  if (n % 16 === 1) shCheck(cfg, 'install', KG.install(g));
  for (const [p, body] of Object.entries(f)) {
    if (/\.ya?ml$/.test(p) && !p.includes('templates/')) {
      try { yaml.load(body); } catch (e) { bad(cfg, p + ': ' + e.message); }
    }
  }

  if (ci === 'gitlab') {
    const y = yaml.load(f['.gitlab-ci.yml']);
    for (const [k, j] of Object.entries(y)) {
      if (k === 'stages' || k === 'variables' || k.startsWith('.')) continue;
      if (!y.stages.includes(j.stage)) bad(cfg, 'gitlab stage missing ' + k);
      if (j.extends && !y[j.extends]) bad(cfg, 'gitlab extends missing');
      shCheck(cfg, 'gitlab ' + k, j.script.join('\n'));
    }
  }

  if (ci === 'bitbucket') {
    const y = yaml.load(f['bitbucket-pipelines.yml']);
    if (cfg.lang === 'go' && !y.definitions.caches.gomod) bad(cfg, 'bb go cache');
    y.pipelines.branches.main.forEach(s => s.step.script
      ? shCheck(cfg, 'bb ' + s.step.name, s.step.script.join('\n')) : bad(cfg, 'bb step without script'));
    if (!y.pipelines['pull-requests']['**'][0].step.name) bad(cfg, 'bb anchor');
  }

  if (ci === 'github') {
    const y = yaml.load(f['.github/workflows/ci.yml']);
    for (const [k, j] of Object.entries(y.jobs)) j.steps.forEach(s => s.run && shCheck(cfg, 'gh ' + k, sub(s.run)));
    // Approval before production: the production job's first step checks the environment's approval rule and stops
    // without it. Nothing (no checkout, no cloud login) may run before that check.
    const prod = y.jobs['deploy-production'];
    if (c.envs === 'staging' && deploy !== 'none') {
      if (!prod) bad(cfg, 'gh: no deploy-production job');
      else {
        if (prod.environment.name !== 'production') bad(cfg, 'gh: production job not in the production environment');
        if (!prod.steps[0].name.startsWith('Check that production requires approval')) bad(cfg, 'gh: production does not start with the approval check');
        if (!/required_reviewers/.test(prod.steps[0].run) || !/exit 1\s*$/.test(prod.steps[0].run)) bad(cfg, 'gh: approval check does not fail closed');
        if (!prod.permissions || prod.permissions.actions !== 'read') bad(cfg, 'gh: production job cannot read its approval rule');
        if (!/vars\.PRODUCTION_WITHOUT_APPROVAL/.test(JSON.stringify(prod.steps[0].env))) bad(cfg, 'gh: approval check ignores PRODUCTION_WITHOUT_APPROVAL');
      }
    } else if (/PRODUCTION_WITHOUT_APPROVAL/.test(f['.github/workflows/ci.yml'])) bad(cfg, 'gh: approval check without staging');
  }

  if (ci === 'jenkins') {
    const j = f['Jenkinsfile'];
    const stripped = j.replace(/'''[\s\S]*?'''/g, '').replace(/'[^'\n]*'/g, '').replace(/"[^"\n]*"/g, '').replace(/\/\/.*$/gm, '');
    let depth = 0;
    for (const ch of stripped) { if (ch === '{') depth++; if (ch === '}') depth--; }
    if (depth !== 0) bad(cfg, 'jenkins braces ' + depth);
    // as Groovy hands it to the shell: in a ''' string, \\ is one backslash
    (j.match(/'''([\s\S]*?)'''/g) || []).forEach(b => shCheck(cfg, 'jenkins block', b.slice(3, -3).replace(/\\\\/g, '\\')));
    (j.match(/sh '([^'\n]*)'/g) || []).forEach(b => shCheck(cfg, 'jenkins line', b.slice(4, -1)));
  }

  if (deploy === 'helm') {
    chartN++;
    const values = yaml.load(f['chart/values.yaml']);
    const dir = path.join(T, 'chart' + chartN);
    fs.mkdirSync(dir);
    const fl = ['deployment.yaml', 'service.yaml', 'ingress.yaml', 'hpa.yaml'].map(x => { const p = path.join(dir, x); fs.writeFileSync(p, f['chart/templates/' + x]); return p; });
    try {
      const out = execFileSync(process.env.TPL || '/tmp/bin/tpl', [JSON.stringify({ Values: values, Release: { Name: c.app, Service: 'Helm' } }), ...fl]).toString();
      const docs = yaml.loadAll(out).filter(Boolean);
      const dep = docs.find(d => d.kind === 'Deployment'), svc = docs.find(d => d.kind === 'Service');
      const ct = dep.spec.template.spec.containers[0];
      if (ct.ports[0].containerPort !== c.port) bad(cfg, 'port');
      if (dep.spec.selector.matchLabels['app.kubernetes.io/name'] !== dep.spec.template.metadata.labels['app.kubernetes.io/name']) bad(cfg, 'selector');
      if (svc.spec.selector['app.kubernetes.io/name'] !== c.app) bad(cfg, 'service selector');
      if (typeof ct.env[0].value !== 'string') bad(cfg, 'env value not a string');
      if (!dep.spec.template.spec.imagePullSecrets[0].name) bad(cfg, 'pull secret');
      if (!ct.resources.limits.memory) bad(cfg, 'resources');
      const ing = docs.find(d => d.kind === 'Ingress'), hpa = docs.find(d => d.kind === 'HorizontalPodAutoscaler');
      if (!!ing !== c.ingress) bad(cfg, 'ingress presence');
      if (ing && (ing.spec.rules[0].host !== c.host || ing.spec.tls[0].hosts[0] !== c.host || ing.spec.rules[0].http.paths[0].backend.service.name !== c.app)) bad(cfg, 'ingress content');
      if (!!hpa !== c.hpa) bad(cfg, 'hpa presence');
      if (hpa && (hpa.spec.scaleTargetRef.name !== c.app || 'replicas' in dep.spec)) bad(cfg, 'hpa/replicas');
      if (!hpa && dep.spec.replicas !== 2) bad(cfg, 'replicas');
      if (chartN === 1) fs.writeFileSync(path.join(T, 'rendered.yaml'), out);
    } catch (e) { bad(cfg, 'chart render: ' + e.message); }
    if (yaml.load(f['chart/Chart.yaml']).name !== c.app || !/^[a-z0-9-]+$/.test(c.app)) bad(cfg, 'chart name');
  }

  if (deploy === 'helm') {
    const want = c.envs === 'staging' ? 2 : 1;
    const ciFile = f[KG.CIS[ci].file];
    const n = (ciFile.match(/helm upgrade --install/g) || []).length;
    if (n !== want) bad(cfg, 'deploy count ' + n);
    if (c.envs === 'staging' && !ciFile.includes(c.ns + '-staging')) bad(cfg, 'staging namespace');
    if (c.ingress && !ciFile.includes('ingress.host=staging.') && c.envs === 'staging') bad(cfg, 'staging host');
  }
  if (deploy !== 'helm' && deploy !== 'none') {
    platformN++;
    const ciFile = f[KG.CIS[ci].file];
    const script = { ecs: 'deploy/ecs-deploy.sh', cloudrun: 'deploy/cloudrun-deploy.sh', fly: 'deploy/fly.sh deploy', render: 'deploy/render-deploy.sh', ssh: 'deploy/ssh-deploy.sh' }[deploy];
    const want = c.envs === 'staging' ? 2 : 1, got = ciFile.split(script).length - 1;
    if (got !== want) bad(cfg, deploy + ' deploy count ' + got);
    if (c.envs === 'staging' && !ciFile.includes(deploy === 'render' ? 'STAGING_RENDER_SERVICE_ID' : c.app + '-staging')) bad(cfg, deploy + ' staging name');
    if (!/^deploy\/$/m.test(f['.dockerignore'])) bad(cfg, '.dockerignore misses deploy/');
    if (KG.REGS[c.registry] && /REGISTRY_PASSWORD|CI_REGISTRY_PASSWORD|secrets\.GITHUB_TOKEN \}\} \| docker login/.test(ciFile)) bad(cfg, 'platform registry but pushes with a registry password');
    for (const [p, body] of Object.entries(f)) if (/^deploy\/.*\.sh$/.test(p) && !seenScript.has(body)) {
      seenScript.add(body);
      shCheck(cfg, p, body);
      const r = spawnSync('sh', ['-n'], { input: body });  // run with sh: must be POSIX, not bash
      if (r.status) bad(cfg, p + ' is not POSIX sh: ' + r.stderr);
    }
    if (deploy === 'ecs') {
      const td = JSON.parse(f['ecs/task-definition.json']), ct = td.containerDefinitions[0];
      if (ct.portMappings[0].containerPort !== c.port || ct.image !== '{{IMAGE}}' || !td.executionRoleArn.includes('{{ACCOUNT}}')) bad(cfg, 'ecs task definition');
    }
    if (deploy === 'fly' && !(f['fly.toml'].includes('internal_port = ' + c.port) && f['fly.toml'].includes('app = "' + c.app + '"'))) bad(cfg, 'fly.toml');
    if (deploy === 'ssh') {
      const vm = yaml.load(f['deploy/compose.yml']);
      if (!!vm.services.caddy !== c.ingress) bad(cfg, 'caddy presence');
      if (!c.ingress && vm.services.app.ports[0].split('  ')[0] !== '80:' + c.port) bad(cfg, 'vm port');
      if (c.ingress && !vm.services.caddy.command.includes('app:' + c.port)) bad(cfg, 'caddy upstream');
    }
    if (ci === 'github') {  // every variable a deploy step reads is in its env
      const y = yaml.load(ciFile);
      for (const [k, j] of Object.entries(y.jobs)) for (const st of j.steps) if (st.run && st.run.includes('deploy/')) {
        for (const m of st.run.matchAll(/"\$([A-Z_]+)"/g)) if (!(st.env && m[1] in st.env)) bad(cfg, 'gh ' + k + ' reads $' + m[1] + ' without env');
      }
      if (deploy === 'ecs' || deploy === 'cloudrun') {  // OIDC: no stored cloud keys, tokens only where a job logs in
        if (/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|GCP_SA_KEY_B64|secrets\./.test(ciFile)) bad(cfg, 'oidc workflow still reads a stored secret');
        if (/create-access-key|service-accounts keys create|ghsecret [A-Z]/.test(f['pipelinepass-up.sh'])) bad(cfg, 'oidc setup helper still creates a key');
        if (y.permissions['id-token']) bad(cfg, 'id-token: write for the whole workflow');
        for (const [k, j] of Object.entries(y.jobs)) {
          const logsIn = j.steps.some(st => /configure-aws-credentials|google-github-actions\/auth/.test(st.uses || ''));
          if (logsIn !== !!(j.permissions && j.permissions['id-token'] === 'write')) bad(cfg, 'gh ' + k + ': id-token permission and cloud login disagree');
          if (k === 'test' && logsIn) bad(cfg, 'the test job (runs on pull requests) logs in to the cloud');
        }
      }
    }
  }
  const comp = yaml.load(f['docker-compose.yml']);
  if (postgres && comp.services.app.depends_on.db.condition !== 'service_healthy') bad(cfg, 'compose depends_on');
}

console.log('dir:', T);
console.log('combinations:', n - extra, '+ Require tests:', strictSamples.length, '+ frameworks:', fwSamples.length, 'charts rendered:', chartN, 'other deploy targets:', platformN, 'failures:', fails.length);
console.log([...new Set(fails.map(x => x.split(' :: ')[1]))].slice(0, 12).join('\n-----\n'));
if (fails.length) process.exitCode = 1;
