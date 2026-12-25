/* PipelinePass generator engine — pure functions, runs in the browser and in Node. */
(function (root) {
  'use strict';

  const V = { trivy: '0.57.1', helm: 'v3.16.2', helmImage: 'alpine/helm:3.16.2', docker: '27',
    awsCli: 'amazon/aws-cli:2.44.5', gcloud: 'gcr.io/google.com/cloudsdktool/google-cloud-cli:596.0.1-slim',
    flyctl: '0.5.38', flySha: { x86_64: '14803c114f6fa127b84040e674bb59c59a0b02a6c4b028de522a6a7530ed3940', arm64: '4cc1a32741acc4cb566857b9d7edb2c852040fd969a3d12119b67bdde9de74c4' },
    awsCreds: 'aws-actions/configure-aws-credentials@v6', gcpAuth: 'google-github-actions/auth@v3',
    caddy: 'caddy:2.11.9-alpine', curl: 'curlimages/curl:8.24.0', alpine: 'alpine:3.25' };
  // GitLab only masks values made of a few safe characters, and a Fly.io token has spaces and commas
  // ("FlyV1 fm2_...,fm2_..."). There it is stored as FLY_API_TOKEN_B64: base64url without padding
  // (A-Z a-z 0-9 - _), which GitLab can always mask. This sh line turns it back into the token.
  const FLY_DECODE = 't="$(printf \'%s\' "$FLY_API_TOKEN_B64" | tr \'_-\' \'/+\')"; while [ $((${#t} % 4)) -ne 0 ]; do t="$t="; done; printf \'%s\' "$t" | base64 -d';
  const TRIVY_FLAGS = '--exit-code 1 --severity CRITICAL --ignore-unfixed --no-progress ' +
    '--db-repository public.ecr.aws/aquasecurity/trivy-db --java-db-repository public.ecr.aws/aquasecurity/trivy-java-db';

  const CIS = {
    gitlab: { label: 'GitLab CI', file: '.gitlab-ci.yml', builtin: 'GitLab Container Registry' },
    github: { label: 'GitHub Actions', file: '.github/workflows/ci.yml', builtin: 'GitHub Container Registry (ghcr.io)' },
    jenkins: { label: 'Jenkins', file: 'Jenkinsfile', builtin: null },
    bitbucket: { label: 'Bitbucket Pipelines', file: 'bitbucket-pipelines.yml', builtin: null }
  };

  // Where the pipeline deploys. ECS, Cloud Run and Fly.io bring their own registry (the image has to live there);
  // Render and VMs pull from the registry you pick.
  const DEPLOYS = {
    helm: { label: 'Kubernetes', head: 'Helm → Kubernetes' },
    ecs: { label: 'AWS ECS', head: 'AWS ECS (Fargate)', registry: 'ecr' },
    cloudrun: { label: 'Cloud Run', head: 'Google Cloud Run', registry: 'gar' },
    fly: { label: 'Fly.io', head: 'Fly.io', registry: 'fly' },
    render: { label: 'Render', head: 'Render' },
    ssh: { label: 'VM (SSH)', head: 'VM over SSH (Docker Compose)' },
    none: { label: 'Image only', head: 'build & push' }
  };
  const REGS = { ecr: 'Amazon ECR', gar: 'Google Artifact Registry', fly: 'the Fly.io registry (registry.fly.io)' };

  // A project with no requirements.txt installs what pyproject.toml's [project] table lists (PEP 621: setuptools,
  // Hatch, Flit, PDM, uv, Poetry 2), read at build time so there is no second file to keep in step. test: also the
  // test, tests, testing and dev extras and dependency groups (PEP 735), for the CI test job. srv: the server the
  // start command needs (gunicorn, uvicorn), added when the project doesn't list it.
  const pyprojectDeps = (test, srv) => 'python -c "import sys, tomllib; d = tomllib.load(open(\'pyproject.toml\', \'rb\')); '
    + 'p = d.get(\'project\') or sys.exit(\'No requirements.txt, and pyproject.toml has no [project] table (Poetry 1, Pipenv) - export a requirements.txt\'); '
    + '\'dependencies\' in p.get(\'dynamic\', []) and sys.exit(\'pyproject.toml lists its dependencies as dynamic - add a requirements.txt\'); '
    + 'r = p.get(\'dependencies\', [])'
    + (test ? ' + [x for k in (\'test\', \'tests\', \'testing\', \'dev\') for x in p.get(\'optional-dependencies\', {}).get(k, []) + d.get(\'dependency-groups\', {}).get(k, []) if isinstance(x, str)]' : '')
    + '; print(*r' + (srv ? ' + [\'' + srv + '\']' : '') + ', sep=chr(10))"';
  const LANGS = {
    node: {
      label: 'Node.js 24', port: 3000, image: 'node:24-alpine', hasStart: true,
      setup: () => ['npm ci'], lint: ['npm run lint --if-present'],
      // No test script (or npm init's placeholder) means no tests: reported as such, never as a pass.
      test: nt => ['case "$(npm pkg get scripts.test)" in "{}"|*"no test specified"*) ' + nt + ' ;; *) npm test ;; esac'],
      defaultStart: () => 'node server.js',
      gh: ['      - uses: actions/setup-node@v5', '        with:', '          node-version: 24', '          cache: npm'],
      bbCache: 'node',
      jenkinsVols: ['pipelinepass-npm:/root/.npm'],
      glCache: { vars: [], key: 'package-lock.json', paths: ['.npm/'], swap: ['npm ci', 'npm ci --cache .npm --prefer-offline'] }
    },
    python: {
      // The test job's image has a compiler and the PostgreSQL headers (psycopg2, uWSGI, packages without a wheel)
      label: 'Python 3.12', port: 8000, image: 'python:3.12', hasStart: true,
      // Test-only requirements files, when the project keeps its test dependencies apart
      setup: c => ['if [ -f requirements.txt ]; then pip install -r requirements.txt; else ' + pyprojectDeps(true) + ' > /tmp/pp-requirements.txt && pip install -r /tmp/pp-requirements.txt '
          + '&& { pip install --no-deps -e . || echo "Could not install the project itself (pip install -e .), so tests run against the source folder"; }; fi',
        'for f in requirements-dev.txt requirements-test.txt requirements_dev.txt requirements_test.txt; do if [ -f "$f" ]; then pip install -r "$f"; fi; done',
        'pip install pytest' + (c.lint ? ' ruff' : '')],
      // The project's own Ruff settings if it has them; otherwise only real errors (syntax errors, undefined
      // names, broken comparisons). Ruff's default rule set grows between releases, and style rules there failed
      // the first push of 10 of 12 real projects in tests/realworld.
      lint: ['if [ -f ruff.toml ] || [ -f .ruff.toml ] || grep -qs "^\\[tool\\.ruff" pyproject.toml; then ruff check .; else ruff check --select E9,F63,F7,F82 .; fi'],
      test: nt => ['pytest || { s=$?; [ "$s" -eq 5 ] || exit "$s"; ' + nt + '; }'],  // pytest exits 5 when it finds no tests
      defaultStart: p => 'gunicorn --bind 0.0.0.0:' + p + ' app:app',
      // setup-python looks only for requirements.txt unless told: without one it stops the job
      gh: ['      - uses: actions/setup-python@v6', '        with:', '          python-version: "3.12"', '          cache: pip', '          cache-dependency-path: |', '            **/requirements*.txt', '            pyproject.toml'],
      bbCache: 'pip',
      jenkinsVols: ['pipelinepass-pip:/root/.cache/pip'],
      glCache: { vars: ['PIP_CACHE_DIR: "$CI_PROJECT_DIR/.cache/pip"'], key: 'requirements.txt', paths: ['.cache/pip/'] }
    },
    go: {
      label: 'Go 1.26', port: 8080, image: 'golang:1.26', hasStart: false,
      // GOTOOLCHAIN=auto on each command: a go.mod that asks for a newer Go gets it, instead of failing. The golang
      // images set GOTOOLCHAIN=local in the environment, which `go env -w` can't override.
      setup: () => ['GOTOOLCHAIN=auto go mod download'], lint: ['GOTOOLCHAIN=auto go vet ./...'],
      // go list's output in a variable first: if go list itself fails, the step fails with its error, instead of
      // the empty output reading as "no tests". One line: GitHub runs each command as a step of its own.
      // -buildvcs=false: go list needs no version stamp, and reading one fails where git refuses a checkout owned by
      // another user (a CI container running as root on a mounted workspace, Jenkins's docker run)
      test: nt => ['PP_GOTESTS="$(GOTOOLCHAIN=auto go list -buildvcs=false -f "{{if or .TestGoFiles .XTestGoFiles}}x{{end}}" ./...)" || exit $?; if [ -z "$PP_GOTESTS" ]; then ' + nt + '; else GOTOOLCHAIN=auto go test ./...; fi'],
      defaultStart: () => '',
      gh: ['      - uses: actions/setup-go@v6', '        with:', '          go-version: "1.26"'],
      bbCache: 'gomod',
      jenkinsVols: ['pipelinepass-gomod:/go/pkg/mod', 'pipelinepass-gobuild:/root/.cache/go-build'],
      glCache: { vars: ['GOPATH: "$CI_PROJECT_DIR/.go"', 'GOCACHE: "$CI_PROJECT_DIR/.cache/go-build"'], key: 'go.sum', paths: ['.go/pkg/mod/', '.cache/go-build/'] }
    },
    java: {
      label: 'Java 21 (Maven)', port: 8080, image: 'maven:3.9-eclipse-temurin-21', hasStart: false,
      setup: () => [], lint: [],
      // clean: a Jenkins workspace keeps target/, so old reports could pass for tests that never ran
      test: nt => ['mvn -B clean verify', 'if [ -z "$(find . -path "*/target/*-reports/TEST-*.xml")" ]; then ' + nt + '; fi'],
      defaultStart: () => '',
      gh: ['      - uses: actions/setup-java@v5', '        with:', '          distribution: temurin', '          java-version: "21"', '          cache: maven'],
      bbCache: 'maven',
      jenkinsVols: ['pipelinepass-m2:/root/.m2'],
      glCache: { vars: ['MAVEN_OPTS: "-Dmaven.repo.local=$CI_PROJECT_DIR/.m2/repository"'], key: 'pom.xml', paths: ['.m2/repository/'] }
    }
  };

  // Frameworks. The first one of each language is its default, and gives the same files as before frameworks
  // existed. start: the default start command (p = port). build: compiled by npm run build in the Docker build.
  const GW = '$([ -x ./gradlew ] && echo ./gradlew || echo gradle)';  // the project's Gradle wrapper, else the image's Gradle
  const FWS = {
    node: {
      express: { label: 'Express', start: () => 'node server.js' },
      next: { label: 'Next.js', build: true, start: () => 'node_modules/.bin/next start' },
      nest: { label: 'NestJS', build: true, start: () => 'node dist/main.js' },
      generic: { label: 'Other', start: () => 'npm start' }
    },
    python: {
      flask: { label: 'Flask', start: p => 'gunicorn --bind 0.0.0.0:' + p + ' app:app' },
      fastapi: { label: 'FastAPI', start: p => 'uvicorn main:app --host 0.0.0.0 --port ' + p },
      // Most Django projects test with manage.py test, which plain pytest can't load (exit 2) or finds nothing in
      // (exit 5): then Django's runner runs them, after collectstatic as Heroku CI does (templates that use
      // {% static %} need the manifest). A pytest error is still an error when Django finds no tests either.
      django: { label: 'Django', start: (p, c) => 'gunicorn --bind 0.0.0.0:' + p + ' ' + c.app.replace(/-/g, '_') + '.wsgi', L: {
        test: nt => ['pytest || { s=$?; if [ "$s" -ne 2 ] && [ "$s" -ne 5 ]; then exit "$s"; fi; echo "pytest ran no tests, so trying the Django test runner"; ' +
          'python manage.py collectstatic --noinput > /dev/null 2>&1 || true; d=0; python manage.py test > .pp-test.log 2>&1 || d=$?; cat .pp-test.log; ' +
          'if grep -qE "^Ran 0 tests|NO TESTS RAN" .pp-test.log; then [ "$s" -eq 5 ] || exit "$s"; ' + nt + '; fi; [ "$d" -eq 0 ] || exit "$d"; }']
      } },
      generic: { label: 'Other', start: () => 'python app.py' }
    },
    go: {
      std: { label: 'Standard' },
      custom: { label: 'Custom build path' }
    },
    java: {
      spring: { label: 'Spring Boot' },
      maven: { label: 'Maven' },
      gradle: { label: 'Gradle', L: {
        label: 'Java 21 (Gradle)', image: 'gradle:8.14-jdk21',
        test: nt => [GW + ' --no-daemon clean test', 'if [ -z "$(find . -path "*/build/test-results/*/TEST-*.xml")" ]; then ' + nt + '; fi'],
        gh: ['      - uses: actions/setup-java@v5', '        with:', '          distribution: temurin', '          java-version: "21"',
          '      - uses: gradle/actions/setup-gradle@v5', '        with:', '          gradle-version: "8.14"'],
        bbCache: 'gradle',
        jenkinsVols: ['pipelinepass-gradle:/root/.gradle'],
        glCache: { vars: ['GRADLE_USER_HOME: "$CI_PROJECT_DIR/.gradle"'], key: ['build.gradle', 'build.gradle.kts'], paths: ['.gradle/caches/'] }
      } }
    }
  };
  // The language as this config uses it: Gradle swaps the build tool, image and caches.
  // Python follows the project's version (pyver) where PipelinePass has one: the CI image, setup-python and labels.
  const PYVERS = ['3.12', '3.13', '3.14'], PYDEF = '3.12';
  // Node.js: the project's own package manager, by its lockfile. Yarn 2 and later, and Bun, aren't here yet.
  const PMS = ['npm', 'pnpm@8', 'pnpm@9', 'pnpm@10', 'pnpm@11', 'pnpm@12', 'yarn@1'];
  const pmName = c => c.pm.split('@')[0], pmLock = c => ({ npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' })[pmName(c)];
  const NODE_TOOLS = 'apk add --no-cache git python3 make g++';
  // The test script, read without npm: npm refuses to run at all where devEngines names another package manager
  const nodeTest = (pm, nt) => 'case "$(node -p "(require(\'./package.json\').scripts || {}).test || \'\'")" in ""|*"no test specified"*) ' + nt + ' ;; *) ' + pm + ' test ;; esac';
  const nodeL = c => {
    const pm = pmName(c), L = {}, tools = c.buildtools && c.ci !== 'github' ? [NODE_TOOLS] : [];  // GitHub's runners have them
    if (pm === 'npm') { if (tools.length) L.setup = () => tools.concat('npm ci'); return L; }
    L.test = nt => [nodeTest(pm, nt)];
    if (pm === 'pnpm') {
      const inst = 'CI=true pnpm install --frozen-lockfile';  // it never asks: a reused workspace (Jenkins) can hold an older node_modules
      // Jenkins mounts the workspace: the store is named, or pnpm would put it in the workspace
      L.setup = () => tools.concat('npm install -g ' + c.pm, inst + (c.ci === 'jenkins' ? ' --store-dir /root/.local/share/pnpm/store' : ''));
      L.lint = ['pnpm run --if-present lint'];
      L.gh = ['      - uses: actions/setup-node@v5', '        with:', '          node-version: 24', '          package-manager-cache: false  # pnpm is installed below',
        '      - uses: actions/cache@v4', '        with:', '          path: ~/.local/share/pnpm/store', "          key: pnpm-${{ hashFiles('pnpm-lock.yaml') }}"];
      L.bbCache = null; L.jenkinsVols = ['pipelinepass-pnpm:/root/.local/share/pnpm'];
      L.glCache = { vars: [], key: 'pnpm-lock.yaml', paths: ['node_modules/.pnpm-store/'], swap: [inst, inst + ' --store-dir node_modules/.pnpm-store'] };  // in node_modules, where linters and test runners don't look
    } else {
      const inst = 'yarn install --frozen-lockfile';
      L.setup = () => tools.concat(inst);
      L.gh = LANGS.node.gh.map(x => x.replace('cache: npm', 'cache: yarn'));
      L.jenkinsVols = ['pipelinepass-yarn:/usr/local/share/.cache/yarn'];
      L.glCache = { vars: [], key: 'yarn.lock', paths: ['.yarn-cache/'], swap: [inst, inst + ' --cache-folder .yarn-cache'] };
    }
    return L;
  };
  const LL = c => {
    const L = Object.assign({}, LANGS[c.lang], FWS[c.lang][c.fw].L || {});
    if (c.lang === 'node' && c.pm) Object.assign(L, nodeL(c));
    if (c.lang === 'python' && c.pyver && c.pyver !== PYDEF) {
      const v = x => x.split(PYDEF).join(c.pyver);
      Object.assign(L, { label: v(L.label), image: v(L.image), gh: L.gh.map(v) });
    }
    return L;
  };
  const fwLabel = c => c.fw === Object.keys(FWS[c.lang])[0] ? LL(c).label : LL(c).label.replace(/ \(.*\)$/, '') + ' (' + FWS[c.lang][c.fw].label + ')';

  function slug(s, fallback) {
    const out = String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    return out || fallback;
  }

  function normalize(cfg) {
    cfg = cfg || {};
    const lang = LANGS[cfg.lang] ? cfg.lang : 'node';
    const ci = CIS[cfg.ci] ? cfg.ci : 'gitlab';
    const L = LANGS[lang];
    let port = parseInt(cfg.port, 10);
    if (!(port > 0 && port < 65536)) port = L.port;
    const app = slug(cfg.app, 'my-app');
    const branch = String(cfg.branch || 'main').trim().replace(/[^A-Za-z0-9._\/-]/g, '') || 'main';
    const deploy = DEPLOYS[cfg.deploy] ? cfg.deploy : 'helm';
    const registry = DEPLOYS[deploy].registry || ((CIS[ci].builtin && cfg.registry !== 'generic') ? 'builtin' : 'generic');
    const fw = FWS[lang][cfg.fw] ? cfg.fw : Object.keys(FWS[lang])[0];
    let start = L.hasStart ? String(cfg.start || '').trim() : '';
    if (L.hasStart && !start) start = FWS[lang][fw].start(port, { app });
    // Go: the package to build. "." unless Custom build path, which takes a path in the repo such as ./cmd/server.
    let gomain = '.';
    if (lang === 'go' && fw === 'custom') {
      gomain = String(cfg.gomain || '').trim().replace(/^\.?\/+/, '').replace(/\/+$/, '');
      if (!/^[A-Za-z0-9_][A-Za-z0-9._\/-]*$/.test(gomain) || gomain.split('/').some(x => x === '..' || x === '.')) gomain = 'cmd/' + app;
      gomain = './' + gomain;
    }
    return {
      app, ci, lang, fw, gomain, port, branch, registry, start,
      ns: slug(cfg.namespace, app),
      deploy,
      scan: cfg.scan !== false, lint: cfg.lint !== false, strict: !!cfg.strict,
      postgres: !!cfg.postgres, redis: !!cfg.redis,
      // Python's version: 3.12 unless the project needs a newer one (detected from requires-python or .python-version)
      pyver: lang === 'python' && PYVERS.includes(String(cfg.pyver)) ? String(cfg.pyver) : PYDEF,
      // Node.js: the package manager; the source copied before installing, for install scripts that read it (prisma
      // generate); Git and a compiler for the packages that need them
      pm: lang === 'node' && PMS.includes(String(cfg.pm)) ? String(cfg.pm) : 'npm',
      srcfirst: lang === 'node' && !!cfg.srcfirst && !/^(pnpm|yarn)@/.test(String(cfg.pm)), buildtools: lang === 'node' && !!cfg.buildtools,
      // A temporary PostgreSQL for the CI tests: only when switched on (the readiness check recommends it, never sets it)
      ...Object.fromEntries(Object.values(TEST_SVCS).flatMap(t => [[t.key, !!cfg[t.key] && svcFor(t, lang)], [t.ver, t.versions.includes(String(cfg[t.ver])) ? String(cfg[t.ver]) : t.def]])),
      envs: deploy !== 'none' && cfg.envs === 'staging' ? 'staging' : 'prod',
      ingress: (deploy === 'helm' || deploy === 'ssh') && !!cfg.ingress,
      hpa: deploy === 'helm' && !!cfg.hpa,
      host: String(cfg.host || '').toLowerCase().replace(/[^a-z0-9.-]/g, '').replace(/^[.-]+|[.-]+$/g, '') || (app + '.example.com')
    };
  }

  // Tests have four outcomes, and the pipeline keeps them apart: passed, failed, none found, and (with Require
  // tests) none found = failed. "None found" is a warning where the CI has one: a GitHub annotation, GitLab's
  // allowed-to-fail exit code (job shows a warning), Jenkins UNSTABLE. Bitbucket has no warning state, so it
  // prints the warning in the log. Never a plain green pass.
  const NO_TESTS = 'No tests found, so this run did not test your code. Add tests, or regenerate with Require tests on to fail instead.';
  const NO_TESTS_STRICT = 'No tests found, and this pipeline requires tests.';
  const NO_TESTS_EXIT = 77;  // the conventional "skipped" exit code; GitLab and Jenkins turn it into a warning
  function noTests(c) {
    if (c.strict) return c.ci === 'github' ? '{ echo "::error title=No tests found::' + NO_TESTS_STRICT + '"; exit 1; }' : '{ echo "' + NO_TESTS_STRICT + '"; exit 1; }';
    if (c.ci === 'github') return 'echo "::warning title=No tests found::' + NO_TESTS + '"';
    if (c.ci === 'bitbucket') return 'echo "WARNING - ' + NO_TESTS + '"';
    return '{ echo "WARNING - ' + NO_TESTS + '"; exit ' + NO_TESTS_EXIT + '; }';
  }
  function testCmds(c) {
    const L = LL(c);
    return [].concat(L.setup(c), testSvcs(c).map(s => svcWait(c, s)), c.cimysql ? [mysqlSetup()] : [], c.cimongo ? [mongoSetup(c)] : [], migrateCmd(c) || [], c.lint ? L.lint : [], L.test(noTests(c)));
  }

  // ---------------------------------------------------------------- Temporary services for CI tests
  // PostgreSQL, MySQL and Redis, each started next to the test job when switched on, and removed with it. The
  // credentials are fixed and test-only, and no service is published beyond the job's machine (see TEST_COMMENT:
  // on a self-hosted runner, other work on that machine can reach them while the job runs). Production databases are never
  // created or changed by the pipeline. Any combination can be on; when PostgreSQL and MySQL both are, the shared
  // names (DATABASE_URL, DB_*, Spring's datasource) point at PostgreSQL and MySQL keeps its own MYSQL_* names.
  const TEST_ROOT = 'test-only-root';
  const TEST_SVCS = {
    postgres: { key: 'cipg', ver: 'pgver', versions: ['14', '15', '16', '17', '18'], def: '16', label: 'PostgreSQL', alias: 'postgres', port: 5432, hostVar: 'PGHOST',
      image: v => 'postgres:' + v + '-alpine', svcEnv: [['POSTGRES_USER', 'app'], ['POSTGRES_PASSWORD', 'app'], ['POSTGRES_DB', 'app']], health: 'pg_isready -U app',
      own: h => [['PGHOST', h], ['PGPORT', '5432'], ['PGUSER', 'app'], ['PGPASSWORD', 'app'], ['PGDATABASE', 'app'],
        ['POSTGRES_HOST', h], ['POSTGRES_PORT', '5432'], ['POSTGRES_USER', 'app'], ['POSTGRES_PASSWORD', 'app'], ['POSTGRES_DB', 'app']],
      shared: h => [['DATABASE_URL', 'postgresql://app:app@' + h + ':5432/app'], ['DB_HOST', h], ['DB_PORT', '5432'], ['DB_USER', 'app'], ['DB_PASSWORD', 'app'], ['DB_NAME', 'app']],
      spring: h => [['SPRING_DATASOURCE_URL', 'jdbc:postgresql://' + h + ':5432/app'], ['SPRING_DATASOURCE_USERNAME', 'app'], ['SPRING_DATASOURCE_PASSWORD', 'app']] },
    // A dedicated account (app), with rights on the app database and on test_* databases (test runners such as
    // Django create their own) only. Root has a test-only password and is used once, by the setup step below.
    mysql: { key: 'cimysql', ver: 'mysqlver', versions: ['8.0', '8.4', '9'], def: '8.4', label: 'MySQL', alias: 'mysql', port: 3306, hostVar: 'MYSQL_HOST',
      image: v => 'mysql:' + v, svcEnv: [['MYSQL_ROOT_PASSWORD', TEST_ROOT], ['MYSQL_DATABASE', 'app'], ['MYSQL_USER', 'app'], ['MYSQL_PASSWORD', 'app']],
      health: 'mysqladmin ping -h 127.0.0.1 -uroot -p' + TEST_ROOT,
      own: h => [['MYSQL_HOST', h], ['MYSQL_PORT', '3306'], ['MYSQL_DATABASE', 'app'], ['MYSQL_USER', 'app'], ['MYSQL_PASSWORD', 'app']],
      shared: h => [['DATABASE_URL', 'mysql://app:app@' + h + ':3306/app'], ['DB_HOST', h], ['DB_PORT', '3306'], ['DB_USER', 'app'], ['DB_PASSWORD', 'app'], ['DB_NAME', 'app']],
      spring: h => [['SPRING_DATASOURCE_URL', 'jdbc:mysql://' + h + ':3306/app'], ['SPRING_DATASOURCE_USERNAME', 'app'], ['SPRING_DATASOURCE_PASSWORD', 'app']] },
    redis: { key: 'ciredis', ver: 'redisver', versions: ['6', '7', '8'], def: '7', label: 'Redis', alias: 'redis', port: 6379, hostVar: 'REDIS_HOST',
      image: v => 'redis:' + v + '-alpine', svcEnv: [], health: 'redis-cli ping',
      own: h => [['REDIS_URL', 'redis://' + h + ':6379'], ['REDIS_HOST', h], ['REDIS_PORT', '6379']], shared: () => [], spring: () => [] },
    // Root has a test-only password and is used once, by the setup step below, to create the app account: read and
    // write any database, and manage collections and indexes (test runners create and drop their own databases),
    // but not users, roles or the server. For Node.js and Python, whose own package managers fetch a client.
    mongo: { key: 'cimongo', ver: 'mongover', versions: ['7.0', '8.0'], def: '8.0', label: 'MongoDB', alias: 'mongo', port: 27017, hostVar: 'MONGO_HOST', langs: ['node', 'python'],
      image: v => 'mongo:' + v, svcEnv: [['MONGO_INITDB_ROOT_USERNAME', 'root'], ['MONGO_INITDB_ROOT_PASSWORD', TEST_ROOT]],
      health: 'mongosh --quiet --eval 1',
      own: h => { const u = 'mongodb://app:app@' + h + ':27017/app?authSource=admin'; return [['MONGODB_URI', u], ['MONGO_URI', u], ['MONGO_URL', u], ['MONGODB_URL', u], ['MONGO_HOST', h], ['MONGO_PORT', '27017']]; },
      shared: () => [], spring: () => [] }
  };
  for (const id in TEST_SVCS) TEST_SVCS[id].id = id;  // the page reads it (which names each one sets)
  // A test service this language can have (MongoDB: Node.js and Python)
  const svcFor = (t, lang) => !t.langs || t.langs.includes(lang);
  const testSvcs = c => Object.keys(TEST_SVCS).filter(id => c[TEST_SVCS[id].key]).map(id => Object.assign({ id, v: c[TEST_SVCS[id].ver] }, TEST_SVCS[id]));
  const svcImage = s => s.image(s.v);
  const andList = a => a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a.join('');
  const svcList = c => andList(testSvcs(c).map(s => s.label + ' ' + s.v));
  // The names apps commonly read each address from; host: how the tests reach the service (per service on GitLab)
  function testEnv(c, host) {
    const e = [], L = testSvcs(c), sql = L.find(s => s.shared(host).length);
    for (const s of L) {
      const h = typeof host === 'function' ? host(s) : host;
      e.push(...(s === sql ? s.shared(h).concat(c.lang === 'java' ? s.spring(h) : []) : []), ...s.own(h));
    }
    return e;
  }
  // What reaches the services, per CI, as the generated files set it up; hosted runners are one job per machine
  const TEST_COMMENT = (c, ci) => { const them = testSvcs(c).length > 1 ? 'them' : 'it';
    return ['Temporary ' + andList(testSvcs(c).map(s => s.label)) + ' for the tests, removed when the job ends. No production database is created or changed.',
      'Test-only credentials: don\'t reuse them anywhere. ' + {
        github: 'Ports are published on 127.0.0.1 only, not on the machine\'s network address.',
        gitlab: 'No ports are published: the job reaches ' + them + ' by ' + (testSvcs(c).length > 1 ? 'their aliases.' : 'its alias.'),
        bitbucket: 'No ports are published: ' + them + ' share' + (them === 'it' ? 's' : '') + ' the test step\'s own network (localhost).',
        jenkins: 'No ports are published, and ' + (them === 'it' ? 'it runs' : 'they run') + ' on a Docker network of ' + (them === 'it' ? 'its' : 'their') + ' own, shared only with the test container.' }[ci],
      'On a self-hosted runner, anything else running on that machine' + (ci === 'gitlab' ? ' or its Docker networks' : '') + ' may reach ' + them + ' while the job runs.']; };
  const shArg = v => /^[\w.:\/@%+=,-]*$/.test(v) ? v : '"' + v + '"';  // a value in a shell command: quoted when it has ? & and the like
  const yv = v => v === '' || /^[\d.]+$/.test(v) ? '"' + v + '"' : v;  // YAML: ports, versions and empty values as strings, as CI variables are
  // Waits until each service accepts connections (the PostgreSQL and MySQL images open their port only once
  // they're ready), with the job's own language, so the test image needs nothing extra
  function svcWait(c, s) {
    const probe = c.lang === 'node' ? 'node -e "require(\'net\').connect(' + s.port + ', process.env.' + s.hostVar + ').on(\'connect\', () => process.exit(0)).on(\'error\', () => process.exit(1))"'
      : c.lang === 'python' ? 'python -c "import os, socket; socket.create_connection((os.environ[\'' + s.hostVar + '\'], ' + s.port + '), 2)"'
      : 'bash -c \'exec 3<>/dev/tcp/$' + s.hostVar + '/' + s.port + '\'';
    const t = s.id === 'mysql' ? 120 : 60;  // MySQL takes longer to initialise
    return 'for i in $(seq ' + t + '); do ' + probe + ' 2>/dev/null && break; [ "$i" = ' + t + ' ] && { echo "The temporary ' + s.label + ' did not answer within ' + t + ' seconds" >&2; exit 1; }; sleep 1; done';
  }
  // MySQL 8 lets a password account log in over a plain connection only once it has logged in over an encrypted
  // one (it caches the check), and drivers rightly won't fall back to sending the password unprotected. So one
  // encrypted login, over TCP (localhost would mean the socket), with the mysql client (installed if the image has none, with MySQL 8's login plugin): as root, to let app create test_*
  // databases (Django's test runner does), then as app. After that, the app's own driver connects as usual.
  function mysqlSetup() {
    return 'command -v mysql >/dev/null 2>&1 || { apk add --no-cache mariadb-client mariadb-connector-c || if [ "$(id -u)" = 0 ]; then apt-get update && apt-get install -y default-mysql-client; else sudo apt-get update && sudo apt-get install -y default-mysql-client; fi; } >/dev/null 2>&1; '
      + 'case "$(mysql --version)" in *[Mm]aria[Dd][Bb]*) set -- --ssl --skip-ssl-verify-server-cert ;; *) set -- --ssl-mode=REQUIRED ;; esac; '
      + 'mysql --protocol=TCP -h "$MYSQL_HOST" -P 3306 -u root -p' + TEST_ROOT + ' "$@" -e "GRANT ALL PRIVILEGES ON \\`test_%\\`.* TO app" && mysql --protocol=TCP -h "$MYSQL_HOST" -P 3306 -u app -papp "$@" -e \'SELECT 1\' app >/dev/null';
  }
  // The app account, created as root with the official driver, fetched by the job's own package manager into a
  // temporary folder (the project's dependencies are untouched); then one login as app, as the tests will.
  // The image first runs a temporary server on 127.0.0.1 to create root, then restarts; where the job shares the
  // service's network (Bitbucket, Jenkins) that one answers too. So this waits, for up to a minute, until root logs
  // in to the real server, the one the image starts with --bind_ip_all. No ": " in either line: it goes into YAML as a plain value.
  const MONGO_DRIVER = { node: 'mongodb@7.10.1', python: 'pymongo==4.20.3' };
  function mongoSetup(c) {
    const ROLES = "['readWriteAnyDatabase', 'dbAdminAnyDatabase']", root = "'mongodb://root:" + TEST_ROOT + "@' + process.env.MONGO_HOST + ':27017/admin'";
    const [env, create, ping] = c.lang === 'node' ? ['NODE_PATH="$PP_MONGO/node_modules" node -e',
      "const { MongoClient } = require('mongodb'); const r = new MongoClient(" + root + ", {serverSelectionTimeoutMS:2000}); (async () => { "
        + "const o = await r.db('admin').command({getCmdLineOpts:1}); if (!o.argv.includes('--bind_ip_all')) throw new Error('MongoDB is still starting'); "
        + "await r.db('admin').command({createUser:'app',pwd:'app',roles:" + ROLES + "}); })().then(() => r.close(), e => { console.error(e.message); process.exit(1); })",
      "const { MongoClient } = require('mongodb'); const a = new MongoClient(process.env.MONGODB_URI); a.db().command({ping:1}).then(() => a.close(), e => { console.error(e.message); process.exit(1); })"]
      : ['PYTHONPATH="$PP_MONGO" python -c',
      "import os, sys, pymongo; r = pymongo.MongoClient(" + root.replace(/process\.env\.MONGO_HOST/, "os.environ['MONGO_HOST']") + ", serverSelectionTimeoutMS=2000); "
        + "sys.exit('MongoDB is still starting') if '--bind_ip_all' not in r.admin.command('getCmdLineOpts')['argv'] else None; "
        + "r.admin.command('createUser', 'app', pwd='app', roles=" + ROLES + ")",
      "import os, pymongo; pymongo.MongoClient(os.environ['MONGODB_URI']).get_database().command('ping')"];
    return 'PP_MONGO="$(mktemp -d)" && ' + (c.lang === 'node' ? 'npm install --prefix "$PP_MONGO" --no-save --no-audit --no-fund --silent ' + MONGO_DRIVER.node : 'pip install --quiet --disable-pip-version-check --target "$PP_MONGO" ' + MONGO_DRIVER.python)
      + ' && for i in $(seq 60); do ' + env + ' "' + create + '" 2>"$PP_MONGO/err" && break; [ "$i" = 60 ] && { cat "$PP_MONGO/err" >&2; echo "Could not create the MongoDB test account" >&2; exit 1; }; sleep 1; done && ' + env + ' "' + ping + '"';
  }
  // The project's own migration command, when it has one PipelinePass can recognise. Django's and Spring's test
  // runs set up their schema themselves (Django migrates its test database; Flyway and Liquibase run at startup).
  function migrateCmd(c) {
    if (!testSvcs(c).some(s => s.id !== 'redis')) return null;
    if (c.lang === 'node') return 'if [ "$(npm pkg get scripts.db:migrate)" != "{}" ]; then npm run db:migrate; elif [ "$(npm pkg get scripts.migrate)" != "{}" ]; then npm run migrate; elif [ -d prisma/migrations ]; then npx prisma migrate deploy; elif ls knexfile.* >/dev/null 2>&1; then npx knex migrate:latest; fi';
    if (c.lang === 'python') return 'if [ -f alembic.ini ]; then alembic upgrade head;' + (c.fw === 'flask' ? ' elif [ -f migrations/alembic.ini ]; then flask db upgrade;' : '') + ' fi';
    return null;
  }

  // One target, or staging (automatic) then production (manual approval).
  // name: the service / app / folder on the platform; v: prefix of this environment's CI variables.
  function targets(c) {
    const prod = { env: 'production', ns: c.ns, host: c.host, name: c.app, v: '', manual: c.envs === 'staging' };
    if (c.envs !== 'staging') return [prod];
    return [{ env: 'staging', ns: c.ns + '-staging', host: 'staging.' + c.host, name: c.app + '-staging', v: 'STAGING_', manual: false }, prod];
  }
  const deploys = c => c.deploy !== 'none';
  const helmOn = c => c.deploy === 'helm';

  function helmCmd(c, repo, tag, t) {
    t = t || targets(c)[targets(c).length - 1];
    return 'helm upgrade --install ' + c.app + ' ./chart --namespace ' + t.ns + ' --create-namespace' +
      ' --set image.repository=' + repo + ' --set image.tag=' + tag +
      (c.ingress ? ' --set ingress.host=' + t.host : '') + ' --atomic --wait --timeout 5m';
  }

  function header(c, comment) {
    comment = comment || '#';
    return [
      comment + ' Generated by PipelinePass — ' + CIS[c.ci].label + ' · ' + fwLabel(c) +
        ' · ' + DEPLOYS[c.deploy].head,
      comment + ' Read PREFLIGHT.md before your first push: it lists every variable/secret this file expects.'
    ];
  }

  // ---------------------------------------------------------------- GitLab
  function gitlab(c) {
    const L = LL(c);
    const b = c.registry === 'builtin';
    const user = b ? '$CI_REGISTRY_USER' : '$REGISTRY_USER';
    const pass = b ? '$CI_REGISTRY_PASSWORD' : '$REGISTRY_PASSWORD';
    const host = b ? '$CI_REGISTRY' : '$REGISTRY';
    const plat = REGS[c.registry];
    const T = deploys(c) ? targets(c) : [];
    const stages = ['test', 'build'].concat(c.scan ? ['scan'] : [], T.length === 1 ? ['deploy'] : T.map(t => t.env));
    const o = header(c);
    o.push('', 'stages:');
    stages.forEach(s => o.push('  - ' + s));
    o.push('', 'variables:');
    o.push(b ? '  IMAGE: $CI_REGISTRY_IMAGE' : plat ? '  IMAGE: ' + platformRepo(c) : '  IMAGE: $REGISTRY_IMAGE  # e.g. docker.io/your-org/' + c.app);
    o.push('  TAG: $CI_COMMIT_SHORT_SHA');
    o.push('', '# Build, scan and deploy only run on the default branch.');
    o.push('.on_default_branch:', '  rules:', '    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
    const gc = L.glCache;
    o.push('', 'test:', '  stage: test', '  image: ' + L.image);
    if (!c.strict) o.push('  allow_failure:  # exit ' + NO_TESTS_EXIT + ' = no tests found: the job shows a warning, the pipeline carries on', '    exit_codes: ' + NO_TESTS_EXIT);
    const TS = testSvcs(c);
    if (TS.length) {
      o.push(...TEST_COMMENT(c, 'gitlab').map(x => '  # ' + x), '  services:');
      TS.forEach(t => { o.push('    - name: ' + svcImage(t), '      alias: ' + t.alias); if (t.svcEnv.length) { o.push('      variables:'); t.svcEnv.forEach(([k, v]) => o.push('        ' + k + ': ' + yv(v))); } });
    }
    if (gc.vars.length || TS.length) { o.push('  variables:'); gc.vars.forEach(v => o.push('    ' + v)); }
    testEnv(c, t => t.alias).forEach(([k, v]) => o.push('    ' + k + ': ' + yv(v)));
    o.push('  cache:  # dependencies cached between pipelines, refreshed when ' + [].concat(gc.key).join(' or ') + ' changes',
      '    key:', '      files:');
    [].concat(gc.key).forEach(k => o.push('        - ' + k));
    o.push('    paths:');
    gc.paths.forEach(x => o.push('      - ' + x));
    o.push('  script:');
    testCmds(c).forEach(x => o.push('    - ' + (gc.swap && x === gc.swap[0] ? gc.swap[1] : x)));
    o.push('', 'build:', '  stage: build', '  extends: .on_default_branch',
      '  image: docker:' + V.docker, '  services:', '    - docker:' + V.docker + '-dind',
      '  variables:', '    DOCKER_TLS_CERTDIR: "/certs"', '  script:');
    if (c.registry === 'fly') o.push('    - apk add --no-cache curl >/dev/null');
    o.push(plat ? '    - ' + platformLogin(c) : '    - echo "' + pass + '" | docker login "' + host + '" -u "' + user + '" --password-stdin',
      '    - docker build --pull -t "$IMAGE:$TAG" .',
      '    - docker push "$IMAGE:$TAG"');
    if (c.scan) {
      o.push('', 'scan:', '  stage: scan', '  extends: .on_default_branch',
        '  image:', '    name: aquasec/trivy:' + V.trivy, '    entrypoint: [""]',
        '  variables:', '    GIT_STRATEGY: none');
      // ECR: Trivy signs in with the AWS_* variables itself.
      const tu = { ecr: null, gar: ['_json_key_base64', '$GCP_SA_KEY_B64'], fly: ['x', null] }[c.registry];
      if (tu !== null) o.push('    TRIVY_USERNAME: ' + (tu ? tu[0] : user));
      if (tu !== null && !(tu && tu[1] === null)) o.push('    TRIVY_PASSWORD: ' + (tu ? tu[1] : pass));
      o.push('  script:');
      if (c.registry === 'fly') o.push('    - TRIVY_PASSWORD="$(' + FLY_DECODE + ')"; export TRIVY_PASSWORD');
      o.push('    - trivy image ' + TRIVY_FLAGS + ' "$IMAGE:$TAG"');
    }
    T.forEach(t => {
      const one = T.length === 1;
      o.push('', (one ? 'deploy' : 'deploy_' + t.env) + ':', '  stage: ' + (one ? 'deploy' : t.env));
      if (t.manual) o.push('  rules:  # waits for someone to press Run on the pipeline', '    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH', '      when: manual');
      else o.push('  extends: .on_default_branch');
      const img = { helm: V.helmImage, ecs: V.awsCli, cloudrun: V.gcloud, fly: V.alpine, render: V.curl, ssh: V.alpine }[c.deploy];
      o.push('  image:', '    name: ' + img);
      if (img !== V.alpine) o.push('    entrypoint: [""]');
      o.push('  environment:', '    name: ' + t.env);
      if (c.ingress) o.push('    url: https://' + t.host);
      o.push('  resource_group: ' + t.env + '  # one deploy at a time');
      if (c.deploy === 'ssh') o.push('  variables:  # the VM pulls with these, only for the length of this job',
        '    PULL_REGISTRY: ' + host, '    PULL_USER: ' + user, '    PULL_PASSWORD: ' + pass);
      if (c.deploy === 'helm') o.push('  # KUBECONFIG must be a CI/CD variable of type "File".', '  script:', '    - ' + helmCmd(c, '"$IMAGE"', '"$TAG"', t));
      else {
        o.push('  script:');
        if (c.deploy === 'fly') o.push('    - apk add --no-cache curl >/dev/null');
        if (c.deploy === 'ssh') o.push('    - apk add --no-cache openssh-client >/dev/null');
        o.push('    - ' + deployCmd(c, t, '"$IMAGE:$TAG"'));
      }
    });
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- GitHub
  function github(c) {
    const L = LL(c);
    const b = c.registry === 'builtin';
    const o = header(c);
    o.push('name: ci', '', 'on:', '  push:', '    branches: [' + c.branch + ']', '  pull_request:', '',
      'permissions:', '  contents: read', '  packages: write', '',
      'concurrency:', '  group: ci-${{ github.ref }}', "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}  # never cancel a running deploy", '', 'jobs:');
    o.push('  test:', '    runs-on: ubuntu-latest');
    if (testSvcs(c).length) {
      o.push(...TEST_COMMENT(c, 'github').map(x => '    # ' + x), '    services:');
      testSvcs(c).forEach(t => {
        o.push('      ' + t.alias + ':', '        image: ' + svcImage(t));
        if (t.svcEnv.length) { o.push('        env:'); t.svcEnv.forEach(([k, v]) => o.push('          ' + k + ': ' + yv(v))); }
        o.push('        ports:', '          - 127.0.0.1:' + t.port + ':' + t.port,
          '        options: --health-cmd "' + t.health + '" --health-interval 2s --health-timeout 5s --health-retries ' + (t.id === 'mysql' ? 60 : 30));
      });
      o.push('    env:');
      testEnv(c, 'localhost').forEach(([k, v]) => o.push('      ' + k + ': ' + yv(v)));
    }
    o.push('    steps:', '      - uses: actions/checkout@v5');
    L.gh.forEach(x => o.push(x));
    testCmds(c).forEach(x => o.push('      - run: ' + x));
    o.push('', '  build:', '    needs: test',
      "    if: github.event_name == 'push' && github.ref == 'refs/heads/" + c.branch + "'",
      '    runs-on: ubuntu-latest');
    if (oidc(c)) ghOidcPerms().forEach(x => o.push(x));
    o.push('    outputs:',
      '      repo: ${{ steps.meta.outputs.repo }}', '      tag: ${{ steps.meta.outputs.tag }}',
      '    steps:', '      - uses: actions/checkout@v5',
      '      - name: Compute image name', '        id: meta', '        run: |');
    const plat = REGS[c.registry];
    if (b) o.push('          echo "repo=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_OUTPUT"');
    else if (plat) o.push('          echo "repo=' + platformRepo(c, true) + '" >> "$GITHUB_OUTPUT"');
    else o.push('          echo "repo=${{ vars.REGISTRY_IMAGE }}" >> "$GITHUB_OUTPUT"');
    o.push('          echo "tag=${GITHUB_SHA::7}" >> "$GITHUB_OUTPUT"');
    if (!oidc(c)) o.push('      - name: Log in to ' + (plat || 'registry'));
    if (b) o.push('        run: echo "${{ secrets.GITHUB_TOKEN }}" | docker login ghcr.io -u "${{ github.actor }}" --password-stdin');
    else if (oidc(c)) {
      ghOidcLogin(c, true).forEach(x => o.push(x));
    }
    else if (plat) {
      o.push('        env:');
      ghEnv(c.registry === 'ecr' ? ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] : [c.registry === 'gar' ? 'GCP_SA_KEY_B64' : 'FLY_API_TOKEN'], c.registry === 'ecr' ? ['AWS_REGION'] : []).forEach(x => o.push(x));
      o.push('        run: ' + platformLogin(c, true));
    }
    else o.push('        run: echo "${{ secrets.REGISTRY_PASSWORD }}" | docker login "${{ vars.REGISTRY }}" -u "${{ secrets.REGISTRY_USER }}" --password-stdin');
    const img = '"${{ steps.meta.outputs.repo }}:${{ steps.meta.outputs.tag }}"';
    o.push('      - name: Build', '        run: docker build --pull -t ' + img + ' .');
    if (c.scan) {
      o.push('      - name: Scan with Trivy (fails on fixable CRITICAL CVEs)',
        '        run: docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:' + V.trivy + ' image ' + TRIVY_FLAGS + ' ' + img);
    }
    o.push('      - name: Push', '        run: docker push ' + img);
    if (deploys(c)) {
      const T = targets(c);
      T.forEach((t, i) => {
        const job = T.length === 1 ? 'deploy' : 'deploy-' + t.env;
        o.push('', '  ' + job + ':', '    needs: ' + (i === 0 ? 'build' : '[build, deploy-' + T[i - 1].env + ']'), '    runs-on: ubuntu-latest');
        if (t.manual) o.push('    # Deploys only after a required reviewer of the "production" environment approves (see PREFLIGHT.md).');
        o.push('    environment:', '      name: ' + t.env);
        if (c.ingress) o.push('      url: https://' + t.host);
        // Production: its own permissions (adds actions: read for the approval check), then the check as the first step.
        if (t.manual) {
          o.push('    permissions:', '      contents: read', '      actions: read  # lets the first step read the production environment\'s approval rule');
          if (b && c.deploy === 'ssh') o.push('      packages: read  # the VM pulls the image from ghcr.io with this job\'s token');
          if (oidc(c)) o.push('      id-token: write  # GitHub\'s short-lived OIDC token, traded for cloud credentials that expire within the hour');
        } else if (!helmOn(c) && oidc(c)) ghOidcPerms().forEach(x => o.push(x));
        o.push('    steps:');
        if (t.manual) ghApprovalCheck().forEach(x => o.push(x));
        if (!helmOn(c)) {
          const n = needs(c, t);
          o.push('      - uses: actions/checkout@v5');
          if (oidc(c)) ghOidcLogin(c, false).forEach(x => o.push(x));
          o.push('      - name: Deploy to ' + t.env + ' on ' + DEPLOYS[c.deploy].head, '        env:');
          ghEnv(n.s, n.v.filter(x => !OIDC_ONLY.includes(x))).forEach(x => o.push(x));
          if (c.deploy === 'ssh') o.push(b ? '          PULL_REGISTRY: ghcr.io' : '          PULL_REGISTRY: ${{ vars.REGISTRY }}',
            b ? '          PULL_USER: ${{ github.actor }}' : '          PULL_USER: ${{ secrets.REGISTRY_USER }}',
            b ? '          PULL_PASSWORD: ${{ secrets.GITHUB_TOKEN }}' : '          PULL_PASSWORD: ${{ secrets.REGISTRY_PASSWORD }}');
          o.push('        run: ' + deployCmd(c, t, '"${{ needs.build.outputs.repo }}:${{ needs.build.outputs.tag }}"'));
          return;
        }
        o.push('      - uses: actions/checkout@v5',
          '      - uses: azure/setup-helm@v5', '        with:', '          version: ' + V.helm,
          '      - name: Write kubeconfig', '        run: |',
          '          mkdir -p ~/.kube',
          '          echo "${{ secrets.KUBECONFIG_B64 }}" | base64 -d > ~/.kube/config',
          '          chmod 600 ~/.kube/config',
          '      - name: Deploy to ' + t.env + ' with Helm',
          '        run: ' + helmCmd(c, '"${{ needs.build.outputs.repo }}"', '"${{ needs.build.outputs.tag }}"', t));
      });
    }
    return o.join('\n') + '\n';
  }

  // Production with staging: GitHub only pauses a job for approval if its environment has a required reviewer, and
  // that setting can be missing (GitHub Free, private repository) or removed later. So production checks for the
  // rule itself and stops unless it is there, or someone chose PRODUCTION_WITHOUT_APPROVAL=true on purpose.
  const ghApprovalCheck = () => [
    '      - name: Check that production requires approval',
    '        env:',
    '          GH_TOKEN: ${{ github.token }}',
    '          WITHOUT_APPROVAL: ${{ vars.PRODUCTION_WITHOUT_APPROVAL }}',
    '        run: |',
    '          if n="$(gh api "repos/$GITHUB_REPOSITORY/environments/production" --jq \'[.protection_rules[]? | select(.type == "required_reviewers")] | length\')"; then',
    '            if [ "$n" -gt 0 ]; then echo "Production requires approval, and this deploy was approved."; exit 0; fi',
    '            why="The production environment has no required reviewer, so nobody would be asked before this deploy."',
    '          else',
    '            why="Could not read the production environment\'s approval rule, so this deploy stops to be safe."',
    '          fi',
    '          if [ "$WITHOUT_APPROVAL" = true ]; then',
    '            echo "::warning title=Production deployed without approval::$why The repository variable PRODUCTION_WITHOUT_APPROVAL is true, so it deploys anyway."',
    '            exit 0',
    '          fi',
    '          echo "::error title=Production is waiting for an approval rule::$why Staging is unaffected. Add a required reviewer in Settings, Environments, production (GitHub offers this on public repositories and on GitHub Pro, Team and Enterprise), then re-run this job. To deploy production without approval instead, set the repository variable PRODUCTION_WITHOUT_APPROVAL to true."',
    '          exit 1'
  ];

  // OIDC: only the jobs that log in may ask GitHub for a token (id-token: write); everything else keeps the defaults.
  const OIDC_ONLY = ['AWS_ROLE_ARN', 'GCP_WIF_PROVIDER', 'GCP_SERVICE_ACCOUNT'];
  const ghOidcPerms = () => ['    permissions:', '      contents: read', '      id-token: write  # GitHub\'s short-lived OIDC token, traded for cloud credentials that expire within the hour'];
  function ghOidcLogin(c, build) {
    if (c.deploy === 'ecs') {
      const o = ['      - name: Log in to AWS with OIDC (no stored keys)', '        uses: ' + V.awsCreds, '        with:',
        '          role-to-assume: ${{ vars.AWS_ROLE_ARN }}', '          aws-region: ${{ vars.AWS_REGION }}'];
      if (build) o.push('      - name: Log in to Amazon ECR', '        run: aws ecr get-login-password | docker login "${{ vars.ECR_REGISTRY }}" -u AWS --password-stdin');
      return o;
    }
    const o = ['      - name: Log in to Google Cloud with OIDC (no stored keys)'];
    if (build) o.push('        id: gcp');
    o.push('        uses: ' + V.gcpAuth, '        with:',
      '          workload_identity_provider: ${{ vars.GCP_WIF_PROVIDER }}', '          service_account: ${{ vars.GCP_SERVICE_ACCOUNT }}');
    // The build only needs a registry token: no credentials file that `docker build .` could pick up.
    if (build) o.push('          token_format: access_token', '          create_credentials_file: false',
      '      - name: Log in to Artifact Registry', '        env:', '          TOKEN: ${{ steps.gcp.outputs.access_token }}',
      '        run: printf \'%s\' "$TOKEN" | docker login "https://${{ vars.GCP_REGION }}-docker.pkg.dev" -u oauth2accesstoken --password-stdin');
    return o;
  }

  const ghEnv = (sec, vars) => sec.map(x => '          ' + x + ': ${{ secrets.' + x + ' }}').concat(vars.map(x => '          ' + x + ': ${{ vars.' + x + ' }}'));

  // ---------------------------------------------------------------- Jenkins
  function jenkins(c) {
    const L = LL(c);
    const br = "      when { branch '" + c.branch + "' }";
    const o = header(c, '//');
    o.push('// Use a *Multibranch Pipeline* job: `when { branch }` is always false in a plain Pipeline job.',
      'pipeline {', '  agent any', '',
      '  options {', '    disableConcurrentBuilds()',
      c.envs === 'staging' ? "    timeout(time: 5, unit: 'HOURS')  // leaves room for the production approval" : "    timeout(time: 30, unit: 'MINUTES')",
      '  }', '',
      '  environment {');
    // pipelinepass-up.sh fills in the "change me" values.
    const reg = { ecr: ['123456789012.dkr.ecr.us-east-1.amazonaws.com', '123456789012.dkr.ecr.us-east-1.amazonaws.com/' + c.app],
      gar: ['us-central1-docker.pkg.dev', 'us-central1-docker.pkg.dev/your-project/' + c.app + '/' + c.app],
      fly: ['registry.fly.io', 'registry.fly.io/' + c.app] }[c.registry] || ['docker.io', 'docker.io/your-org/' + c.app];
    const env = [['REGISTRY', reg[0]], ['IMAGE', reg[1]]];
    if (c.registry === 'ecr') env.push(['AWS_REGION', 'us-east-1']);
    if (c.registry === 'gar') env.push(['GCP_PROJECT', 'your-project'], ['GCP_REGION', 'us-central1']);
    if (c.deploy === 'render') targets(c).forEach(t => env.push([t.v + 'RENDER_SERVICE_ID', 'srv-...']));
    if (c.deploy === 'ssh') { targets(c).forEach(t => env.push([t.v + 'SSH_TARGET', 'deploy@' + (t.v ? 'staging-' : '') + 'vm.example.com'])); env.push(['SSH_KNOWN_HOSTS_B64', '']); }
    const w = Math.max(...env.map(e => e[0].length));
    env.forEach(([k, v]) => o.push('    ' + k.padEnd(w) + " = '" + v + "'" + (c.registry !== 'fly' || k !== 'REGISTRY' && k !== 'IMAGE' ? '  // change me' : '')));
    o.push('    ' + 'TAG'.padEnd(w) + ' = "build-${env.BUILD_NUMBER}"', '  }', '', '  stages {');
    // Without Require tests, exit 77 (no tests found) marks the build UNSTABLE instead of passing or failing it.
    const ind = c.strict ? '' : '    ';
    o.push("    stage('Test') {", '      steps {',
      '        // Runs in a throwaway ' + L.image + ' container. Named volumes cache dependencies between builds;',
      '        // files are chowned back so the workspace stays cleanable.');
    if (!c.strict) o.push('        script {', "          def status = sh(returnStatus: true, script: '''");
    else o.push("        sh '''");
    const JS = testSvcs(c);
    if (JS.length) {
      o.push(...TEST_COMMENT(c, 'jenkins').map(x => ind + '          # ' + x),
        ind + '          trap \'docker rm -f $(docker ps -aq --filter label=pipelinepass-build="$BUILD_TAG") >/dev/null 2>&1; docker network rm $(docker network ls -q --filter label=pipelinepass-build="$BUILD_TAG") >/dev/null 2>&1 || true\' EXIT',
        ind + '          PP_NETNAME="pipelinepass-$(date +%s)-$$"',
        ind + '          docker network create --label pipelinepass-build="$BUILD_TAG" "$PP_NETNAME" >/dev/null');
      JS.forEach((t, i) => o.push(ind + '          ' + (i ? '' : 'PP_NET="$(') + 'docker run -d --rm --label pipelinepass-build="$BUILD_TAG" ' + (i ? '--network container:"$PP_NET" ' : '--network "$PP_NETNAME" ') + t.svcEnv.map(([k, v]) => '-e ' + k + '=' + shArg(v) + ' ').join('') + svcImage(t) + (i ? ' >/dev/null' : ')"')));
    }
    o.push(ind + '          docker run --rm ' + (JS.length ? '--network container:"$PP_NET" ' + testEnv(c, 'localhost').map(([k, v]) => '-e ' + k + '=' + shArg(v) + ' ').join('') : '') + '-v "$WORKSPACE":/src -w /src ' + L.jenkinsVols.map(v => '-v ' + v + ' ').join('') + '-e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" ' + L.image + " sh -ec '",
      ind + '            trap "chown -R $HOST_UID:$HOST_GID /src" EXIT');
    testCmds(c).forEach(x => o.push(ind + '            ' + x.replace(/\\/g, '\\\\').replace(/'/g, `'"'"'`)));  // inside sh -ec '...', in a Groovy ''' string (\\ is one \)
    if (!c.strict) o.push("              '", "          ''')",
      '          if (status == ' + NO_TESTS_EXIT + ") { unstable('No tests found, so this build did not test your code.') }",
      '          else if (status != 0) { error("Tests failed (exit code ${status})") }', '        }', '      }');
    else o.push("          '", "        '''", '      }');
    // Also removed when the build is aborted, which can stop the script before its own cleanup
    if (JS.length) o.push('      post {', '        always {', "          sh 'docker rm -f $(docker ps -aq --filter label=pipelinepass-build=\"$BUILD_TAG\") >/dev/null 2>&1; docker network rm $(docker network ls -q --filter label=pipelinepass-build=\"$BUILD_TAG\") >/dev/null 2>&1 || true'", '        }', '      }');
    o.push('    }', '');
    o.push("    stage('Build') {", br, '      steps {', '        sh \'docker build --pull -t "$IMAGE:$TAG" .\'', '      }', '    }', '');
    if (c.scan) {
      o.push("    stage('Scan') {", br, '      steps {',
        "        sh 'docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:" + V.trivy + ' image ' + TRIVY_FLAGS + ' "$IMAGE:$TAG"\'',
        '      }', '    }', '');
    }
    const JC = {  // Jenkins credentials per registry / target
      ecr: "usernamePassword(credentialsId: 'aws-deploy', usernameVariable: 'AWS_ACCESS_KEY_ID', passwordVariable: 'AWS_SECRET_ACCESS_KEY')",
      gar: "string(credentialsId: 'gcp-deploy-key', variable: 'GCP_SA_KEY_B64')",
      fly: "string(credentialsId: 'fly-api-token', variable: 'FLY_API_TOKEN')",
      reg: "usernamePassword(credentialsId: 'registry-creds', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')",
      render: "string(credentialsId: 'render-api-key', variable: 'RENDER_API_KEY')",
      ssh: "string(credentialsId: 'ssh-deploy-key', variable: 'SSH_KEY_B64'), usernamePassword(credentialsId: 'registry-creds', usernameVariable: 'PULL_USER', passwordVariable: 'PULL_PASSWORD')"
    };
    o.push("    stage('Push') {", br, '      steps {',
      '        withCredentials([' + (JC[c.registry] || JC.reg) + ']) {',
      "          sh '''",
      '            ' + (REGS[c.registry] ? platformLogin(c) : 'echo "$REG_PASS" | docker login "$REGISTRY" -u "$REG_USER" --password-stdin'),
      '            docker push "$IMAGE:$TAG"',
      "          '''", '        }', '      }', '    }');
    if (deploys(c)) {
      const T = targets(c);
      T.forEach(t => {
        o.push('', "    stage('" + (T.length === 1 ? 'Deploy' : 'Deploy ' + t.env) + "') {");
        if (t.manual) {
          o.push('      when {', '        beforeInput true  // ask for approval only on ' + c.branch, "        branch '" + c.branch + "'", '      }',
            '      options {', "        timeout(time: 4, unit: 'HOURS')", '      }',
            '      input {', "        message 'Deploy this build to production?'", "        ok 'Deploy'", '      }');
        } else o.push(br);
        const tool = { ecs: '-e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_REGION -e ECR_REGISTRY="$REGISTRY" --entrypoint sh ' + V.awsCli,
          cloudrun: '-e GCP_SA_KEY_B64 -e GCP_PROJECT -e GCP_REGION --entrypoint sh ' + V.gcloud }[c.deploy];
        const cmd = helmOn(c) ? helmCmd(c, '"$IMAGE"', '"$TAG"', t)
          : tool ? 'docker run --rm -v "$WORKSPACE":/src -w /src ' + tool + ' ' + deployCmd(c, t, '"$IMAGE:$TAG"').slice(3)
          : (c.deploy === 'ssh' ? 'PULL_REGISTRY="$REGISTRY" ' : '') + deployCmd(c, t, '"$IMAGE:$TAG"');
        o.push('      steps {',
          '        withCredentials([' + (helmOn(c) ? "file(credentialsId: 'kubeconfig', variable: 'KUBECONFIG')" : JC[c.deploy] || JC[c.registry]) + ']) {',
          "          sh '" + cmd + "'",
          '        }', '      }', '    }');
      });
    }
    o.push('  }', '', '  post {', '    always {', '      sh \'docker logout "$REGISTRY" || true\'', '    }', '  }', '}');
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Bitbucket
  function bitbucket(c) {
    const L = LL(c);
    const big = c.lang === 'java';
    const o = header(c);
    o.push('image: atlassian/default-image:4', '', 'definitions:');
    if (c.lang === 'go') o.push('  caches:', '    gomod: /go/pkg/mod');
    const BS = testSvcs(c);
    if (big || BS.length) o.push('  services:');
    if (big) o.push('    docker:', '      memory: 3072  # Maven inside docker build needs more than the 1 GB default');
    if (BS.length) o.push(...TEST_COMMENT(c, 'bitbucket').map(x => '    # ' + x));
    BS.forEach(t => { o.push('    ' + t.alias + ':', '      image: ' + svcImage(t)); if (t.svcEnv.length) { o.push('      variables:'); t.svcEnv.forEach(([k, v]) => o.push('        ' + k + ': ' + yv(v))); } });
    o.push('  steps:', '    - step: &test', '        name: Test', '        image: ' + L.image);
    if (L.bbCache) o.push('        caches:', '          - ' + L.bbCache);
    if (BS.length) o.push('        services:', ...BS.map(t => '          - ' + t.alias));
    o.push('        script:');
    // Bitbucket steps have no environment block: the settings are exported for the rest of the script
    if (BS.length) o.push('          - export ' + testEnv(c, 'localhost').map(([k, v]) => k + '=' + v).join(' '));
    testCmds(c).forEach(x => o.push('          - ' + x));
    o.push('', 'pipelines:', '  pull-requests:', "    '**':", '      - step: *test',
      '  branches:', '    ' + c.branch + ':', '      - step: *test', '      - step:',
      '          name: Build' + (c.scan ? ', scan' : '') + ' & push');
    if (big) o.push('          size: 2x');
    const repo = REGS[c.registry] ? platformRepo(c) : '$REGISTRY_IMAGE';
    o.push('          services:', '            - docker', '          script:',
      '            - export IMAGE="' + repo + ':${BITBUCKET_COMMIT:0:7}"',
      '            - docker build -t "$IMAGE" .');
    if (c.scan) {
      o.push('            - docker save -o image.tar "$IMAGE"',
        '            - curl -sfL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh | sh -s -- -b /usr/local/bin v' + V.trivy,
        '            - trivy image ' + TRIVY_FLAGS + ' --input image.tar');
    }
    o.push('            - ' + (REGS[c.registry] ? platformLogin(c) : 'echo "$REGISTRY_PASSWORD" | docker login "$REGISTRY" -u "$REGISTRY_USER" --password-stdin'),
      '            - docker push "$IMAGE"');
    if (deploys(c) && !helmOn(c)) {
      targets(c).forEach(t => {
        o.push('      - step:', '          name: Deploy to ' + t.env, '          deployment: ' + t.env);
        if (t.manual) o.push('          trigger: manual  # press Deploy in the pipeline view');
        // Bitbucket only lets docker mount the clone folder.
        const tool = { ecs: '-e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_REGION -e ECR_REGISTRY --entrypoint sh ' + V.awsCli,
          cloudrun: '-e GCP_SA_KEY_B64 -e GCP_PROJECT -e GCP_REGION --entrypoint sh ' + V.gcloud }[c.deploy];
        if (tool) o.push('          services:', '            - docker');
        o.push('          script:');
        if (c.deploy === 'ssh') o.push('            - export PULL_REGISTRY="$REGISTRY" PULL_USER="$REGISTRY_USER" PULL_PASSWORD="$REGISTRY_PASSWORD"');
        const cmd = deployCmd(c, t, '"' + repo + ':${BITBUCKET_COMMIT:0:7}"');
        o.push('            - ' + (tool ? 'docker run --rm -v "$BITBUCKET_CLONE_DIR":/src -w /src ' + tool + ' ' + cmd.slice(3) : cmd));
      });
    }
    if (helmOn(c)) {
      targets(c).forEach(t => {
        o.push('      - step:', '          name: Deploy to ' + t.env, '          deployment: ' + t.env);
        if (t.manual) o.push('          trigger: manual  # press Deploy in the pipeline view');
        o.push('          script:',
          '            - curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | DESIRED_VERSION=' + V.helm + ' bash',
          '            - echo "$KUBECONFIG_B64" | base64 -d > kubeconfig && chmod 600 kubeconfig',
          '            - export KUBECONFIG="$PWD/kubeconfig"',
          '            - ' + helmCmd(c, '"$REGISTRY_IMAGE"', '"${BITBUCKET_COMMIT:0:7}"', t));
      });
    }
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Docker
  // next start reads next.config.ts again and needs TypeScript for it, which is usually a development package
  const TS_KEEP = ['# next start reads next.config.ts again, and needs your TypeScript for it: kept when development packages go', 'RUN if [ -f next.config.ts ] && [ -d node_modules/typescript ]; then cp -rL node_modules/typescript /tmp/typescript; fi'];
  const TS_BACK = ['RUN if [ -d /tmp/typescript ] && [ ! -e node_modules/typescript ]; then cp -r /tmp/typescript node_modules/typescript; fi'];
  function dockerfile(c) {
    const p = c.port;
    const cmd = c.start ? JSON.stringify(c.start.split(/\s+/)).replace(/","/g, '", "') : '';
    const F = FWS[c.lang][c.fw];
    // pnpm and Yarn, or an install that needs the source: everything is copied, installed, built, and the
    // development packages are dropped
    if (c.lang === 'node' && (pmName(c) !== 'npm' || c.srcfirst)) {
      const pm = pmName(c), ts = c.fw === 'express';
      const bld = F.build ? pm + ' run build' : pm === 'yarn' ? 'if [ -n "$(node -p "(require(\'./package.json\').scripts || {}).build || \'\'")" ]; then yarn run build; fi' : pm + ' run --if-present build';
      return ['# syntax=docker/dockerfile:1', 'FROM node:24-alpine AS build', 'WORKDIR /app'].concat(c.fw === 'next' ? ['ENV NEXT_TELEMETRY_DISABLED=1'] : [],
        c.buildtools ? ['# Git and a compiler, for the packages and install scripts that need them. Not in the final image.', 'RUN ' + NODE_TOOLS] : [],
        pm === 'pnpm' ? ['RUN npm install -g ' + c.pm] : [], [
        '# The source comes first: the install reads its settings, patches and scripts (prisma generate, say)', 'COPY . .',
        'RUN ' + ({ npm: 'npm ci', pnpm: 'CI=true pnpm install --frozen-lockfile', yarn: 'yarn install --frozen-lockfile' })[pm],
        ts ? '# TypeScript (a tsconfig.json and a build script) is compiled; plain JavaScript skips this' : '',
        'RUN ' + (ts ? 'if [ -f tsconfig.json ]; then ' + bld + '; fi' : bld),
        ].concat(c.fw === 'next' ? TS_KEEP : [], [
        '# Only what the app needs to run is kept',
        'RUN ' + ({ npm: 'npm prune --omit=dev --ignore-scripts', pnpm: 'CI=true pnpm prune --prod --ignore-scripts', yarn: 'yarn install --frozen-lockfile --production --ignore-scripts --prefer-offline' })[pm] + ' && mkdir -p node_modules'], c.fw === 'next' ? TS_BACK : [], ['',
        'FROM node:24-alpine', 'ENV NODE_ENV=production PORT=' + p + (c.fw === 'next' ? ' NEXT_TELEMETRY_DISABLED=1' : ''), 'WORKDIR /app',
        'COPY --from=build /app ./'], c.fw === 'next' ? ['# Next.js writes its cache under .next at run time', 'COPY --from=build --chown=1000:1000 /app/.next ./.next'] : [], [
        '# Numeric UID so Kubernetes runAsNonRoot can verify it (uid 1000 = "node")', 'USER 1000',
        'EXPOSE ' + p, 'CMD ' + cmd, ''])).filter((x, i, a) => x !== '' || a[i + 1] === undefined || /^FROM/.test(a[i + 1])).join('\n');
    }
    if (c.lang === 'node' && (F.build || c.fw === 'generic')) return [
      // Next.js and NestJS compile at build time: install everything, build, then drop the dev dependencies.
      // "Other" does the same when package.json has a build script (TypeScript apps), and skips it otherwise.
      '# syntax=docker/dockerfile:1',
      'FROM node:24-alpine AS build', 'WORKDIR /app'].concat(c.fw === 'next' ? ['ENV NEXT_TELEMETRY_DISABLED=1'] : [], c.buildtools ? ['# Git and a compiler, for the packages that need them. Not in the final image.', 'RUN ' + NODE_TOOLS] : [], [
      'COPY package.json package-lock.json ./', 'RUN npm ci', 'COPY . .'], c.fw === 'next' ? TS_KEEP : [], [
      'RUN npm run build' + (F.build ? '' : ' --if-present') + ' && npm prune --omit=dev'], c.fw === 'next' ? TS_BACK : [], ['',
      'FROM node:24-alpine', 'ENV NODE_ENV=production PORT=' + p + (c.fw === 'next' ? ' NEXT_TELEMETRY_DISABLED=1' : ''), 'WORKDIR /app',
      'COPY --from=build /app ./'], c.fw === 'next' ? ['# Next.js writes its cache under .next at run time', 'COPY --from=build --chown=1000:1000 /app/.next ./.next'] : [], [
      '# Numeric UID so Kubernetes runAsNonRoot can verify it (uid 1000 = "node")', 'USER 1000',
      'EXPOSE ' + p, 'CMD ' + cmd, '']).join('\n');
    if (c.fw === 'gradle') return [
      '# syntax=docker/dockerfile:1',
      'FROM gradle:8.14-jdk21 AS build', 'SHELL ["/bin/bash", "-o", "pipefail", "-c"]', 'WORKDIR /src', 'COPY . .',
      '# The project\'s Gradle wrapper if it has one, else this image\'s Gradle. Spring Boot also writes a -plain jar',
      '# without dependencies: copy the other one.',
      'RUN G=gradle; if [ -x ./gradlew ]; then G=./gradlew; fi; "$G" --no-daemon -q assemble -x test \\',
      ' && jar="$(find build/libs -name \'*.jar\' ! -name \'*-plain.jar\' | head -n 1)" && [ -n "$jar" ] && cp "$jar" /app.jar', '',
      'FROM eclipse-temurin:21-jre', 'WORKDIR /app', 'RUN useradd --system --uid 10001 app',
      'ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75" PORT=' + p + ' SERVER_PORT=' + p,
      'COPY --from=build /app.jar app.jar', 'USER 10001', 'EXPOSE ' + p,
      'ENTRYPOINT ["java", "-jar", "/app/app.jar"]', ''].join('\n');
    switch (c.lang) {
      case 'node': return [
        '# syntax=docker/dockerfile:1',
        'FROM node:24-alpine AS deps', 'WORKDIR /app'].concat(c.buildtools ? ['# Git and a compiler, for the packages that need them. Not in the final image.', 'RUN ' + NODE_TOOLS] : [], ['COPY package.json package-lock.json ./',
        '# mkdir: an app with no runtime dependencies gets no node_modules, which breaks the COPY below',
        '# --ignore-scripts, then rebuild: dependencies\' install steps run, the project\'s own "prepare" (often husky,',
        '# a dev tool that isn\'t installed here) does not',
        'RUN npm ci --omit=dev --ignore-scripts && npm rebuild && mkdir -p node_modules', ''], c.fw === 'express' ? [
        'FROM node:24-alpine AS build', 'WORKDIR /app'].concat(c.buildtools ? ['RUN ' + NODE_TOOLS] : [], ['COPY . .',
        '# TypeScript (a tsconfig.json and a build script) compiles here with every dependency, which are then',
        '# dropped. Plain JavaScript skips this step and the image holds the same files as without it.',
        'RUN if [ -f tsconfig.json ] && [ "$(npm pkg get scripts.build)" != "{}" ]; then \\',
        '      npm ci --ignore-scripts && npm rebuild && npm run build && rm -rf node_modules; fi', '']) : [], [
        'FROM node:24-alpine', 'ENV NODE_ENV=production PORT=' + p, 'WORKDIR /app',
        'COPY --from=deps /app/node_modules ./node_modules', c.fw === 'express' ? 'COPY --from=build /app ./' : 'COPY . .',
        '# Numeric UID so Kubernetes runAsNonRoot can verify it (uid 1000 = "node")', 'USER 1000',
        'EXPOSE ' + p, 'CMD ' + cmd, '']).join('\n');
      case 'python': return [
        '# syntax=docker/dockerfile:1',
        '# Wheels are built here, where a compiler and the PostgreSQL headers are at hand (psycopg2, or a package',
        '# with no ready-made wheel for this Python), so the final image needs neither.',
        'FROM python:' + c.pyver + '-slim AS wheels', 'WORKDIR /src',
        'RUN apt-get update && apt-get install -y --no-install-recommends build-essential libpq-dev && rm -rf /var/lib/apt/lists/*',
        '# The whole folder is mounted, not just requirements.txt: it may include others (-r requirements/base.txt).',
        '# With no requirements.txt, the dependencies pyproject.toml lists under [project]. The pip cache keeps',
        '# rebuilds quick when only code changed.',
        'RUN --mount=type=bind,target=/src --mount=type=cache,target=/root/.cache/pip \\',
        '    if [ -f requirements.txt ]; then pip wheel --wheel-dir /wheels -r requirements.txt && cp -r requirements* /wheels/; \\',
        '    else mkdir -p /wheels && ' + pyprojectDeps(false, (/^(gunicorn|uvicorn)\b/.exec(c.start) || [])[1]) + ' > /wheels/requirements.txt \\',
        '      && pip wheel --wheel-dir /wheels -r /wheels/requirements.txt; fi \\',
        '    && pip wheel --no-deps --wheel-dir /wheels/extra "setuptools<81"', '',
        'FROM python:' + c.pyver + '-slim', 'ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=' + p, 'WORKDIR /app',
        '# libpq5 only when psycopg2 was built from source (psycopg2-binary brings its own)',
        'RUN --mount=type=bind,from=wheels,source=/wheels,target=/wheels \\',
        '    if ls /wheels/psycopg2-[0-9]* >/dev/null 2>&1; then apt-get update && apt-get install -y --no-install-recommends libpq5 && rm -rf /var/lib/apt/lists/*; fi \\',
        '    && pip install --no-cache-dir --no-index --find-links=/wheels -r /wheels/requirements.txt \\',
        '    && if python -c "import gunicorn" 2>/dev/null && ! python -c "import gunicorn.util" 2>/dev/null; then \\',
        '      echo "gunicorn needs setuptools (pkg_resources), which Python 3.12 and newer no longer include: adding it"; \\',
        '      pip install --no-cache-dir --no-index --find-links=/wheels/extra "setuptools<81"; fi',
        'RUN useradd --create-home --uid 10001 app',
        'COPY . .'].concat(c.fw === 'flask' ? [
        '# Flask\'s instance folder (app.instance_path), writable by the app: what it keeps there, such as a SQLite',
        '# file, is lost on every deploy unless that folder is on a volume',
        'RUN mkdir -p instance && chown app:app instance'] : [], c.fw === 'django' ? [
        '# Static files (CSS, images) are served from STATIC_ROOT in production; settings that need secrets at',
        '# build time can\'t collect them here, so that is reported, not fatal',
        'RUN python manage.py collectstatic --noinput >/dev/null || echo "collectstatic did not run: set STATIC_ROOT, or collect static files at start-up"'] : [], [
        '# Numeric UID so Kubernetes runAsNonRoot can verify it', 'USER 10001',
        'EXPOSE ' + p, '# Must bind 0.0.0.0 — binding 127.0.0.1 makes the container unreachable', 'CMD ' + cmd, '']).join('\n');
      case 'go': return [
        '# syntax=docker/dockerfile:1',
        'FROM golang:1.26 AS build', '# auto: a go.mod that asks for a newer Go gets it (this image pins "local")',
        'ENV GOTOOLCHAIN=auto', 'WORKDIR /src', 'COPY go.mod go.sum* ./', 'RUN go mod download', 'COPY . .',
        '# A static binary either way. SQLite through mattn/go-sqlite3 needs cgo, so it is linked statically instead.',
        'RUN if grep -q "github.com/mattn/go-sqlite3" go.mod; then \\',
        '      CGO_ENABLED=1 go build -trimpath -tags netgo,osusergo -ldflags="-s -w -extldflags=-static" -o /out/app ' + c.gomain + '; \\',
        '    else CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app ' + c.gomain + '; fi',
        '# Files the app reads at run time (templates, static files, config) go along, without the Go source',
        'RUN mkdir -p /out/files && tar -c --exclude="*.go" --exclude=./go.mod --exclude=./go.sum --exclude=./vendor . | tar -x -C /out/files', '',
        'FROM gcr.io/distroless/static-debian12:nonroot', 'ENV PORT=' + p, 'WORKDIR /app',
        'COPY --from=build /out/files ./', 'COPY --from=build /out/app /usr/local/bin/app',
        'USER 65532:65532', 'EXPOSE ' + p, 'ENTRYPOINT ["/usr/local/bin/app"]', ''].join('\n');
      case 'java': return [
        '# syntax=docker/dockerfile:1',
        'FROM maven:3.9-eclipse-temurin-21 AS build', 'WORKDIR /src', 'COPY pom.xml .',
        'RUN mvn -B -q dependency:go-offline', 'COPY src ./src', 'RUN mvn -B -q package -DskipTests',
        '# The runnable app in /out as app.jar: the one jar the build made, or a Quarkus app (target/quarkus-app: its',
        '# runner jar starts what is in lib/ next to it, so the folder goes along)',
        'RUN mkdir -p /out && if [ -f target/quarkus-app/quarkus-run.jar ]; then cp -r target/quarkus-app/. /out/ && mv /out/quarkus-run.jar /out/app.jar; \\',
        '    else cp target/*.jar /out/app.jar; fi', '',
        'FROM eclipse-temurin:21-jre', 'WORKDIR /app', 'RUN useradd --system --uid 10001 app',
        'ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75" PORT=' + p + (c.fw === 'spring' ? ' SERVER_PORT=' + p : ' QUARKUS_HTTP_PORT=' + p),
        'COPY --from=build /out/ ./', 'USER 10001', 'EXPOSE ' + p,
        'ENTRYPOINT ["java", "-jar", "/app/app.jar"]', ''].join('\n');
    }
  }

  // Environment files hold secrets: none of them may reach the image, wherever they are in the project. Docker
  // applies .dockerignore before files enter the build context, so excluded files are never sent to the build.
  // The template .env.example holds no values and stays in. Kept last: the ! lines must come after the excludes.
  const ENV_IGNORE = ['.env', '.env.*', '**/.env', '**/.env.*', '!.env.example', '!**/.env.example'];

  function dockerignore(c) {
    const common = ['.git', '*.log', 'chart/', 'docker-compose.yml', 'PREFLIGHT.md', '.cache', '.go', '.m2'];
    if (c.deploy !== 'helm' && c.deploy !== 'none') common.push('deploy/', '.flyctl/', 'ecs/', 'fly.toml');
    if (oidc(c) && c.deploy === 'cloudrun') common.push('gha-creds-*.json');
    const extra = {
      node: ['node_modules', 'coverage', '.npm'].concat(pmName(c) === 'yarn' ? ['.yarn-cache'] : []),
      python: ['__pycache__', '*.pyc', '.venv', 'venv', '.pytest_cache', '.ruff_cache'],
      go: ['bin/', 'vendor/'],
      java: c.fw === 'gradle' ? ['build/', '.gradle'] : ['target/', '.mvn/wrapper/maven-wrapper.jar']
    }[c.lang];
    if (c.fw === 'next') extra.push('.next');
    if (c.fw === 'nest') extra.push('dist');
    return common.concat(extra, ENV_IGNORE).join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Helm
  function chart(c) {
    const java = c.lang === 'java';
    const files = {};
    files['chart/Chart.yaml'] = ['apiVersion: v2', 'name: ' + c.app, 'description: Helm chart for ' + c.app + ' (generated by PipelinePass)',
      'type: application', 'version: 0.1.0', 'appVersion: "0.1.0"', ''].join('\n');
    files['chart/values.yaml'] = [
      'replicaCount: 2', '',
      'image:', '  repository: set-by-ci  # overridden with --set image.repository', '  tag: set-by-ci         # overridden with --set image.tag (commit SHA, never "latest")', '',
      'containerPort: ' + c.port, '',
      'service:', '  type: ClusterIP', '  port: 80', '',
      '# Needed when the registry is private. A missing secret is harmless for public images.',
      'imagePullSecrets:', '  - name: regcred', '',
      '# Autoscaling needs metrics-server. When enabled, the Deployment leaves replicas to the autoscaler.',
      'autoscaling:', '  enabled: ' + c.hpa, '  minReplicas: 2', '  maxReplicas: 6', '  targetCPUUtilizationPercentage: 70', '',
      '# Needs an ingress controller (Traefik: Ingress NGINX was retired in March 2026); cert-manager issues the TLS certificate.',
      'ingress:', '  enabled: ' + c.ingress, '  className: traefik', '  host: ' + c.host + '  # overridden per environment with --set ingress.host',
      '  tls: true', '  annotations:', '    cert-manager.io/cluster-issuer: letsencrypt-prod', '',
      'env: []', '#  - name: LOG_LEVEL', '#    value: info', '',
      'resources:', '  requests:', '    cpu: 100m', '    memory: ' + (java ? '384Mi' : '128Mi'),
      '  limits:', '    memory: ' + (java ? '768Mi' : '256Mi'), ''].join('\n');
    files['chart/templates/deployment.yaml'] = [
      'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: {{ .Release.Name }}', '  labels:',
      '    app.kubernetes.io/name: {{ .Release.Name }}', '    app.kubernetes.io/managed-by: {{ .Release.Service }}',
      'spec:', '  {{- if not .Values.autoscaling.enabled }}', '  replicas: {{ .Values.replicaCount }}', '  {{- end }}', '  selector:', '    matchLabels:', '      app.kubernetes.io/name: {{ .Release.Name }}',
      '  template:', '    metadata:', '      labels:', '        app.kubernetes.io/name: {{ .Release.Name }}',
      '    spec:', '      {{- with .Values.imagePullSecrets }}', '      imagePullSecrets:', '        {{- toYaml . | nindent 8 }}', '      {{- end }}',
      '      securityContext:', '        runAsNonRoot: true',
      '      containers:', '        - name: app', '          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"',
      '          imagePullPolicy: IfNotPresent',
      '          securityContext:', '            allowPrivilegeEscalation: false',
      '          ports:', '            - name: http', '              containerPort: {{ .Values.containerPort }}',
      '          env:', '            - name: PORT', '              value: {{ .Values.containerPort | quote }}',
      '            {{- with .Values.env }}', '            {{- toYaml . | nindent 12 }}', '            {{- end }}',
      '          # TCP probes work for any app. Switch to httpGet once you have a /healthz endpoint.',
      '          readinessProbe:', '            tcpSocket:', '              port: http', '            initialDelaySeconds: 5', '            periodSeconds: 10',
      '          livenessProbe:', '            tcpSocket:', '              port: http', '            initialDelaySeconds: ' + (java ? 30 : 15), '            periodSeconds: 20',
      '          resources:', '            {{- toYaml .Values.resources | nindent 12 }}', ''].join('\n');
    files['chart/templates/service.yaml'] = [
      'apiVersion: v1', 'kind: Service', 'metadata:', '  name: {{ .Release.Name }}', '  labels:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      'spec:', '  type: {{ .Values.service.type }}', '  selector:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      '  ports:', '    - name: http', '      port: {{ .Values.service.port }}', '      targetPort: http', ''].join('\n');
    files['chart/templates/ingress.yaml'] = [
      '{{- if .Values.ingress.enabled }}', 'apiVersion: networking.k8s.io/v1', 'kind: Ingress', 'metadata:', '  name: {{ .Release.Name }}',
      '  labels:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      '  {{- with .Values.ingress.annotations }}', '  annotations:', '    {{- toYaml . | nindent 4 }}', '  {{- end }}',
      'spec:', '  ingressClassName: {{ .Values.ingress.className }}',
      '  {{- if .Values.ingress.tls }}', '  tls:', '    - hosts:', '        - {{ .Values.ingress.host | quote }}', '      secretName: {{ .Release.Name }}-tls', '  {{- end }}',
      '  rules:', '    - host: {{ .Values.ingress.host | quote }}', '      http:', '        paths:', '          - path: /', '            pathType: Prefix',
      '            backend:', '              service:', '                name: {{ .Release.Name }}', '                port:', '                  name: http',
      '{{- end }}', ''].join('\n');
    files['chart/templates/hpa.yaml'] = [
      '{{- if .Values.autoscaling.enabled }}', 'apiVersion: autoscaling/v2', 'kind: HorizontalPodAutoscaler', 'metadata:', '  name: {{ .Release.Name }}',
      '  labels:', '    app.kubernetes.io/name: {{ .Release.Name }}',
      'spec:', '  scaleTargetRef:', '    apiVersion: apps/v1', '    kind: Deployment', '    name: {{ .Release.Name }}',
      '  minReplicas: {{ .Values.autoscaling.minReplicas }}', '  maxReplicas: {{ .Values.autoscaling.maxReplicas }}',
      '  metrics:', '    - type: Resource', '      resource:', '        name: cpu', '        target:', '          type: Utilization',
      '          averageUtilization: {{ .Values.autoscaling.targetCPUUtilizationPercentage }}', '{{- end }}', ''].join('\n');
    return files;
  }

  // ---------------------------------------------------------------- Other deploy targets
  // Every CI calls the same small scripts in deploy/, so the CI files stay short and the deploy logic is one tested copy.
  const java = c => c.lang === 'java';
  function platformFiles(c) {
    const files = {}, T = targets(c);
    if (c.deploy === 'ecs') {
      files['ecs/task-definition.json'] = JSON.stringify({
        family: '{{NAME}}', networkMode: 'awsvpc', requiresCompatibilities: ['FARGATE'],
        cpu: java(c) ? '512' : '256', memory: java(c) ? '1024' : '512',
        executionRoleArn: 'arn:aws:iam::{{ACCOUNT}}:role/' + c.app + '-ecs-execution',
        runtimePlatform: { cpuArchitecture: 'X86_64', operatingSystemFamily: 'LINUX' },
        containerDefinitions: [{
          name: 'app', image: '{{IMAGE}}', essential: true,
          portMappings: [{ containerPort: c.port, protocol: 'tcp' }],
          environment: [{ name: 'PORT', value: String(c.port) }],
          logConfiguration: { logDriver: 'awslogs', options: { 'awslogs-group': '/ecs/' + c.app, 'awslogs-region': '{{REGION}}', 'awslogs-stream-prefix': '{{NAME}}' } }
        }]
      }, null, 2) + '\n';
      files['deploy/ecs-deploy.sh'] = [
        '#!/bin/sh',
        '# Deploys an image to an ECS service in the cluster ' + c.app + ': registers a new revision of',
        '# ecs/task-definition.json, rolls the service and waits until it is stable. When the new tasks never',
        '# become healthy, ECS rolls back on its own (deployment circuit breaker) and this script fails.',
        '#   sh deploy/ecs-deploy.sh <service> <image:tag>    needs AWS credentials, AWS_REGION and ECR_REGISTRY',
        'set -eu',
        'NAME="$1" IMAGE="$2" CLUSTER=' + c.app,
        ': "${AWS_REGION:?Set the AWS_REGION variable}" "${ECR_REGISTRY:?Set the ECR_REGISTRY variable}"',
        'ACCOUNT="${ECR_REGISTRY%%.*}"',
        'D="$(mktemp -d)"; trap \'rm -rf "$D"\' EXIT',
        'sed -e "s#{{NAME}}#$NAME#g" -e "s#{{IMAGE}}#$IMAGE#g" -e "s#{{ACCOUNT}}#$ACCOUNT#g" -e "s#{{REGION}}#$AWS_REGION#g" ecs/task-definition.json > "$D/td.json"',
        'TD="$(aws ecs register-task-definition --cli-input-json "file://$D/td.json" --query taskDefinition.taskDefinitionArn --output text)"',
        'echo "Registered $TD"',
        'COUNT="$(aws ecs describe-services --cluster "$CLUSTER" --services "$NAME" --query \'services[0].desiredCount\' --output text)"',
        'if [ "$COUNT" = None ]; then',
        '  echo "There is no ECS service $NAME in the cluster $CLUSTER. Run ./pipelinepass-up.sh to create it." >&2; exit 1',
        'fi',
        '# A new service starts at 0 tasks (there was no image yet): the first deploy starts 2.',
        'if [ "$COUNT" = 0 ]; then MORE="--desired-count 2"; else MORE=""; fi',
        '# shellcheck disable=SC2086',
        'aws ecs update-service --cluster "$CLUSTER" --service "$NAME" --task-definition "$TD" $MORE >/dev/null',
        'echo "Waiting for $NAME to become stable (up to 10 minutes)..."',
        'aws ecs wait services-stable --cluster "$CLUSTER" --services "$NAME"',
        'NOW="$(aws ecs describe-services --cluster "$CLUSTER" --services "$NAME" --query \'services[0].taskDefinition\' --output text)"',
        'if [ "$NOW" != "$TD" ]; then',
        '  echo "The new tasks never became healthy, so ECS rolled $NAME back. Stopped tasks show why (ECS console), logs are in /ecs/' + c.app + ' (CloudWatch)." >&2; exit 1',
        'fi',
        'echo "$NAME now runs $IMAGE"', ''].join('\n');
    }
    if (c.deploy === 'cloudrun') {
      files['deploy/cloudrun-deploy.sh'] = [
        '#!/bin/sh',
        '# Deploys an image to a Cloud Run service. gcloud waits until the new revision is ready; if it never',
        '# starts, the previous revision keeps serving and this script fails.',
      ].concat(oidc(c) ? [
        '#   sh deploy/cloudrun-deploy.sh <service> <image:tag>    needs GCP_PROJECT and GCP_REGION, and a gcloud login:',
        '#   in GitHub Actions the google-github-actions/auth step before it (OIDC, no stored key).',
        'set -eu',
        'NAME="$1" IMAGE="$2"',
        ': "${GCP_PROJECT:?Set the GCP_PROJECT variable}" "${GCP_REGION:?Set the GCP_REGION variable}"'
      ] : [
        '#   sh deploy/cloudrun-deploy.sh <service> <image:tag>    needs GCP_SA_KEY_B64, GCP_PROJECT and GCP_REGION',
        'set -eu',
        'NAME="$1" IMAGE="$2"',
        ': "${GCP_SA_KEY_B64:?Set the GCP_SA_KEY_B64 secret}" "${GCP_PROJECT:?Set the GCP_PROJECT variable}" "${GCP_REGION:?Set the GCP_REGION variable}"',
        'D="$(mktemp -d)"; trap \'rm -rf "$D"\' EXIT',
        '# A throwaway gcloud config: the key never lands in the runner\'s own gcloud settings.',
        'export CLOUDSDK_CONFIG="$D/gcloud"',
        'printf \'%s\' "$GCP_SA_KEY_B64" | base64 -d > "$D/key.json"',
        'gcloud auth activate-service-account --key-file="$D/key.json" --quiet'
      ], [
        'gcloud run deploy "$NAME" --image="$IMAGE" --project="$GCP_PROJECT" --region="$GCP_REGION" \\',
        '  --port=' + c.port + ' --memory=' + (java(c) ? '1Gi' : '512Mi') + ' --allow-unauthenticated --quiet', '']).join('\n');
    }
    if (c.deploy === 'fly') {
      files['fly.toml'] = [
        '# Fly.io app settings. The pipeline deploys the image it built and scanned:',
        '#   flyctl deploy --app <app> --image registry.fly.io/' + c.app + ':<tag>',
        (c.envs === 'staging' ? '# Staging is the app ' + c.app + '-staging, with these same settings.\n' : '') + 'app = "' + c.app + '"',
        'primary_region = "iad"  # where machines start: https://fly.io/docs/reference/regions/', '',
        '[env]', '  PORT = "' + c.port + '"', '',
        '[http_service]', '  internal_port = ' + c.port, '  force_https = true',
        '  auto_stop_machines = "stop"', '  auto_start_machines = true', '  min_machines_running = 1', '',
        '[deploy]', '  strategy = "rolling"', '',
        '[[vm]]', '  memory = "' + (java(c) ? '1gb' : '512mb') + '"', '  cpu_kind = "shared"', '  cpus = 1', ''].join('\n');
      files['deploy/fly.sh'] = [
        '#!/bin/sh',
        '# Runs flyctl ' + V.flyctl + ', downloaded once into .flyctl/ and checked against its published SHA-256.',
        '#   sh deploy/fly.sh <flyctl arguments>    needs FLY_API_TOKEN' + (c.ci === 'gitlab' ? ' or FLY_API_TOKEN_B64' : ''),
        'set -eu'].concat(c.ci === 'gitlab' ? [
        '# GitLab can\'t mask the token as it is (it has spaces and commas), so it is stored as FLY_API_TOKEN_B64:',
        '# base64url without padding. Turn it back into the token flyctl reads.',
        'if [ -z "${FLY_API_TOKEN:-}" ] && [ -n "${FLY_API_TOKEN_B64:-}" ]; then',
        '  FLY_API_TOKEN="$(' + FLY_DECODE + ')"; export FLY_API_TOKEN',
        'fi'] : [], [
        'V=' + V.flyctl + ' B=.flyctl',
        'if [ ! -x "$B/flyctl" ]; then',
        '  case "$(uname -m)" in',
        '    x86_64|amd64) A=x86_64 S=' + V.flySha.x86_64 + ' ;;',
        '    aarch64|arm64) A=arm64 S=' + V.flySha.arm64 + ' ;;',
        '    *) echo "flyctl has no build for $(uname -m)" >&2; exit 1 ;;',
        '  esac',
        '  mkdir -p "$B"',
        '  curl -fsSL -o "$B/flyctl.tgz" "https://github.com/superfly/flyctl/releases/download/v$V/flyctl_${V}_Linux_$A.tar.gz"',
        '  echo "$S  $B/flyctl.tgz" | sha256sum -c - >/dev/null || { echo "flyctl download failed its checksum" >&2; exit 1; }',
        '  tar -xzf "$B/flyctl.tgz" -C "$B" flyctl && rm -f "$B/flyctl.tgz"',
        'fi',
        'exec "$B/flyctl" "$@"', '']).join('\n');
    }
    if (c.deploy === 'render') {
      files['deploy/render-deploy.sh'] = [
        '#!/bin/sh',
        '# Deploys an image to a Render web service through the Render API, then waits until it is live.',
        '# If the new version fails, Render keeps the previous one running and this script fails.',
        '#   sh deploy/render-deploy.sh <service id> <image:tag>    needs RENDER_API_KEY',
        'set -eu',
        'SVC="$1" IMAGE="$2"',
        '[ -n "$SVC" ] || { echo "No Render service ID: set the RENDER_SERVICE_ID variable (srv-...)." >&2; exit 1; }',
        ': "${RENDER_API_KEY:?Set the RENDER_API_KEY secret}"',
        'API="https://api.render.com/v1/services/$SVC/deploys"',
        'D="$(mktemp -d)"; trap \'rm -rf "$D"\' EXIT',
        '# The key goes to curl in a config file, never on the command line.',
        'printf \'header = "Authorization: Bearer %s"\\n\' "$RENDER_API_KEY" > "$D/auth"',
        'curl -fsS -K "$D/auth" -H "Accept: application/json" -H "Content-Type: application/json" \\',
        '  -d "{\\"imageUrl\\":\\"$IMAGE\\"}" "$API" > "$D/deploy.json" \\',
        '  || { echo "Render refused the deploy. Check RENDER_API_KEY and the service ID $SVC." >&2; exit 1; }',
        'ID="$(grep -o \'"id": *"dep-[^"]*"\' "$D/deploy.json" | head -n 1 | sed \'s/.*"\\(dep-[^"]*\\)"$/\\1/\')"',
        '[ -n "$ID" ] || { echo "Render did not start a deploy:" >&2; cat "$D/deploy.json" >&2; exit 1; }',
        'echo "Render deploy $ID started for $IMAGE"',
        'i=0',
        'while [ "$i" -lt 90 ]; do  # up to 15 minutes',
        '  sleep 10; i=$((i + 1))',
        '  curl -fsS -K "$D/auth" -H "Accept: application/json" "$API/$ID" > "$D/status.json" || continue',
        '  STATUS="$(grep -o \'"status": *"[a-z_]*"\' "$D/status.json" | head -n 1 | sed \'s/.*"\\([a-z_]*\\)"$/\\1/\')"',
        '  case "$STATUS" in',
        '    live) echo "Render: $IMAGE is live"; exit 0 ;;',
        '    *failed|canceled|deactivated) echo "Render deploy $ID ended as $STATUS. Its logs are in the Render dashboard." >&2; exit 1 ;;',
        '    *) echo "Render: ${STATUS:-waiting}" ;;',
        '  esac',
        'done',
        'echo "Render deploy $ID was not live after 15 minutes." >&2; exit 1', ''].join('\n');
    }
    if (c.deploy === 'ssh') {
      const o = ['# Production on your VM, run by docker compose. deploy/vm-deploy.sh writes IMAGE' + (c.ingress ? ' and SITE_HOST' : '') + ' into .env',
        '# next to this file. Settings and secrets for the app go in app.env on the VM, never in git.',
        'services:', '  app:', '    image: ${IMAGE:?IMAGE is set by vm-deploy.sh}', '    restart: unless-stopped',
        '    env_file:', '      - path: app.env', '        required: false', '    environment:', '      PORT: "' + c.port + '"'];
      if (c.ingress) {
        o.push('', '  # Caddy answers on 80/443 and gets the HTTPS certificate for SITE_HOST from Let\'s Encrypt.',
          '  caddy:', '    image: ' + V.caddy, '    restart: unless-stopped',
          '    command: caddy reverse-proxy --from ${SITE_HOST:?SITE_HOST is set by vm-deploy.sh} --to app:' + c.port,
          '    ports:', '      - "80:80"', '      - "443:443"', '      - "443:443/udp"',
          '    volumes:', '      - caddy-data:/data', '      - caddy-config:/config', '    depends_on:', '      - app',
          '', 'volumes:', '  caddy-data:', '  caddy-config:');
      } else o.splice(o.indexOf('    env_file:'), 0, '    ports:', '      - "80:' + c.port + '"  # http://<your VM>/');
      files['deploy/compose.yml'] = o.join('\n') + '\n';
      files['deploy/ssh-deploy.sh'] = [
        '#!/bin/sh',
        '# Deploys an image to your VM over SSH: copies deploy/compose.yml and deploy/vm-deploy.sh, then runs',
        '# vm-deploy.sh there. The VM logs in to the registry only for the pull, with the token piped over SSH.',
        '#   sh deploy/ssh-deploy.sh <user@host> <image:tag> <folder> [domain]',
        '# Needs SSH_KEY_B64 and SSH_KNOWN_HOSTS_B64; PULL_REGISTRY, PULL_USER and PULL_PASSWORD for a private image.',
        'set -eu',
        'TARGET="$1" IMAGE="$2" DIR="$3" SITE="${4:-}"',
        '[ -n "$TARGET" ] || { echo "No VM to deploy to: set the SSH_TARGET variable (user@host)." >&2; exit 1; }',
        ': "${SSH_KEY_B64:?Set the SSH_KEY_B64 secret}" "${SSH_KNOWN_HOSTS_B64:?Set the SSH_KNOWN_HOSTS_B64 variable}"',
        'D="$(mktemp -d)"; trap \'rm -rf "$D"\' EXIT',
        'printf \'%s\' "$SSH_KEY_B64" | base64 -d > "$D/key"; chmod 600 "$D/key"',
        '# The VM\'s host key is pinned: no "accept any host" shortcut.',
        'printf \'%s\' "$SSH_KNOWN_HOSTS_B64" | base64 -d > "$D/known_hosts"',
        'set -- -i "$D/key" -o UserKnownHostsFile="$D/known_hosts" -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=20',
        '# shellcheck disable=SC2029  # the values are meant to expand here, before they go to the VM',
        'ssh "$@" "$TARGET" "mkdir -p \'$DIR\'"',
        'scp -q "$@" deploy/compose.yml deploy/vm-deploy.sh "$TARGET:$DIR/"',
        '# shellcheck disable=SC2029',
        'printf \'%s\' "${PULL_PASSWORD:-}" | ssh "$@" "$TARGET" "sh \'$DIR/vm-deploy.sh\' \'$IMAGE\' \'$SITE\' \'${PULL_REGISTRY:-}\' \'${PULL_USER:-}\'"', ''].join('\n');
      files['deploy/vm-deploy.sh'] = [
        '#!/bin/sh',
        '# Runs on the VM (ssh-deploy.sh starts it): pulls the image and restarts the app with docker compose.',
        '# If the new version doesn\'t come up, the previous one is started again.',
        '#   sh vm-deploy.sh <image:tag> [domain] [registry] [user]    the registry password comes on stdin',
        'set -eu',
        'cd "$(dirname "$0")"',
        'IMAGE="$1" SITE="${2:-}" REG="${3:-}" REG_USER="${4:-}"',
        'docker compose version >/dev/null 2>&1 || { echo "Docker Compose v2 is not installed on this VM." >&2; exit 1; }',
        'if [ -n "$REG_USER" ]; then',
        '  docker login "$REG" -u "$REG_USER" --password-stdin >/dev/null',
        '  trap \'docker logout "$REG" >/dev/null 2>&1 || true\' EXIT',
        'fi',
        'if [ -f .env ]; then cp .env .env.previous; fi',
        'printf \'IMAGE=%s\\nSITE_HOST=%s\\n\' "$IMAGE" "$SITE" > .env',
        '# Without a healthcheck, "up --wait" is happy once the container starts: also require it to stay up,',
        '# with no restarts, for 15 seconds.',
        'stays_up() {',
        '  sleep 15',
        '  ID="$(docker compose ps -q app)"',
        '  [ -n "$ID" ] && [ "$(docker inspect -f \'{{.State.Running}} {{.RestartCount}}\' "$ID")" = "true 0" ]',
        '}',
        'docker compose pull --quiet',
        'if docker compose up -d --wait --wait-timeout 180 --remove-orphans && stays_up; then',
        '  docker image prune -f >/dev/null 2>&1 || true',
        '  echo "$(basename "$PWD") now runs $IMAGE"; exit 0',
        'fi',
        'echo "The new version did not start. Its last log lines:" >&2',
        'docker compose logs --tail 40 app >&2 || true',
        'if [ -f .env.previous ]; then',
        '  cp .env.previous .env',
        '  docker compose up -d --wait --wait-timeout 180 --remove-orphans >&2 && echo "Rolled back to the previous version." >&2',
        'fi',
        'exit 1', ''].join('\n');
    }
    return files;
  }

  // The shell command that deploys the image to one environment (t). img: the image:tag, quoted for the CI's shell.
  function deployCmd(c, t, img) {
    switch (c.deploy) {
      case 'ecs': return 'sh deploy/ecs-deploy.sh ' + t.name + ' ' + img;
      case 'cloudrun': return 'sh deploy/cloudrun-deploy.sh ' + t.name + ' ' + img;
      case 'fly': return 'sh deploy/fly.sh deploy --app ' + t.name + ' --image ' + img + ' --yes --wait-timeout 5m';
      case 'render': return 'sh deploy/render-deploy.sh "$' + t.v + 'RENDER_SERVICE_ID" ' + img;
      case 'ssh': return 'sh deploy/ssh-deploy.sh "$' + t.v + 'SSH_TARGET" ' + img + ' ' + t.name + (c.ingress ? ' ' + t.host : '');
    }
  }
  // CI settings each target needs. s: secrets, v: plain variables, e: per-environment variables (STAGING_ copy for staging).
  const NEEDS = {
    ecs: { s: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'], v: ['AWS_REGION', 'ECR_REGISTRY'], e: [] },
    cloudrun: { s: ['GCP_SA_KEY_B64'], v: ['GCP_PROJECT', 'GCP_REGION'], e: [] },
    fly: { s: ['FLY_API_TOKEN'], v: [], e: [] },
    render: { s: ['RENDER_API_KEY'], v: [], e: ['RENDER_SERVICE_ID'] },
    ssh: { s: ['SSH_KEY_B64'], v: ['SSH_KNOWN_HOSTS_B64'], e: ['SSH_TARGET'] }
  };
  // GitHub Actions logs in to AWS and Google Cloud with OIDC: GitHub's short-lived token is traded for
  // credentials that expire within the hour. Nothing long-lived is stored, and PipelinePass is never involved.
  const oidc = c => c.ci === 'github' && (c.deploy === 'ecs' || c.deploy === 'cloudrun');
  const NEEDS_OIDC = {
    ecs: { s: [], v: ['AWS_ROLE_ARN', 'AWS_REGION', 'ECR_REGISTRY'], e: [] },
    cloudrun: { s: [], v: ['GCP_WIF_PROVIDER', 'GCP_SERVICE_ACCOUNT', 'GCP_PROJECT', 'GCP_REGION'], e: [] }
  };
  const gcpPool = 'pipelinepass', gcpProvider = c => ('gh-' + c.app).slice(0, 32).replace(/-+$/, '');
  function needs(c, only) {  // only: just this environment's variables
    let n = (oidc(c) ? NEEDS_OIDC : NEEDS)[c.deploy] || { s: [], v: [], e: [] };
    if (c.ci === 'gitlab' && c.deploy === 'fly') n = { s: ['FLY_API_TOKEN_B64'], v: [], e: [] };  // see FLY_DECODE
    return { s: n.s, v: n.v.concat(...(only ? [only] : targets(c)).map(t => n.e.map(x => t.v + x))) };
  }
  // The pushed image's repository, in the CI's variable syntax (sh: $X, gh: ${{ vars.X }}).
  function platformRepo(c, gh) {
    const v = x => gh ? '${{ vars.' + x + ' }}' : '${' + x + '}';
    return { ecr: v('ECR_REGISTRY') + '/' + c.app, gar: v('GCP_REGION') + '-docker.pkg.dev/' + v('GCP_PROJECT') + '/' + c.app + '/' + c.app, fly: 'registry.fly.io/' + c.app }[c.registry];
  }
  // docker login for the platform registries; GitHub runners have the aws CLI, elsewhere it runs from its image.
  function platformLogin(c, gh) {
    switch (c.registry) {
      case 'ecr': return (gh ? 'aws' : 'docker run --rm -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_REGION ' + V.awsCli) +
        ' ecr get-login-password | docker login "' + (gh ? '${{ vars.ECR_REGISTRY }}' : '$ECR_REGISTRY') + '" -u AWS --password-stdin';
      case 'gar': return 'printf \'%s\' "$GCP_SA_KEY_B64" | docker login "https://' + (gh ? '${{ vars.GCP_REGION }}' : '${GCP_REGION}') + '-docker.pkg.dev" -u _json_key_base64 --password-stdin';
      case 'fly': return 'sh deploy/fly.sh auth docker';
    }
  }

  // ---------------------------------------------------------------- Local env
  function compose(c) {
    const o = ['# Local environment: docker compose up --build', 'services:', '  app:', '    build: .',
      '    ports:', '      - "' + c.port + ':' + c.port + '"',
      '    env_file:', '      - path: .env', '        required: false', '    environment:', '      PORT: "' + c.port + '"'];
    if (c.postgres) o.push('      DATABASE_URL: postgres://app:app@db:5432/app');
    if (c.redis) o.push('      REDIS_URL: redis://redis:6379');
    if (c.postgres || c.redis) {
      o.push('    depends_on:');
      if (c.postgres) o.push('      db:', '        condition: service_healthy');
      if (c.redis) o.push('      redis:', '        condition: service_healthy');
    }
    if (c.postgres) {
      o.push('', '  db:', '    image: ' + TEST_SVCS.postgres.image(c.pgver), '    environment:', '      POSTGRES_USER: app', '      POSTGRES_PASSWORD: app', '      POSTGRES_DB: app',
        '    ports:', '      - "5432:5432"', '    healthcheck:', '      test: ["CMD-SHELL", "pg_isready -U app -d app"]',
        '      interval: 5s', '      timeout: 3s', '      retries: 10', '    volumes:', '      - db-data:/var/lib/postgresql/data');
    }
    if (c.redis) {
      o.push('', '  redis:', '    image: redis:7-alpine', '    ports:', '      - "6379:6379"', '    healthcheck:', '      test: ["CMD", "redis-cli", "ping"]',
        '      interval: 5s', '      timeout: 3s', '      retries: 10');
    }
    if (c.postgres) o.push('', 'volumes:', '  db-data:');
    return o.join('\n') + '\n';
  }

  function envExample(c) {
    const o = ['# Copy to .env for local overrides (never commit .env)', 'PORT=' + c.port];
    if (c.postgres) o.push('DATABASE_URL=postgres://app:app@db:5432/app');
    if (c.redis) o.push('REDIS_URL=redis://redis:6379');
    return o.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- Preflight
  function preflight(c) {
    const items = [];
    const add = (area, title, detail, cmd) => items.push({ area, title, detail, cmd: cmd || null });
    const b = c.registry === 'builtin', g = c.registry === 'generic';
    const helm = c.deploy === 'helm';

    // Code
    if (c.lang === 'node') {
      if (pmName(c) !== 'npm') add('Code', 'Commit ' + pmLock(c), 'The CI tests and the Docker build install exactly the versions in it (--frozen-lockfile), and stop if it doesn\'t match package.json.', pmName(c) + ' install && git add ' + pmLock(c));
      else add('Code', 'Commit package-lock.json', '`npm ci` refuses to run without a lockfile, and the Docker build copies it explicitly.', 'npm install && git add package-lock.json');
      add('Code', 'Start command exists: ' + c.start, 'The container runs `' + c.start + '`. Your server must listen on 0.0.0.0 and port ' + c.port + ' (process.env.PORT is set for you).');
      if (c.fw === 'next') add('Code', 'package.json has a build script', 'The Docker build runs `npm run build` (usually `next build`), then the container runs `' + c.start + '`, which reads PORT.');
      if (c.fw === 'nest') add('Code', 'npm run build writes dist/main.js', 'The Docker build runs `npm run build` (usually `nest build`). In main.ts, listen on the port from the environment: `await app.listen(process.env.PORT ?? ' + c.port + ', \'0.0.0.0\')`.');
    }
    if (c.lang === 'python') {
      const srv = (c.start.match(/^(gunicorn|uvicorn)\b/) || [])[0];
      add('Code', 'requirements.txt includes what the start command needs', 'The container runs `' + c.start + '`' + (srv ? ', so ' + srv + ' must be in requirements.txt (the setup helper adds it). With only a pyproject.toml, the image installs what its [project] table lists and adds ' + srv + ' itself' : '. With only a pyproject.toml, the image installs what its [project] table lists') + '. Bind 0.0.0.0, not 127.0.0.1.');
      if (c.fw === 'fastapi') add('Code', 'Your FastAPI app is `app` in main.py', 'The start command loads `main:app`. If yours lives elsewhere, change the start command, for example `uvicorn src.api:app --host 0.0.0.0 --port ' + c.port + '`.');
      if (c.fw === 'django') add('Code', 'Django settings work in a container', 'The start command loads `' + c.app.replace(/-/g, '_') + '.wsgi`: change it if your project folder has another name. Set ALLOWED_HOSTS to your domain, and serve static files (WhiteNoise is the simple way), since DEBUG is off in production.');
      if (c.fw === 'generic') add('Code', 'Your app reads PORT and binds 0.0.0.0', 'The container runs `' + c.start + '`. Use a production server rather than a framework\'s development server.');
    }
    if (c.lang === 'go') add('Code', c.gomain === '.' ? 'go.mod and the main package are at the repo root' : 'The main package is at ' + c.gomain, 'The build runs `go build ' + c.gomain + '` from the root, where go.mod is. Listen on port ' + c.port + ' (env PORT is set).');
    if (c.lang === 'java') {
      if (c.fw === 'gradle') add('Code', 'Gradle builds one runnable jar in build/libs', 'The build runs `./gradlew assemble` (or Gradle 8.14 without a wrapper) and copies the jar that isn\'t `-plain`. Spring Boot projects already do this; for others, set Main-Class and bundle dependencies. Listen on port ' + c.port + ' (env PORT and SERVER_PORT are set).');
      else if (c.fw === 'spring') add('Code', 'Maven produces exactly one jar in target/', 'The Dockerfile copies target/*.jar to app.jar. Spring Boot projects already do this. SERVER_PORT is set to ' + c.port + ', so Spring listens there.');
      else add('Code', 'Maven produces exactly one runnable jar in target/', 'The Dockerfile copies target/*.jar to app.jar and runs `java -jar`, so set Main-Class and bundle dependencies (maven-shade-plugin). Listen on port ' + c.port + ' (env PORT is set).');
    }

    // CI
    if (c.ci === 'gitlab') {
      add('CI', 'Runner can run Docker-in-Docker', 'GitLab.com shared runners work as-is. Self-hosted: set `privileged = true` under [runners.docker] in config.toml, or the build job fails with "Cannot connect to the Docker daemon".');
      if (b) add('Registry', 'Container Registry is enabled for the project', 'Settings → General → Visibility → Container registry. No credentials to add: the job uses the built-in CI_REGISTRY_* variables.');
      else if (g) add('Registry', 'Add CI/CD variables: REGISTRY, REGISTRY_IMAGE, REGISTRY_USER, REGISTRY_PASSWORD', 'Settings → CI/CD → Variables. Example: REGISTRY=docker.io, REGISTRY_IMAGE=docker.io/your-org/' + c.app + '. Mark REGISTRY_PASSWORD as Masked. If you mark them Protected, keep ' + c.branch + ' a protected branch.');
      if (helm) add('Cluster', 'Add KUBECONFIG as a variable of type File', 'Settings → CI/CD → Variables → Type: File, Key: KUBECONFIG, Value: the full kubeconfig. Type "Variable" will not work: Helm expects a path.');
    }
    if (c.ci === 'github') {
      if (b) add('Registry', 'Nothing to add for GHCR', 'The workflow logs in with GITHUB_TOKEN and has `packages: write`. The image name is lowercased for you (ghcr.io rejects uppercase owners).');
      else if (g) add('Registry', 'Add REGISTRY_USER and REGISTRY_PASSWORD secrets, REGISTRY and REGISTRY_IMAGE variables', 'Settings → Secrets and variables → Actions. Example: REGISTRY=docker.io, REGISTRY_IMAGE=docker.io/your-org/' + c.app + '.');
      if (helm) add('Cluster', 'Add the KUBECONFIG_B64 secret', 'Base64-encode the kubeconfig on one line and save it as a repository (or production environment) secret.', 'base64 -w0 ~/.kube/config   # macOS: base64 -i ~/.kube/config');
      add('CI', 'Default branch is "' + c.branch + '"', 'Builds and deploys only run on pushes to ' + c.branch + '. Pull requests run tests only (forks get no secrets, so this avoids red PRs).');
    }
    if (c.ci === 'jenkins') {
      add('CI', 'Create a Multibranch Pipeline job', 'The `when { branch \'' + c.branch + '\' }` conditions only work in multibranch jobs. In a plain Pipeline job those stages are silently skipped.');
      add('CI', 'Agent has docker CLI + daemon access' + (helm ? ', and helm 3' : ''), 'Tests run in throwaway containers, so the agent needs no language toolchain. If Jenkins itself runs in Docker with the host socket mounted, mount the workspace at the same path on host and container, or the test container sees an empty folder.');
      if (g) add('Registry', 'Edit REGISTRY and IMAGE at the top of the Jenkinsfile, add credential "registry-creds"', 'Manage Jenkins → Credentials → Username with password, ID: registry-creds.');
      if (helm) add('Cluster', 'Add credential "kubeconfig" of kind Secret file', 'Manage Jenkins → Credentials → Secret file, ID: kubeconfig.');
    }
    if (c.ci === 'bitbucket') {
      add('CI', 'Enable Pipelines', 'Repository settings → Pipelines → Settings → Enable Pipelines.');
      if (g) add('Registry', 'Add repository variables REGISTRY, REGISTRY_IMAGE, REGISTRY_USER, REGISTRY_PASSWORD (Secured)', 'Repository settings → Pipelines → Repository variables. Example: REGISTRY=docker.io, REGISTRY_IMAGE=docker.io/your-org/' + c.app + '.');
      if (helm) add('Cluster', 'Add KUBECONFIG_B64 (Secured)', 'Secured variables can\'t hold newlines, so base64 it onto one line.', 'base64 -w0 ~/.kube/config   # macOS: base64 -i ~/.kube/config');
      if (c.lang === 'java') add('CI', 'Build step uses size: 2x', 'Maven inside docker build needs more than the default 1 GB for the Docker service. 2x steps count double build minutes.');
    }

    const approval = () => {
      const how = {
        gitlab: ['Production is a manual job', 'After staging deploys, press Run (▶) on the deploy_production job in the pipeline. Anyone who can run pipelines can press it; GitLab Premium\'s Protected environments restrict who.'],
        github: ['Add a required reviewer to the "production" environment', 'Settings → Environments → production → Required reviewers (the setup helper does this and checks it). GitHub offers it on public repositories and on Pro, Team and Enterprise. Until the rule is there, the production job stops with an error before deploying; staging is unaffected. To deploy production without approval on purpose, set the repository variable PRODUCTION_WITHOUT_APPROVAL to true.'],
        jenkins: ['Production waits for approval in Jenkins', 'After staging, the build pauses at "Deploy this build to production?" for up to 4 hours. Restrict who can approve with the input step\'s submitter option if needed.'],
        bitbucket: ['Production is a manual step', 'Press Deploy on the "Deploy to production" step. Use deployment variables (Repository settings → Deployments) if staging and production use different ' + (helm ? 'clusters.' : 'accounts.')]
      }[c.ci];
      add('CI', how[0], how[1]);
    };
    platformPreflight(c, add);
    if (deploys(c) && !helm && c.envs === 'staging') approval();
    if (helm) {
      if (c.ci !== 'jenkins') add('Cluster', 'The cluster API is reachable from hosted runners', 'Cloud runners connect over the internet. A private-only API endpoint (private EKS/GKE/AKS) needs a self-hosted runner inside the network.');
      const nss = targets(c).map(t => t.ns);
      add('Cluster', 'Create the image pull secret "regcred" in ' + (nss.length > 1 ? 'namespaces ' + nss.join(' and ') : 'namespace ' + c.ns), 'Private registries (GitLab and GHCR are private by default) need it, or pods sit in ImagePullBackOff and the --atomic deploy rolls back.',
        nss.map(n => 'kubectl create namespace ' + n + ' --dry-run=client -o yaml | kubectl apply -f -\nkubectl -n ' + n + ' create secret docker-registry regcred --docker-server=<registry> --docker-username=<user> --docker-password=<token>').join('\n'));
      if (c.envs === 'staging') approval();
      if (c.ingress) {
        const hosts = targets(c).map(t => t.host);
        add('Cluster', 'The Traefik ingress controller is installed', 'The Ingress uses ingressClassName: traefik. Without a controller it is created but never serves traffic. (Ingress NGINX was retired in March 2026 and gets no security fixes.)',
          'helm upgrade --install traefik traefik --repo https://traefik.github.io/charts --namespace traefik --create-namespace');
        add('Cluster', 'cert-manager with a ClusterIssuer named letsencrypt-prod', 'cert-manager requests the TLS certificate for ' + hosts.join(' and ') + '. Put your email in the issuer.',
          'helm upgrade --install cert-manager cert-manager --repo https://charts.jetstack.io --namespace cert-manager --create-namespace --set crds.enabled=true\n' +
          'kubectl apply -f - <<EOF\napiVersion: cert-manager.io/v1\nkind: ClusterIssuer\nmetadata:\n  name: letsencrypt-prod\nspec:\n  acme:\n    server: https://acme-v02.api.letsencrypt.org/directory\n    email: you@example.com\n    privateKeySecretRef:\n      name: letsencrypt-prod\n    solvers:\n      - http01:\n          ingress:\n            ingressClassName: traefik\nEOF');
        add('Cluster', 'DNS for ' + hosts.join(' and ') + ' points at the ingress controller', 'Create A (or CNAME) records to the controller\'s external address. Let\'s Encrypt can only issue the certificate once the name resolves.',
          'kubectl -n traefik get service traefik -o jsonpath="{.status.loadBalancer.ingress[0]}"');
      }
      if (c.hpa) add('Cluster', 'metrics-server is running', 'The autoscaler reads CPU from metrics-server. Most managed clusters include it; if `kubectl top pods` fails, install it.',
        'kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml');
      add('Cluster', 'Deploy identity can manage the namespace', 'The kubeconfig user needs rights to create Deployments, Services and Secrets (Helm stores releases as Secrets) in ' + c.ns + '. pipelinepass-up.sh creates a pipelinepass-deployer account limited to ' + targets(c).map(t => t.ns).join(' and ') + ' and uploads its kubeconfig, which also works on EKS/GKE/AKS where your own kubeconfig needs a login plugin.');
    }
    const MANUAL = /^(Start command exists|package\.json has a build script|npm run build writes|Your FastAPI app|Django settings|Your app reads PORT|Gradle builds|Maven produces exactly one runnable|Agent has docker|The cluster API is reachable|DNS for|Docker Compose|Docker on the VM|Ports? 80|Render web service|Render can pull|Public access|Staging runs on its own VM|Secrets for the app)/;
    items.forEach(i => { i.auto = !MANUAL.test(i.title); });
    add('Local', 'Docker Compose v2.24+', 'Needed for the optional `.env` file in docker-compose.yml. Check with `docker compose version`.', 'cp .env.example .env && docker compose up --build');
    items[items.length - 1].auto = false;
    return items;
  }

  const gcpSa = c => ('pipelinepass-' + c.app).slice(0, 30).replace(/-+$/, '');
  // Preflight items for ECS, Cloud Run, Fly.io, Render and VMs.
  function platformPreflight(c, add) {
    if (!deploys(c) || helmOn(c)) return;
    const T = targets(c), names = T.map(t => t.name), both = names.join(' and ');
    const n = needs(c), JID = { ecs: 'aws-deploy (Username with password: access key ID / secret)', cloudrun: 'gcp-deploy-key (Secret text)', fly: 'fly-api-token (Secret text)', render: 'render-api-key (Secret text)', ssh: 'ssh-deploy-key (Secret text) and registry-creds' }[c.deploy];
    const where = {
      gitlab: ['Add CI/CD variables: ' + n.s.concat(n.v).join(', '), 'Settings → CI/CD → Variables. Mark ' + n.s.join(' and ') + ' as Masked.'],
      github: n.s.length ? ['Add secrets ' + n.s.join(', ') + (n.v.length ? ' and variables ' + n.v.join(', ') : ''), 'Settings → Secrets and variables → Actions: secrets on the Secrets tab, the rest on the Variables tab.']
        : ['Add variables ' + n.v.join(', '), 'Settings → Secrets and variables → Actions → Variables tab. No secrets: none of these values is a password.'],
      bitbucket: ['Add repository variables ' + n.s.concat(n.v).join(', '), 'Repository settings → Pipelines → Repository variables. Mark ' + n.s.join(' and ') + ' as Secured.'],
      jenkins: ['Add credential ' + JID + (n.v.length ? ', fill in ' + n.v.filter(x => !/^(ECR_REGISTRY)$/.test(x)).join(', ') + ' in the Jenkinsfile' : ''), 'Manage Jenkins → Credentials. The values marked "change me" at the top of the Jenkinsfile are filled in by pipelinepass-up.sh.']
    }[c.ci];
    if (c.deploy === 'ecs') {
      add('AWS', 'ECR repository ' + c.app, 'The pipeline pushes to <account>.dkr.ecr.<region>.amazonaws.com/' + c.app + '. ECR_REGISTRY is that address without the repository name.',
        'aws ecr create-repository --repository-name ' + c.app + ' --image-scanning-configuration scanOnPush=true');
      add('AWS', 'ECS cluster ' + c.app + ' with a Fargate service for ' + both, 'Each service sits behind its own Application Load Balancer in your default VPC, with the deployment circuit breaker (automatic rollback) on. It also needs the task execution role ' + c.app + '-ecs-execution and the log group /ecs/' + c.app + ', or tasks fail with ResourceInitializationError. pipelinepass-up.sh creates all of it; services start at 0 tasks and the first deploy starts 2.');
      if (oidc(c)) add('AWS', 'Deploy role pipelinepass-' + c.app + '-deploy, trusted by GitHub OIDC', 'GitHub Actions logs in with a short-lived token instead of a stored key. The role trusts only the identity provider token.actions.githubusercontent.com, and only tokens for your repository: pushes to ' + c.branch + ' (the build) and the ' + T.map(t => t.env).join(' and ') + ' environment' + (T.length > 1 ? 's' : '') + ' (the deploys). It can only push to the ' + c.app + ' repository, register task definitions, pass the execution role and update the ' + both + ' services. Its ARN goes in AWS_ROLE_ARN; AWS_REGION is the region of all of the above. If you rename the repository, run pipelinepass-up.sh again.');
      else add('AWS', 'Deploy user pipelinepass-' + c.app + ' with an access key', 'An IAM user that can only push to the ' + c.app + ' repository, register task definitions, pass the execution role and update the ' + both + ' services. Its key goes in AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY; AWS_REGION is the region of all of the above.');
    }
    if (c.deploy === 'cloudrun') {
      add('Google Cloud', 'Cloud Run and Artifact Registry are on, with a Docker repository ' + c.app, 'Images go to <region>-docker.pkg.dev/<project>/' + c.app + '/' + c.app + '. GCP_PROJECT is the project ID, GCP_REGION the region (for example us-central1).',
        'gcloud services enable run.googleapis.com artifactregistry.googleapis.com\ngcloud artifacts repositories create ' + c.app + ' --repository-format=docker --location=<region>');
      if (oidc(c)) add('Google Cloud', 'Service account ' + gcpSa(c) + ', usable only from your repository (Workload Identity Federation)', 'GitHub Actions logs in with a short-lived token instead of a stored key. The provider ' + gcpProvider(c) + ' in the workload identity pool ' + gcpPool + ' accepts only tokens from your repository on pushes to ' + c.branch + ', and only that repository may act as the service account. Roles: Cloud Run Admin, Artifact Registry Writer on the ' + c.app + ' repository, and Service Account User on the runtime service account. The provider\'s full name goes in GCP_WIF_PROVIDER and the account\'s email in GCP_SERVICE_ACCOUNT. If you rename the repository, run pipelinepass-up.sh again.',
        'gcloud services enable iamcredentials.googleapis.com sts.googleapis.com');
      else add('Google Cloud', 'Service account ' + gcpSa(c) + ' with a key', 'Roles: Cloud Run Admin (deploys and allows public access), Artifact Registry Writer on the ' + c.app + ' repository, and Service Account User on the runtime service account. Its JSON key, base64 on one line, goes in GCP_SA_KEY_B64. Organizations that block key creation need Workload Identity Federation instead.');
      add('Google Cloud', 'Public access is allowed in your organization', 'The deploy uses --allow-unauthenticated. If the organization policy "Domain restricted sharing" is on, that fails: allow allUsers for this project, or remove the flag and put the service behind your own auth.');
    }
    if (c.deploy === 'fly') {
      add('Fly.io', 'Fly app' + (names.length > 1 ? 's ' : ' ') + both, 'App names are global on Fly.io: if one is taken, pick another app name here. fly.toml has the port, HTTPS redirect and machine size; set primary_region to the region nearest your users.',
        names.map(x => 'flyctl apps create ' + x).join('\n'));
      const tok = names.length > 1 ? 'flyctl tokens create org --expiry 8760h' : 'flyctl tokens create deploy --app ' + c.app + ' --expiry 8760h';
      const kind = names.length > 1 ? 'An organization token, because one token deploys both apps (a deploy token covers one app).' : 'A deploy token limited to ' + c.app + '.';
      if (c.ci === 'gitlab') add('Fly.io', 'Deploy token saved as FLY_API_TOKEN_B64 (masked)', kind + ' GitLab can\'t mask the token as it is, because it has spaces and commas, so it is saved encoded (base64url, no padding), which GitLab always masks. deploy/fly.sh and the scan job decode it.',
        tok + ' > fly-token\nbase64 < fly-token | tr -d \'\\n=\' | tr \'/+\' \'_-\'   # the value for FLY_API_TOKEN_B64\nrm fly-token');
      else add('Fly.io', 'Deploy token saved as FLY_API_TOKEN', kind + ' Keep the "FlyV1 " at its start.', tok);
    }
    if (c.deploy === 'render') {
      add('Render', 'Render web service' + (names.length > 1 ? 's ' : ' ') + both + ', from an existing image', 'dashboard.render.com → New → Web Service → Existing image. The pipeline sets the image on every deploy; for the first setup use any tag the pipeline pushed (or a public image) and port ' + c.port + '. Each service ID (srv-...) goes in ' + T.map(t => t.v + 'RENDER_SERVICE_ID').join(' and ') + '.');
      add('Render', 'Render can pull your image', c.registry === 'builtin'
        ? 'Your image is private: add a registry credential in Render (Settings → Registry credentials) and pick it on the service. ' + (c.ci === 'gitlab' ? 'Use a GitLab deploy token with read_registry.' : 'Use a GitHub token with only read:packages.')
        : 'If the image is private, add your registry login under Render Settings → Registry credentials and pick it on the service.');
      add('Render', 'API key saved as RENDER_API_KEY', 'Account settings → API keys. The pipeline starts each deploy through the Render API and waits until it is live.');
    }
    if (c.deploy === 'ssh') {
      add('VM', 'Docker on the VM, usable by the deploy user', 'Docker Engine with the Compose v2 plugin, and the SSH user in the docker group. The VM pulls the image itself, so it must reach your registry.',
        'curl -fsSL https://get.docker.com | sudo sh\nsudo usermod -aG docker $USER   # then log out and back in');
      add('VM', 'Deploy key and pinned host key', 'A dedicated SSH key for CI (SSH_KEY_B64, base64 of the private key) added to the VM user\'s authorized_keys, and the VM\'s host key (SSH_KNOWN_HOSTS_B64) so CI never trusts an unknown host. ' + T.map(t => t.v + 'SSH_TARGET').join(' and ') + ' is user@host. The app goes into ~/' + c.app + (T.length > 1 ? ' and ~/' + c.app + '-staging.' : '.'),
        'ssh-keygen -t ed25519 -N "" -C pipelinepass-deploy -f deploy_key\nssh-copy-id -i deploy_key.pub user@host\nbase64 -w0 deploy_key   # SSH_KEY_B64 (macOS: base64 -i deploy_key)\nssh-keyscan -t ed25519 host | base64 -w0   # SSH_KNOWN_HOSTS_B64');
      if (T.length > 1) add('VM', 'Staging runs on its own VM', 'Staging and production both use ports 80' + (c.ingress ? ' and 443' : '') + ', so STAGING_SSH_TARGET should be a second VM. The same deploy key works on both.');
      if (c.ingress) {
        add('VM', 'DNS for ' + T.map(t => t.host).join(' and ') + (T.length > 1 ? ' point at their VMs' : ' points at the VM'), 'An A record to the VM\'s public IP. Caddy (in deploy/compose.yml) gets the Let\'s Encrypt certificate once the name resolves.');
        add('VM', 'Ports 80 and 443 are open', 'In the VM\'s firewall and your cloud\'s security group. Caddy needs 80 for the certificate challenge and redirects it to HTTPS.');
      } else add('VM', 'Port 80 is open', 'The app answers on http://<your VM>/. Turn on HTTPS above to get a domain with a certificate.');
      add('VM', 'Secrets for the app go in app.env on the VM', 'deploy/compose.yml loads ~/' + c.app + '/app.env if it exists (DATABASE_URL, API keys, ...). It never goes through git or CI.');
    }
    add('CI', where[0], where[1]);
  }

  function handled(c) {
    const h = [
      ['Image tagged by commit, never :latest', 'Every deploy is traceable and rollbacks pull the exact image.'],
      ['Non-root container with a numeric UID', 'A named USER makes Kubernetes runAsNonRoot fail with "cannot verify user is non-root".'],
      ['.dockerignore included', 'Stops `COPY . .` from shipping .git, secrets and host-built dependencies into the image.'],
      ['Registry passwords via --password-stdin', 'Secrets never appear in the process list or job logs.'],
      ['Build & deploy gated to ' + c.branch, 'Feature branches and PRs run tests only.'],
      ['Supported runtimes only', 'Node 24, Python 3.12, Go 1.26 and Java 21. End-of-life images fail security scans on fixable CVEs.']
    ];
    if (c.lang === 'node' && pmName(c) === 'npm' && !c.srcfirst) h.push(['Apps with no runtime dependencies build too', '`npm ci --omit=dev` creates no node_modules for them, which breaks the Dockerfile COPY; the folder is created up front.']);
    if (c.lang === 'node') h.push(['`--if-present` on lint', 'A project without a lint script doesn\'t fail the pipeline on day one.']);
    h.push(c.strict ? ['Require tests: no tests, no deploy', 'If the test step finds no tests, the pipeline fails, so a green run always means tests ran and passed.']
      : ['"No tests found" is never a silent pass', { github: 'If the test step finds no tests, the run gets a "No tests found" warning instead of a plain pass, and the deploy still goes ahead. Turn on Require tests to fail instead.',
        gitlab: 'If the test step finds no tests, the job shows a warning (exit code 77, allowed to fail) instead of passing, and the deploy still goes ahead. Turn on Require tests to fail instead.',
        jenkins: 'If the test step finds no tests, the build is marked UNSTABLE instead of passing, and the deploy still goes ahead. Turn on Require tests to fail instead.',
        bitbucket: 'If the test step finds no tests, it prints a warning in the log (Bitbucket has no warning state) and the deploy still goes ahead. Turn on Require tests to fail instead.' }[c.ci]]);
    if (c.lang === 'java') h.push(['JVM sized to the container', 'MaxRAMPercentage=75 plus a 768Mi limit avoids the classic OOMKilled loop.']);
    if (c.lang === 'go') h.push(['Static binary on distroless', 'CGO_ENABLED=0 avoids the "no such file or directory" crash of glibc binaries on minimal images; SQLite apps (go-sqlite3) are linked statically instead. Templates, static files and config go in the image too.']);
    if (c.scan) h.push(['Trivy DB pulled from a mirror', 'The default ghcr.io DB download is rate-limited (TOOMANYREQUESTS); the AWS ECR mirror is not.'],
      ['Scan fails only on fixable CRITICALs', '--ignore-unfixed keeps the gate meaningful instead of permanently red.']);
    if (c.ci === 'github' && c.registry === 'builtin') h.push(['GHCR name lowercased', 'ghcr.io rejects repository names with uppercase letters.']);
    if (c.ci === 'gitlab') h.push(['dind TLS configured', 'DOCKER_TLS_CERTDIR="/certs" matches the docker:' + V.docker + '-dind defaults, avoiding the "connection refused :2375" hang.']);
    if (c.ci === 'jenkins') h.push(['Workspace ownership restored', 'Test containers run as root; files are chowned back so the next checkout doesn\'t fail with "permission denied".']);
    if (c.ci === 'bitbucket' && c.scan) h.push(['Scan via docker save', 'Bitbucket blocks mounting the Docker socket, so the image is scanned from a tarball.']);
    const P = {
      ecs: [['Failed deploys roll back', 'The deployment circuit breaker puts the last working task definition back when new tasks fail their health checks, and the pipeline goes red instead of green.'],
        ['Task definition in git', 'ecs/task-definition.json is reviewed like code; the pipeline only fills in the image, account and region.'],
        ['Log group created up front', 'awslogs fails tasks with "ResourceInitializationError" when /ecs/' + c.app + ' is missing; the setup helper creates it.']],
      cloudrun: [['Old revision keeps serving', 'gcloud run deploy waits for the new revision; if it never starts, traffic stays on the previous one and the pipeline fails.'],
        ['Port passed to Cloud Run', '--port=' + c.port + ' matches your container, avoiding "failed to start and listen on the port defined by the PORT environment variable".'],
        oidc(c) ? ['Login file kept out of the image', 'The build asks Google only for a registry token, so no credentials file lands next to your code for `docker build .` to copy.']
          : ['Key never left on the runner', 'gcloud runs with a throwaway config folder that is deleted after the deploy.']],
      fly: [['Deploys the image that passed the scan', 'flyctl deploy --image ships exactly the tested, scanned image; nothing is rebuilt on Fly\'s builders.'],
        ['flyctl pinned and checksummed', 'flyctl ' + V.flyctl + ' is downloaded from its GitHub release and checked against its SHA-256 before it runs.'],
        ['internal_port matches your app', 'fly.toml uses port ' + c.port + ', avoiding "instance refused connection. is your app listening on 0.0.0.0:' + c.port + '?".']],
      render: [['Deploys wait until live', 'Render\'s API answers before the deploy finishes; the pipeline polls it, so a failed deploy turns the pipeline red.'],
        ['API key never on a command line', 'curl reads the Render key from a temporary config file.']],
      ssh: [['Host key pinned', 'No StrictHostKeyChecking=no: CI only talks to the VM whose host key you saved.'],
        ['Registry token only for the pull', 'The VM logs in with a token piped over SSH and logs out again; no long-lived registry password sits on the VM.'],
        ['A failed deploy puts the previous version back', 'vm-deploy.sh keeps the last working image and restarts it when the new one doesn\'t come up.'],
        ['Survives reboots', 'restart: unless-stopped brings the app back after the VM restarts.']]
    }[c.deploy];
    if (P) P.forEach(x => h.push(x));
    if (c.deploy === 'ssh' && c.ingress) h.push(['HTTPS by Caddy', 'Caddy gets and renews the Let\'s Encrypt certificate for ' + c.host + ' and redirects HTTP to HTTPS.']);
    if (oidc(c)) h.push(['No stored cloud keys', 'GitHub Actions logs in with OIDC: each job gets a token that expires within the hour, accepted only for your repository. There is no key in your secrets to leak or rotate, and the token goes straight from GitHub to ' + (c.deploy === 'ecs' ? 'AWS' : 'Google Cloud') + '.']);
    if (c.deploy !== 'helm' && c.deploy !== 'none') h.push(['One deploy at a time', 'Deploys to the same environment are serialised, so two pushes can\'t race each other.']);
    if (c.deploy === 'helm') h.push(['helm --atomic --wait', 'A deploy that never becomes ready rolls back automatically instead of leaving a broken release.'],
      ['One deploy at a time', 'Overlapping deploys cause Helm\'s "another operation is in progress" lock-up; the pipeline serialises them.'],
      ['TCP probes by default', 'No dependency on a /health endpoint you may not have yet.'],
      ['Pinned tool versions', 'Trivy ' + V.trivy + ' and Helm ' + V.helm + ' are pinned, so the pipeline doesn\'t change under you.']);
    h.push(['Dependency caching', 'Packages are cached between runs and keyed on ' + [].concat(LL(c).glCache.key).join(' or ') + ', so pipelines stay fast without serving stale dependencies.']);
    if (c.envs === 'staging') h.push(['Build once, promote the same image', 'Production gets the exact image staging ran, by commit tag. Nothing is rebuilt between environments.']);
    if (c.envs === 'staging' && c.ci === 'github' && deploys(c)) h.push(['Production never skips approval by accident', 'The production job first checks that the environment still has a required reviewer, and stops with the reason if it doesn\'t. Deploying without approval takes an explicit PRODUCTION_WITHOUT_APPROVAL=true.']);
    if (c.envs === 'staging' && c.ci === 'jenkins') h.push(['Approval asked only on ' + c.branch, 'beforeInput makes Jenkins check the branch before pausing, so feature branches never wait for a click.']);
    if (c.hpa) h.push(['No tug-of-war with the autoscaler', 'replicas is left out of the Deployment when autoscaling is on, so each helm upgrade doesn\'t reset the pod count.']);
    if (c.ingress) h.push(['TLS issued automatically', 'cert-manager requests and renews the certificate from the Ingress annotation; no manual certificate handling.']);
    if (testSvcs(c).length) { const T = testSvcs(c), one = T.length === 1, names = testEnv(c, 'h').map(x => x[0]);
      h.push(['Temporary ' + svcList(c) + ' for the tests', 'The test job starts ' + (one ? 'it' : 'them') + ', waits until ' + (one ? 'it accepts' : 'each accepts') + ' connections' + (migrateCmd(c) ? ', runs your migrations if the project has a migration command' : '') + ', and removes ' + (one ? 'it' : 'them') + ' when the job ends. ' + andList(names.filter(n => /_URL$/.test(n))) + ', and the usual ' + andList([...new Set(names.filter(n => !/_URL$/.test(n)).map(n => n.replace(/_.*/, '_*').replace(/^PG\w+/, 'PG*')))]) + ' names point at ' + (one ? 'it' : 'them') + (T.some(t => t.id === 'postgres') && T.some(t => t.id === 'mysql') ? ' (DATABASE_URL and DB_* at PostgreSQL)' : '') + '. No production database is created or changed.']); }
    if (c.postgres || c.redis) h.push(['Services wait for healthchecks', 'The app starts after the database answers, and connects to the service name, not localhost.']);
    return h.map(x => ({ title: x[0], detail: x[1] }));
  }

  function readme(c, items) {
    const o = ['# Preflight for ' + c.app, '', 'Generated by PipelinePass for ' + CIS[c.ci].label + ' · ' + fwLabel(c) + '.', '',
      'Run `./pipelinepass-up.sh` first: it does every item marked (auto) for you and tells you what is left.', '',
      'Tick these off before your first push.', ''];
    items.forEach(i => {
      o.push('- [ ] **' + i.area + ' — ' + i.title + '**' + (i.auto ? ' (auto)' : '') + '  ', '  ' + i.detail);
      if (i.cmd) o.push('', '  ```sh', i.cmd.split('\n').map(l => '  ' + l).join('\n'), '  ```');
      o.push('');
    });
    return o.join('\n');
  }

  // ---------------------------------------------------------------- Setup helper
  // Template lives in tools/up.tpl.sh; tools/build.py copies it here. "#@if a&!b" ... "#@end" keeps lines per stack.
  const UP_TPL = String.raw`#!/usr/bin/env bash
# PipelinePass setup helper for @APP@ (@LABEL@)
# Does the one-time setup your pipeline needs, so the first push goes green.
# Safe to run again. Nothing is sent anywhere except your own @CINAME@@PLATNAME@.
#   ./pipelinepass-up.sh            run it
#   ./pipelinepass-up.sh --dry-run  only show what it would change
# Answers can be preset as environment variables (PP_REGISTRY, PP_REGISTRY_PASSWORD, ...) to run it unattended.
# shellcheck disable=SC2043,SC2034  # single-namespace loops and values used only in some stacks
set -euo pipefail

DRY=0
[ "$\{1:-}" = "--dry-run" ] && DRY=1
cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=; G=; Y=; R=; N=; fi
LEFT=()
PROD_BLOCKED=0
step() { PP_SIM=0; printf '\n%s▸ %s%s\n' "$B" "$*" "$N"; }
# In a dry run, what it would do goes to fd 3 (the terminal), which no >/dev/null in a step can hide,
# and the "done" line after a simulated step is left out: nothing was done.
exec 3>&1
PP_SIM=0
ok()   { if [ "$PP_SIM" = 1 ]; then PP_SIM=0; return 0; fi; printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { PP_SIM=0; printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
todo() { LEFT+=("$*"); warn "$*"; }
die()  { printf '\n%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed. $2"; }
run()  {
  if [ "$DRY" = 0 ]; then "$@"; return; fi
  printf '  %s·%s would run: %s\n' "$Y" "$N" "$*" >&3; PP_SIM=1
  # Show the policy and settings files it would send, so they can be read before anything runs.
  local a; for a in "$@"; do case "$a" in file://*) sed 's/^/        /' "$\{a#file://}" >&3; printf '\n' >&3 ;; esac; done
}
# would FORMAT [ARGS]: says what a dry run would do
would() { local f="$1"; shift; # shellcheck disable=SC2059
  printf "  %s·%s would $f" "$Y" "$N" "$@" >&3; }
TTY=/dev/tty
{ : <"$TTY"; } 2>/dev/null || TTY=/dev/stdin
# ask VAR "Question" "default": uses $VAR if already set, otherwise asks.
ask() {
  local var="$1" q="$2" d="$\{3:-}" a
  if [ -n "$\{!var:-}" ]; then return 0; fi
  printf '  %s%s: ' "$q" "$\{d:+ [$d]}" >&2
  IFS= read -r a <"$TTY" || true
  printf -v "$var" '%s' "$\{a:-$d}"
}
# secret VAR "Question": hidden input, never echoed or passed as a command argument.
secret() {
  local var="$1" q="$2" a
  if [ -n "$\{!var:-}" ]; then return 0; fi
  printf '  %s (hidden): ' "$q" >&2
  IFS= read -rs a <"$TTY" || true
  printf '\n' >&2
  printf -v "$var" '%s' "$a"
}
# Started by the one-line installer, PP_UNDO_DIR is its undo record: changes to your files are added to it,
# so its undo.sh puts them back too. pp_track before changing or creating a file, pp_written after.
pp_undo() { [ "$DRY" = 0 ] && [ -n "$\{PP_UNDO_DIR:-}" ] && [ -f "$PP_UNDO_DIR/manifest" ]; }
pp_track() {
  pp_undo || return 0
  if grep -qxF "new $1" "$PP_UNDO_DIR/manifest" || grep -qxF "replaced $1" "$PP_UNDO_DIR/manifest"; then return 0; fi
  if [ -e "$1" ]; then mkdir -p "$PP_UNDO_DIR/files/$(dirname "$1")"; cp -P -p "$1" "$PP_UNDO_DIR/files/$1"; echo "replaced $1" >> "$PP_UNDO_DIR/manifest"
  else echo "new $1" >> "$PP_UNDO_DIR/manifest"; fi
}
pp_written() { pp_undo && [ -e "$1" ] || return 0; mkdir -p "$PP_UNDO_DIR/written/$(dirname "$1")"; cp -p "$1" "$PP_UNDO_DIR/written/$1"; }
jesc() { local s="$1"; s="$\{s//\\/\\\\}"; s="$\{s//\"/\\\"}"; printf '%s' "$s"; }
confirm() {
  local a
  if [ "$\{PP_YES:-}" = 1 ]; then return 0; fi
  printf '  %s [Y/n]: ' "$1" >&2
  IFS= read -r a <"$TTY" || true
  case "$a" in [nN]*) return 1 ;; *) return 0 ;; esac
}

printf '%sPipelinePass setup for @APP@%s\n%s\n' "$B" "$N" "@LABEL@"
[ "$DRY" = 1 ] && printf '%sDry run: nothing will be changed.%s\n' "$Y" "$N"
#@if testsvc
printf 'Temporary services: the test job starts @TESTSVCS@ for your tests and removes @TESTONE@ when the job ends.\n'
printf 'No production database is created or changed, and this script starts nothing on your machine.\n'
#@end

# ------------------------------------------------------------------ 1. project
PP_MADE_LOCK=0  # 1 once this run has created package-lock.json: only then is it PipelinePass's to commit
step "Checking your project"
[ -f "$\{PP_FILES_DIR:-.}/@CIFILE@" ] || die "@CIFILE@ is missing. Run this from your repository root after adding the PipelinePass files."
#@if node
[ -f package.json ] || die "No package.json here. Run this from your Node.js project's root folder."
#@end
#@if ownlock
[ -f @PMLOCK@ ] || die "No @PMLOCK@ here, and CI installs from it. Run @PM@ install, then run this again."
ok "@PMLOCK@ is there"
#@end
#@if npmlock
if [ -f package-lock.json ]; then ok "package-lock.json is there"
else
  need npm "Install Node.js 24 from https://nodejs.org"
  pp_track package-lock.json
  if [ "$DRY" = 1 ]; then run npm install --package-lock-only --ignore-scripts --no-audit --no-fund
  else
    PP_NPMLOG="$(mktemp)"
    if npm install --package-lock-only --ignore-scripts --no-audit --no-fund >"$PP_NPMLOG" 2>&1; then
      rm -f "$PP_NPMLOG"; pp_written package-lock.json; PP_MADE_LOCK=1; ok "Created package-lock.json"
    elif grep -q ERESOLVE "$PP_NPMLOG"; then
      # A peer dependency conflict: say which packages disagree. Never --legacy-peer-deps or --force: they ignore
      # what the packages say they need, and the app can then break at runtime.
      printf '\n' >&2
      grep -E '^npm (error|ERR!) +(While resolving|Found|Could not resolve dependency|peer|dev|Conflicting peer dependency|node_modules/)' "$PP_NPMLOG" | head -14 | sed -E 's/^npm (error|ERR!) +/    /' >&2
      rm -f "$PP_NPMLOG"
      die "npm couldn't create package-lock.json: some of your dependencies ask for versions of the same package that don't fit together (above). Change one of them so they agree, run npm install to check, then run this again. PipelinePass doesn't use --legacy-peer-deps or --force: they ignore what your packages need."
    else
      tail -15 "$PP_NPMLOG" >&2; rm -f "$PP_NPMLOG"
      die "npm couldn't create package-lock.json (above). Fix that, then run this again."
    fi
  fi
fi
#@end
#@if node
grep -q '"start"' package.json 2>/dev/null || [ -f server.js ] || warn "The container starts your app with \"@START@\". Check that file exists, or change the start command on pipelinepass.com."
#@end
#@if python
if [ ! -f requirements.txt ] && [ -f pyproject.toml ]; then
  # pyproject.toml alone: the build installs what its [project] table lists. Nothing here edits it.
  grep -q '^\[project\]' pyproject.toml || die "No requirements.txt here, and pyproject.toml has no [project] table (Poetry 1 and Pipenv keep dependencies elsewhere). Export one (poetry export -f requirements.txt --output requirements.txt, or pipenv requirements > requirements.txt) and run this again."
  ok "pyproject.toml is there: the build installs the dependencies its [project] table lists"
  [ -f uv.lock ] || [ -f poetry.lock ] || [ -f pdm.lock ] && warn "Your lockfile isn't used: the build installs the version ranges in pyproject.toml. For the exact versions, export a requirements.txt from it."
#@if pyserver
  grep -qiE '^[[:space:]]*"@PYSERVER@([^a-z0-9_-]|$)' pyproject.toml || ok "The image adds @PYSERVER@ when it builds (it starts your app; pyproject.toml doesn't list it, and isn't changed)"
#@end
else
[ -f requirements.txt ] || die "No requirements.txt or pyproject.toml here. Create one (pip freeze > requirements.txt) and run this again."
#@if pyserver
if grep -qi '^@PYSERVER@' requirements.txt; then ok "@PYSERVER@ is in requirements.txt"
elif [ "$DRY" = 1 ]; then would 'add @PYSERVER@ to requirements.txt (asks first)\n'
elif confirm "Add @PYSERVER@ to requirements.txt? Your app's container starts with it. Nothing else in the file changes."; then
  pp_track requirements.txt; printf '\n@PYSERVER@\n' >> requirements.txt; pp_written requirements.txt
  ok "Added @PYSERVER@ to requirements.txt (it starts your app in the container)"
else todo "Add @PYSERVER@ to requirements.txt: the container starts your app with it."; fi
#@end
ok "requirements.txt is there"
fi
#@end
#@if go
[ -f go.mod ] || die "No go.mod here. Run this from your Go module's root folder (go mod init your/module)."
ok "go.mod is there"
#@end
#@if java&!gradle
[ -f pom.xml ] || die "No pom.xml here. Run this from your Maven project's root folder."
ok "pom.xml is there"
#@end
#@if gradle
[ -f build.gradle ] || [ -f build.gradle.kts ] || die "No build.gradle or build.gradle.kts here. Run this from your Gradle project's root folder."
ok "The Gradle build is there"
#@end
ok "Your app should listen on 0.0.0.0, port @PORT@ (the PORT variable is set for you)"

#@if generic
# ------------------------------------------------------------------ 2. registry
step "Your container registry (where the app's image is stored)"
printf '  Docker Hub works: use an access token from https://app.docker.com/settings/personal-access-tokens\n'
ask PP_REGISTRY "Registry" "docker.io"
ask PP_REGISTRY_USER "Registry username" "$(whoami)"
ask PP_REGISTRY_IMAGE "Image name" "$PP_REGISTRY/$PP_REGISTRY_USER/@APP@"
secret PP_REGISTRY_PASSWORD "Registry password or access token"
[ -n "$PP_REGISTRY_PASSWORD" ] || die "A registry password or token is needed."
if command -v docker >/dev/null 2>&1 && [ "$DRY" = 0 ]; then
  if printf '%s' "$PP_REGISTRY_PASSWORD" | docker login "$PP_REGISTRY" -u "$PP_REGISTRY_USER" --password-stdin >/dev/null 2>&1; then
    ok "Logged in to $PP_REGISTRY, the credentials work"; docker logout "$PP_REGISTRY" >/dev/null 2>&1 || true
  else die "Logging in to $PP_REGISTRY as $PP_REGISTRY_USER failed. Check the username and token."; fi
fi
PULL_SERVER="$PP_REGISTRY"; PULL_USER="$PP_REGISTRY_USER"; PULL_PASS="$PP_REGISTRY_PASSWORD"
#@end

#@if github
# ------------------------------------------------------------------ GitHub CLI
need gh "Install the GitHub CLI: https://cli.github.com, then run: gh auth login"
gh auth status >/dev/null 2>&1 || die "Sign in first: gh auth login"
REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)" || die "This folder isn't linked to a GitHub repository. Push it to GitHub first."
#@end
#@if gitlab
# ------------------------------------------------------------------ GitLab CLI
need glab "Install the GitLab CLI: https://gitlab.com/gitlab-org/cli, then run: glab auth login"
glab auth status >/dev/null 2>&1 || die "Sign in first: glab auth login"
GL_PROJECT="$(glab api projects/:fullpath 2>/dev/null)" || die "This folder isn't linked to a GitLab project. Push it to GitLab first."
#@end

#@if helm
# ------------------------------------------------------------------ 3. cluster
step "Your Kubernetes cluster"
need kubectl "Install kubectl: https://kubernetes.io/docs/tasks/tools/"
need helm "Install Helm 3: https://helm.sh/docs/intro/install/"
CTX="$(kubectl config current-context 2>/dev/null)" || die "kubectl has no current cluster. Connect to your cluster first (for example: aws eks update-kubeconfig, gcloud container clusters get-credentials, az aks get-credentials)."
confirm "Set up the cluster \"$CTX\"?" || die "Switch with: kubectl config use-context <name>, then run this again."
kubectl version >/dev/null 2>&1 || die "Can't reach the cluster \"$CTX\". Check your VPN or credentials."
SERVER="$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')"
#@if !jenkins
case "$SERVER" in
  *://10.*|*://192.168.*|*://172.1[6-9].*|*://172.2[0-9].*|*://172.3[01].*|*://127.*|*://localhost*|*.internal*|*.local:*|*.local/*)
    todo "The cluster address $SERVER looks private. Hosted @CINAME@ runners can't reach it: use a self-hosted runner inside your network, or enable the cluster's public endpoint." ;;
esac
#@end
for ns in @NSS@; do
  if kubectl get namespace "$ns" >/dev/null 2>&1; then ok "Namespace $ns exists"
  else run kubectl create namespace "$ns" >/dev/null && ok "Created namespace $ns"; fi
done

# A dedicated deploy account that can only manage these namespaces. Works on EKS/GKE/AKS too,
# where your own kubeconfig uses a login plugin that CI doesn't have.
cat > "$TMP/deployer.yaml" <<EOF
apiVersion: v1
kind: ServiceAccount
metadata:
  name: pipelinepass-deployer
  namespace: @NS@
---
apiVersion: v1
kind: Secret
type: kubernetes.io/service-account-token
metadata:
  name: pipelinepass-deployer-token
  namespace: @NS@
  annotations:
    kubernetes.io/service-account.name: pipelinepass-deployer
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: pipelinepass-namespaces
rules:
  - apiGroups: [""]
    resources: [namespaces]
    verbs: [get, create]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: pipelinepass-deployer-@NS@
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: pipelinepass-namespaces
subjects:
  - kind: ServiceAccount
    name: pipelinepass-deployer
    namespace: @NS@
EOF
for ns in @NSS@; do
  cat >> "$TMP/deployer.yaml" <<EOF
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: pipelinepass-deployer
  namespace: $ns
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: admin
subjects:
  - kind: ServiceAccount
    name: pipelinepass-deployer
    namespace: @NS@
EOF
done
run kubectl apply -f "$TMP/deployer.yaml" >/dev/null
ok "Deploy account pipelinepass-deployer can manage: @NSS@"
KCFG="$TMP/deploy-kubeconfig"
if [ "$DRY" = 1 ]; then printf 'dry-run\n' > "$KCFG"
else
  TOKEN=""
  for _ in $(seq 1 20); do
    TOKEN="$(kubectl -n @NS@ get secret pipelinepass-deployer-token -o jsonpath='{.data.token}' 2>/dev/null || true)"
    [ -n "$TOKEN" ] && break; sleep 1
  done
  [ -n "$TOKEN" ] || die "The cluster didn't issue a token for pipelinepass-deployer."
  CA="$(kubectl -n @NS@ get secret pipelinepass-deployer-token -o jsonpath='{.data.ca\.crt}')"
  TOKEN="$(printf '%s' "$TOKEN" | base64 -d 2>/dev/null || printf '%s' "$TOKEN" | base64 -D)"
  cat > "$KCFG" <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: cluster
    cluster:
      server: $SERVER
      certificate-authority-data: $CA
users:
  - name: pipelinepass-deployer
    user:
      token: $TOKEN
contexts:
  - name: deploy
    context:
      cluster: cluster
      user: pipelinepass-deployer
      namespace: @NS@
current-context: deploy
EOF
  KUBECONFIG="$KCFG" kubectl -n @NS@ auth can-i create deployments >/dev/null 2>&1 && ok "Deploy kubeconfig works" || die "The deploy kubeconfig was created but can't create deployments."
fi

#@if gitlab&builtin
step "Pull access to GitLab's registry for the cluster"
if [ "$DRY" = 1 ]; then would 'create a read-only deploy token\n'; PULL_USER=x; PULL_PASS=x; PULL_SERVER=registry.gitlab.com
else
  PULL_SERVER="$(printf '%s' "$GL_PROJECT" | sed -n 's/.*"container_registry_image_prefix":"\([^/"]*\).*/\1/p')"
  [ -n "$PULL_SERVER" ] || PULL_SERVER=registry.gitlab.com
  DT="$(glab api --method POST projects/:fullpath/deploy_tokens -f name="pipelinepass-pull-$(date +%s)" -f 'scopes[]=read_registry' 2>/dev/null || true)"
  PULL_USER="$(printf '%s' "$DT" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')"
  PULL_PASS="$(printf '%s' "$DT" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  if [ -n "$PULL_PASS" ]; then ok "Created a read-only deploy token ($PULL_USER)"
  else
    warn "Couldn't create a deploy token (you need the Maintainer role). Create one with read_registry scope:"
    warn "Settings → Repository → Deploy tokens. Then enter it here."
    ask PULL_USER "Deploy token username"; secret PULL_PASS "Deploy token"
  fi
fi
#@end
#@if github&builtin
step "Pull access to GitHub's registry (ghcr.io) for the cluster"
printf '  Create a token with only the read:packages scope: https://github.com/settings/tokens/new?scopes=read:packages&description=pipelinepass-pull\n'
PULL_SERVER=ghcr.io
PULL_USER="$(gh api user -q .login)"
secret PP_GHCR_TOKEN "Paste the read:packages token (leave empty if the package is public)"
PULL_PASS="$\{PP_GHCR_TOKEN:-}"
#@end
if [ -n "$\{PULL_PASS:-}" ]; then
  for ns in @NSS@; do
    if [ "$DRY" = 1 ]; then would 'create pull secret regcred in %s\n' "$ns"; continue; fi
    # Built from a file so the token never shows up in the process list.
    AUTH="$(printf '%s:%s' "$PULL_USER" "$PULL_PASS" | base64 | tr -d '\n')"
    printf '{"auths":{"%s":{"username":"%s","password":"%s","auth":"%s"}}}' "$(jesc "$PULL_SERVER")" "$(jesc "$PULL_USER")" "$(jesc "$PULL_PASS")" "$AUTH" > "$TMP/dockerconfig.json"
    kubectl -n "$ns" create secret generic regcred --type=kubernetes.io/dockerconfigjson \
      --from-file=.dockerconfigjson="$TMP/dockerconfig.json" --dry-run=client -o yaml > "$TMP/regcred.yaml"
    kubectl apply -f "$TMP/regcred.yaml" >/dev/null && ok "Pull secret regcred is in $ns"
  done
else
  warn "No pull token, so no regcred: fine for a public image, otherwise pods wait in ImagePullBackOff."
fi

#@if ingress
step "Web address with HTTPS"
# No --wait: on clusters without a cloud load balancer it would wait forever for an external IP.
run helm upgrade --install traefik traefik --repo https://traefik.github.io/charts --namespace traefik --create-namespace >/dev/null
ok "Traefik (the front door for web traffic) is installed"
run helm upgrade --install cert-manager cert-manager --repo https://charts.jetstack.io --namespace cert-manager --create-namespace --set crds.enabled=true --wait >/dev/null
ok "cert-manager (free HTTPS certificates) is installed"
ask PP_EMAIL "Email for Let's Encrypt certificate notices" "$(git config user.email 2>/dev/null || true)"
cat > "$TMP/issuer.yaml" <<EOF
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: $PP_EMAIL
    privateKeySecretRef:
      name: letsencrypt-prod
    solvers:
      - http01:
          ingress:
            ingressClassName: traefik
EOF
if [ "$DRY" = 1 ]; then run kubectl apply -f "$TMP/issuer.yaml"
else  # cert-manager's webhook can take a few seconds to accept requests after install
  for i in $(seq 1 12); do kubectl apply -f "$TMP/issuer.yaml" >/dev/null 2>&1 && break; [ "$i" = 12 ] && die "cert-manager didn't accept the certificate issuer."; sleep 5; done
fi
ok "Certificate issuer letsencrypt-prod is ready"
ADDR=""
if [ "$DRY" = 0 ]; then
  for _ in $(seq 1 "$\{PP_LB_TRIES:-36}"); do
    ADDR="$(kubectl -n traefik get service traefik -o jsonpath='{.status.loadBalancer.ingress[0].ip}{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)"
    [ -n "$ADDR" ] && break; sleep 5
  done
fi
for h in @HOSTS@; do
  if [ -z "$ADDR" ]; then todo "Point $h at Traefik's address once it has one: kubectl -n traefik get service traefik"
  elif command -v dig >/dev/null 2>&1 && grep -qxF "$ADDR" <<< "$(dig +short "$h")"; then ok "$h already points at $ADDR"
  else
    case "$ADDR" in *[a-z]*) todo "Add a DNS record where you bought your domain: $h  CNAME  $ADDR" ;;
                    *)      todo "Add a DNS record where you bought your domain: $h  A  $ADDR" ;; esac
  fi
done
#@end
#@if hpa
step "Autoscaling"
if kubectl top nodes >/dev/null 2>&1; then ok "metrics-server is running"
else
  run kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml >/dev/null
  ok "Installed metrics-server (the autoscaler reads CPU from it)"
fi
#@end
#@end

#@if ecs
# ------------------------------------------------------------------ 3. AWS
step "Your AWS account (ECS on Fargate)"
need aws "Install the AWS CLI v2: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" || die "The AWS CLI isn't signed in. Run: aws configure (or aws sso login), then run this again."
ask PP_AWS_REGION "AWS region" "$(aws configure get region 2>/dev/null || echo us-east-1)"
export AWS_REGION="$PP_AWS_REGION" AWS_DEFAULT_REGION="$PP_AWS_REGION"
confirm "Set up ECS in the AWS account $ACCOUNT, region $AWS_REGION?" || die "Pick another account with AWS_PROFILE=<name> ./pipelinepass-up.sh"
ECR="$ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com"
if aws ecr describe-repositories --repository-names @APP@ >/dev/null 2>&1; then ok "ECR repository @APP@ exists"
else run aws ecr create-repository --repository-name @APP@ --image-scanning-configuration scanOnPush=true >/dev/null && ok "Created the ECR repository @APP@"; fi
run aws logs create-log-group --log-group-name /ecs/@APP@ 2>/dev/null || true
ok "Log group /ecs/@APP@ is there (tasks fail to start without it)"
ROLE=@APP@-ecs-execution
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ecs-tasks.amazonaws.com"},"Action":"sts:AssumeRole"}]}' > "$TMP/trust.json"
  run aws iam create-role --role-name "$ROLE" --assume-role-policy-document "file://$TMP/trust.json" >/dev/null
fi
run aws iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
ok "Task execution role $ROLE (pulls the image, writes logs)"
[ "$DRY" = 1 ] || aws iam create-service-linked-role --aws-service-name ecs.amazonaws.com >/dev/null 2>&1 || true
run aws ecs create-cluster --cluster-name @APP@ >/dev/null
ok "ECS cluster @APP@"
URLS=()
if [ "$DRY" = 1 ]; then would 'create security groups, a load balancer and an ECS service for: @NAMES@\n'
else
  VPC="$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)"
  { [ -n "$VPC" ] && [ "$VPC" != None ]; } || die "$AWS_REGION has no default VPC. Create one (aws ec2 create-default-vpc) or pick another region."
  SUBNETS="$(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC" Name=default-for-az,Values=true --query 'Subnets[].SubnetId' --output text | tr -s '\t ' ',,')"
  [ -n "$SUBNETS" ] || die "The default VPC in $AWS_REGION has no default subnets."
  sg() {  # sg NAME DESCRIPTION: prints the security group's ID, creating it if needed
    local id; id="$(aws ec2 describe-security-groups --filters Name=vpc-id,Values="$VPC" Name=group-name,Values="$1" --query 'SecurityGroups[0].GroupId' --output text)"
    if [ -z "$id" ] || [ "$id" = None ]; then id="$(aws ec2 create-security-group --group-name "$1" --description "$2" --vpc-id "$VPC" --query GroupId --output text)"; fi
    printf '%s' "$id"
  }
  LBSG="$(sg @APP@-lb "PipelinePass: web traffic to @APP@")"
  TASKSG="$(sg @APP@-tasks "PipelinePass: load balancer to @APP@ tasks")"
  aws ec2 authorize-security-group-ingress --group-id "$LBSG" --protocol tcp --port 80 --cidr 0.0.0.0/0 >/dev/null 2>&1 || true
  aws ec2 authorize-security-group-ingress --group-id "$TASKSG" --protocol tcp --port @PORT@ --source-group "$LBSG" >/dev/null 2>&1 || true
  ok "Security groups: the internet reaches the load balancer, only the load balancer reaches the app"
  for n in @NAMES@; do
    lb="$(printf 'pp-%s' "$n" | cut -c1-32 | sed 's/-*$//')"
    LBARN="$(aws elbv2 describe-load-balancers --names "$lb" --query 'LoadBalancers[0].LoadBalancerArn' --output text 2>/dev/null || true)"
    if [ -z "$LBARN" ] || [ "$LBARN" = None ]; then
      # shellcheck disable=SC2086
      LBARN="$(aws elbv2 create-load-balancer --name "$lb" --type application --scheme internet-facing --security-groups "$LBSG" --subnets $\{SUBNETS//,/ } --query 'LoadBalancers[0].LoadBalancerArn' --output text)"
    fi
    TG="$(aws elbv2 describe-target-groups --names "$lb" --query 'TargetGroups[0].TargetGroupArn' --output text 2>/dev/null || true)"
    if [ -z "$TG" ] || [ "$TG" = None ]; then
      TG="$(aws elbv2 create-target-group --name "$lb" --protocol HTTP --port @PORT@ --target-type ip --vpc-id "$VPC" --health-check-path / --matcher HttpCode=200-499 --query 'TargetGroups[0].TargetGroupArn' --output text)"
    fi
    if [ "$(aws elbv2 describe-listeners --load-balancer-arn "$LBARN" --query 'length(Listeners)' --output text)" = 0 ]; then
      aws elbv2 create-listener --load-balancer-arn "$LBARN" --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn="$TG" >/dev/null
    fi
    ok "Load balancer $lb"
    if [ "$(aws ecs describe-services --cluster @APP@ --services "$n" --query 'services[0].status' --output text 2>/dev/null)" = ACTIVE ]; then ok "ECS service $n exists"
    else
      sed -e "s#{{NAME}}#$n#g" -e "s#{{IMAGE}}#$ECR/@APP@:first-deploy#g" -e "s#{{ACCOUNT}}#$ACCOUNT#g" -e "s#{{REGION}}#$AWS_REGION#g" ecs/task-definition.json > "$TMP/td.json"
      TD="$(aws ecs register-task-definition --cli-input-json "file://$TMP/td.json" --query taskDefinition.taskDefinitionArn --output text)"
      aws ecs create-service --cluster @APP@ --service-name "$n" --task-definition "$TD" --desired-count 0 --launch-type FARGATE \
        --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$TASKSG],assignPublicIp=ENABLED}" \
        --load-balancers "targetGroupArn=$TG,containerName=app,containerPort=@PORT@" \
        --deployment-configuration "deploymentCircuitBreaker={enable=true,rollback=true},maximumPercent=200,minimumHealthyPercent=100" \
        --health-check-grace-period-seconds 60 >/dev/null
      ok "Created the ECS service $n (0 tasks until the first deploy, then 2)"
    fi
    URLS+=("$n: http://$(aws elbv2 describe-load-balancers --load-balancer-arns "$LBARN" --query 'LoadBalancers[0].DNSName' --output text)")
  done
fi
printf '%s' '{"Version":"2012-10-17","Statement":[
  {"Effect":"Allow","Action":"ecr:GetAuthorizationToken","Resource":"*"},
  {"Effect":"Allow","Action":["ecr:BatchCheckLayerAvailability","ecr:BatchGetImage","ecr:GetDownloadUrlForLayer","ecr:InitiateLayerUpload","ecr:UploadLayerPart","ecr:CompleteLayerUpload","ecr:PutImage","ecr:DescribeImages"],"Resource":"arn:aws:ecr:REGION:ACCOUNT:repository/@APP@"},
  {"Effect":"Allow","Action":["ecs:RegisterTaskDefinition","ecs:DescribeTaskDefinition"],"Resource":"*"},
  {"Effect":"Allow","Action":["ecs:UpdateService","ecs:DescribeServices"],"Resource":"arn:aws:ecs:REGION:ACCOUNT:service/@APP@/*"},
  {"Effect":"Allow","Action":"iam:PassRole","Resource":"arn:aws:iam::ACCOUNT:role/@APP@-ecs-execution"}
]}' | sed -e "s/REGION/$AWS_REGION/g" -e "s/ACCOUNT/$ACCOUNT/g" > "$TMP/policy.json"
#@if oidc
# GitHub Actions logs in with OIDC: a short-lived token from GitHub, traded for credentials that expire
# within the hour. No access key exists, so none can leak, and nothing goes through PipelinePass.
OIDC_ARN="arn:aws:iam::$ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
if aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" >/dev/null 2>&1; then
  run aws iam add-client-id-to-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" --client-id sts.amazonaws.com
  ok "GitHub's identity provider (token.actions.githubusercontent.com) is already in this account"
else
  # Older AWS CLIs still ask for a thumbprint; AWS ignores it for GitHub and checks the certificate itself.
  run aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com >/dev/null 2>&1 \
    || run aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1 >/dev/null
  ok "Added GitHub's identity provider (token.actions.githubusercontent.com)"
fi
# Only tokens for this repository: the build (pushes to @BRANCH@) and the deploy jobs (their environments).
SUBS="\"repo:$REPO:ref:refs/heads/@BRANCH@\""
for e in @GHENVS@; do SUBS="$SUBS,\"repo:$REPO:environment:$e\""; done
printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"%s"},"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{"token.actions.githubusercontent.com:aud":"sts.amazonaws.com","token.actions.githubusercontent.com:sub":[%s]}}}]}\n' "$OIDC_ARN" "$SUBS" > "$TMP/gh-trust.json"
DR=pipelinepass-@APP@-deploy
if aws iam get-role --role-name "$DR" >/dev/null 2>&1; then run aws iam update-assume-role-policy --role-name "$DR" --policy-document "file://$TMP/gh-trust.json"
else run aws iam create-role --role-name "$DR" --assume-role-policy-document "file://$TMP/gh-trust.json" --description "PipelinePass: GitHub Actions deploys of @APP@" >/dev/null; fi
run aws iam put-role-policy --role-name "$DR" --policy-name pipelinepass-deploy --policy-document "file://$TMP/policy.json"
ok "Deploy role $DR: only GitHub Actions runs of $REPO can use it, and it can only push @APP@ images and update its services"
PV_AWS_ROLE_ARN="arn:aws:iam::$ACCOUNT:role/$DR"
# Setups from before OIDC had an IAM user with an access key: remove it, so nothing long-lived is left.
DU=pipelinepass-@APP@
if [ "$DRY" = 0 ] && aws iam get-user --user-name "$DU" >/dev/null 2>&1; then
  for k in $(aws iam list-access-keys --user-name "$DU" --query 'AccessKeyMetadata[].AccessKeyId' --output text); do aws iam delete-access-key --user-name "$DU" --access-key-id "$k"; done
  aws iam delete-user-policy --user-name "$DU" --policy-name pipelinepass-deploy 2>/dev/null || true
  if aws iam delete-user --user-name "$DU" 2>/dev/null; then ok "Removed the old deploy user $DU and its access keys (not needed with OIDC)"
  else ok "Removed the access keys of the old deploy user $DU"; todo "Delete the IAM user $DU when you no longer need it (it has no keys left)."; fi
fi
#@end
#@if !oidc
DU=pipelinepass-@APP@
aws iam get-user --user-name "$DU" >/dev/null 2>&1 || run aws iam create-user --user-name "$DU" >/dev/null
run aws iam put-user-policy --user-name "$DU" --policy-name pipelinepass-deploy --policy-document "file://$TMP/policy.json"
if [ "$DRY" = 1 ]; then PV_AWS_ACCESS_KEY_ID=x; PV_AWS_SECRET_ACCESS_KEY=x
else
  # A fresh key on every run: the user exists only for this pipeline, so older keys are removed.
  for k in $(aws iam list-access-keys --user-name "$DU" --query 'AccessKeyMetadata[].AccessKeyId' --output text); do aws iam delete-access-key --user-name "$DU" --access-key-id "$k"; done
  aws iam create-access-key --user-name "$DU" --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text > "$TMP/awskey"
  read -r PV_AWS_ACCESS_KEY_ID PV_AWS_SECRET_ACCESS_KEY < "$TMP/awskey"
fi
ok "Deploy user $DU can push @APP@ images and update its services, nothing else"
#@end
PV_AWS_REGION="$AWS_REGION"; PV_ECR_REGISTRY="$ECR"
PP_REGISTRY="$ECR"; PP_REGISTRY_IMAGE="$ECR/@APP@"
#@end
#@if cloudrun
# ------------------------------------------------------------------ 3. Google Cloud
step "Your Google Cloud project (Cloud Run)"
need gcloud "Install the Google Cloud CLI: https://cloud.google.com/sdk/docs/install, then run: gcloud auth login"
[ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ] || die "Sign in first: gcloud auth login"
ask PP_GCP_PROJECT "Google Cloud project ID" "$(gcloud config get-value project 2>/dev/null || true)"
[ -n "$PP_GCP_PROJECT" ] || die "A project ID is needed."
ask PP_GCP_REGION "Region" "us-central1"
confirm "Set up Cloud Run in the project $PP_GCP_PROJECT ($PP_GCP_REGION)?" || die "Run again with PP_GCP_PROJECT=<project>."
GC=(--project "$PP_GCP_PROJECT" --quiet)
run gcloud services enable run.googleapis.com artifactregistry.googleapis.com iam.googleapis.com "$\{GC[@]}" >/dev/null
ok "Cloud Run and Artifact Registry are on"
if gcloud artifacts repositories describe @APP@ --location "$PP_GCP_REGION" "$\{GC[@]}" >/dev/null 2>&1; then ok "Artifact Registry repository @APP@ exists"
else run gcloud artifacts repositories create @APP@ --repository-format=docker --location "$PP_GCP_REGION" "$\{GC[@]}" >/dev/null && ok "Created the Artifact Registry repository @APP@"; fi
SA="@GCPSA@@$PP_GCP_PROJECT.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA" "$\{GC[@]}" >/dev/null 2>&1 || run gcloud iam service-accounts create @GCPSA@ --display-name "PipelinePass deploys for @APP@" "$\{GC[@]}" >/dev/null
run gcloud projects add-iam-policy-binding "$PP_GCP_PROJECT" --member "serviceAccount:$SA" --role roles/run.admin --condition=None --quiet >/dev/null
run gcloud artifacts repositories add-iam-policy-binding @APP@ --location "$PP_GCP_REGION" --member "serviceAccount:$SA" --role roles/artifactregistry.writer "$\{GC[@]}" >/dev/null
NUM="$(gcloud projects describe "$PP_GCP_PROJECT" --format='value(projectNumber)' 2>/dev/null || true)"
run gcloud iam service-accounts add-iam-policy-binding "$NUM-compute@developer.gserviceaccount.com" --member "serviceAccount:$SA" --role roles/iam.serviceAccountUser "$\{GC[@]}" >/dev/null \
  || todo "Let $SA act as the Cloud Run runtime account: grant it Service Account User on $NUM-compute@developer.gserviceaccount.com (or the account your service runs as)."
ok "Service account @GCPSA@ can deploy @APP@ to Cloud Run"
#@if oidc
# GitHub Actions logs in with OIDC (Workload Identity Federation): a short-lived token from GitHub, traded
# for credentials that expire within the hour. No key exists, so none can leak, and nothing goes through PipelinePass.
run gcloud services enable iamcredentials.googleapis.com sts.googleapis.com "$\{GC[@]}" >/dev/null
POOL=@GCPPOOL@ PROV=@GCPPROV@
gcloud iam workload-identity-pools describe "$POOL" --location global "$\{GC[@]}" >/dev/null 2>&1 \
  || run gcloud iam workload-identity-pools create "$POOL" --location global --display-name "PipelinePass (GitHub Actions)" "$\{GC[@]}" >/dev/null
# Only tokens from this repository, on pushes to @BRANCH@.
COND="assertion.repository == '$REPO' && assertion.ref == 'refs/heads/@BRANCH@'"
MAP="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref"
if gcloud iam workload-identity-pools providers describe "$PROV" --workload-identity-pool "$POOL" --location global "$\{GC[@]}" >/dev/null 2>&1; then
  run gcloud iam workload-identity-pools providers update-oidc "$PROV" --workload-identity-pool "$POOL" --location global --attribute-mapping "$MAP" --attribute-condition "$COND" "$\{GC[@]}" >/dev/null
else
  run gcloud iam workload-identity-pools providers create-oidc "$PROV" --workload-identity-pool "$POOL" --location global \
    --issuer-uri https://token.actions.githubusercontent.com --attribute-mapping "$MAP" --attribute-condition "$COND" \
    --display-name "$(printf 'GitHub %s' "$REPO" | cut -c1-32)" "$\{GC[@]}" >/dev/null
fi
run gcloud iam service-accounts add-iam-policy-binding "$SA" --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/$POOL/attribute.repository/$REPO" "$\{GC[@]}" >/dev/null
ok "Only GitHub Actions runs of $REPO on @BRANCH@ can use @GCPSA@"
PV_GCP_WIF_PROVIDER="projects/$NUM/locations/global/workloadIdentityPools/$POOL/providers/$PROV"; PV_GCP_SERVICE_ACCOUNT="$SA"
# Setups from before OIDC created a key for the account: remove it, so nothing long-lived is left.
if [ "$DRY" = 0 ]; then
  for k in $(gcloud iam service-accounts keys list --iam-account "$SA" --managed-by=user --format='value(name)' "$\{GC[@]}" 2>/dev/null); do
    gcloud iam service-accounts keys delete "$\{k##*/}" --iam-account "$SA" "$\{GC[@]}" >/dev/null 2>&1 && ok "Removed an old key of @GCPSA@ (not needed with OIDC)"
  done
fi
#@end
#@if !oidc
if [ "$DRY" = 1 ]; then PV_GCP_SA_KEY_B64=x
else
  # A fresh key on every run: the account exists only for this pipeline, so older keys are removed.
  for k in $(gcloud iam service-accounts keys list --iam-account "$SA" --managed-by=user --format='value(name)' "$\{GC[@]}" 2>/dev/null); do
    gcloud iam service-accounts keys delete "$\{k##*/}" --iam-account "$SA" "$\{GC[@]}" >/dev/null 2>&1 || true
  done
  gcloud iam service-accounts keys create "$TMP/gcp-key.json" --iam-account "$SA" "$\{GC[@]}" >/dev/null 2>&1 \
    || die "Google Cloud refused to create a key for $SA. If your organization blocks service account keys, use Workload Identity Federation instead."
  PV_GCP_SA_KEY_B64="$(base64 < "$TMP/gcp-key.json" | tr -d '\n')"
  ok "Created a key for @GCPSA@"
fi
#@end
PV_GCP_PROJECT="$PP_GCP_PROJECT"; PV_GCP_REGION="$PP_GCP_REGION"
PP_REGISTRY="$PP_GCP_REGION-docker.pkg.dev"; PP_REGISTRY_IMAGE="$PP_REGISTRY/$PP_GCP_PROJECT/@APP@/@APP@"
#@end
#@if fly
# ------------------------------------------------------------------ 3. Fly.io
step "Fly.io"
FLY="$(command -v flyctl || command -v fly || true)"
[ -n "$FLY" ] || die "Install flyctl: https://fly.io/docs/flyctl/install/, then run: flyctl auth login"
"$FLY" auth whoami >/dev/null 2>&1 || die "Sign in first: flyctl auth login"
ask PP_FLY_ORG "Fly.io organization" "personal"
"$FLY" apps list --json > "$TMP/flyapps" 2>/dev/null || die "flyctl couldn't list your apps."
for app in @NAMES@; do
  if grep -q "\"$app\"" "$TMP/flyapps"; then ok "Fly app $app exists"
  else
    run "$FLY" apps create "$app" --org "$PP_FLY_ORG" >/dev/null || die "Fly.io couldn't create the app $app. App names are global: if it's taken, pick another app name on pipelinepass.com."
    ok "Created the Fly app $app"
  fi
done
ask PP_FLY_REGION "Region for new machines (iad, ord, fra, lhr, syd, ...)" "$(sed -n 's/^primary_region = "\([a-z]*\)".*/\1/p' "$\{PP_FILES_DIR:-.}/fly.toml")"
if [ "$DRY" = 0 ]; then sed "s/^primary_region = \"[a-z]*\"/primary_region = \"$PP_FLY_REGION\"/" fly.toml > "$TMP/fly.toml" && cat "$TMP/fly.toml" > fly.toml; fi
ok "fly.toml starts machines in $PP_FLY_REGION"
if [ "$DRY" = 1 ]; then PV_FLY_API_TOKEN=x
#@if staging
# One token for both apps: a deploy token covers a single app, so this is an organization token.
else PV_FLY_API_TOKEN="$("$FLY" tokens create org --org "$PP_FLY_ORG" --name "pipelinepass @APP@" --expiry 8760h)" || die "Couldn't create a Fly.io token."
#@end
#@if !staging
else PV_FLY_API_TOKEN="$("$FLY" tokens create deploy --app @APP@ --name pipelinepass --expiry 8760h)" || die "Couldn't create a Fly.io deploy token."
#@end
fi
ok "Fly.io token for CI, valid for a year"
#@if gitlab
# GitLab can't mask the token as it is (it has spaces and commas): save it as base64url without padding.
PV_FLY_API_TOKEN_B64="$(printf '%s' "$PV_FLY_API_TOKEN" | base64 | tr -d '\n=' | tr '/+' '_-')"
#@end
PP_REGISTRY=registry.fly.io; PP_REGISTRY_IMAGE=registry.fly.io/@APP@
#@end
#@if render
# ------------------------------------------------------------------ 3. Render
step "Render"
need curl "Install curl."
printf '  Create an API key: https://dashboard.render.com/u/settings#api-keys\n'
secret PP_RENDER_API_KEY "Render API key"
[ -n "$PP_RENDER_API_KEY" ] || die "A Render API key is needed."
printf 'header = "Authorization: Bearer %s"\n' "$PP_RENDER_API_KEY" > "$TMP/render"
for p in @ENVS@; do
  app="$\{p%%:*}"; var="$\{p#*:}RENDER_SERVICE_ID"
  if [ "$DRY" = 1 ]; then printf -v "PV_$var" '%s' srv-dry; would 'look up the Render service %s\n' "$app"; continue; fi
  code="$(curl -sS -K "$TMP/render" -H 'Accept: application/json' -o "$TMP/resp" -w '%{http_code}' "https://api.render.com/v1/services?name=$app&limit=20")"
  case "$code" in 2*) ;; 401|403) die "Render rejected the API key (HTTP $code)." ;; *) die "Render answered HTTP $code." ;; esac
  id="$(grep -o '"id": *"srv-[^"]*"' "$TMP/resp" | head -n 1 | sed 's/.*"\(srv-[^"]*\)"$/\1/' || true)"
  printf -v "PV_$var" '%s' "$id"
  if [ -n "$id" ]; then ok "Render service $app is $id"
  else todo "Create the Render web service $app: dashboard.render.com → New → Web Service → Existing image, port @PORT@. Then run this again to save its ID."; fi
done
todo "If your image is private, give Render a registry credential (Render → Settings → Registry credentials) and pick it on each service."
PV_RENDER_API_KEY="$PP_RENDER_API_KEY"
#@end
#@if ssh
# ------------------------------------------------------------------ 3. VM
step "Your VM"
need ssh "Install an OpenSSH client."
need ssh-keygen "Install an OpenSSH client."
for p in @ENVS@; do
  var="$\{p#*:}SSH_TARGET"
  ask "PP_$var" "SSH login for $\{p%%:*} (user@host)"
  t="PP_$var"; t="$\{!t}"
  case "$t" in ?*@?*) ;; *) die "Give the VM as user@host, like deploy@203.0.113.10." ;; esac
  printf -v "PV_$var" '%s' "$t"
done
KEY="$TMP/deploy_key"
ssh-keygen -q -t ed25519 -N "" -C "pipelinepass-@APP@" -f "$KEY"
: > "$TMP/known_hosts"
for p in @ENVS@; do
  v="PV_$\{p#*:}SSH_TARGET"; t="$\{!v}"
  if [ "$DRY" = 1 ]; then would 'add a deploy key to %s and check Docker there\n' "$t"; continue; fi
  # Your own SSH login (and your known_hosts) is used once, to install the deploy key. Older PipelinePass keys for @APP@ are replaced.
  ssh -o ConnectTimeout=15 "$t" 'umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; { grep -v " pipelinepass-@APP@$" ~/.ssh/authorized_keys || true; cat; } > ~/.ssh/authorized_keys.pp && mv ~/.ssh/authorized_keys.pp ~/.ssh/authorized_keys' < "$KEY.pub" \
    || die "Couldn't sign in to $t with your own SSH login. Check that ssh $t works."
  ok "Deploy key added for $t"
  # Right after your verified login, the deploy key's first connection records the host key that CI pins.
  : > "$TMP/kh"
  ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile="$TMP/kh" -o StrictHostKeyChecking=accept-new "$t" true \
    || die "The deploy key doesn't work on $t (is public key login allowed?)."
  cat "$TMP/kh" >> "$TMP/known_hosts"
  if ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile="$TMP/kh" "$t" 'docker info >/dev/null 2>&1 && docker compose version >/dev/null 2>&1'; then ok "Docker and Compose work on $t"
  else todo "Install Docker with Compose on $t and let its user run docker: curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker \$USER"; fi
done
PV_SSH_KEY_B64="$(base64 < "$KEY" | tr -d '\n')"
PV_SSH_KNOWN_HOSTS_B64="$(base64 < "$TMP/known_hosts" | tr -d '\n')"
#@if ingress
for h in @HOSTS@; do todo "Point $h at its VM with an A record, and open ports 80 and 443. Caddy gets the HTTPS certificate on the first deploy."; done
#@end
#@if !ingress
todo "Open port 80 on the VM: the app answers on http://<your VM>/."
#@end
#@end
# ------------------------------------------------------------------ 4. CI
step "Connecting @CINAME@"
#@if github
ok "Repository $REPO"
DEF="$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null || true)"
if [ -n "$DEF" ] && [ "$DEF" != "@BRANCH@" ]; then todo "Your default branch is $DEF but the pipeline deploys from @BRANCH@. Rename it, or change the branch on pipelinepass.com."; else ok "Deploys run on pushes to @BRANCH@"; fi
ghsecret() { if [ "$DRY" = 1 ]; then would 'set secret %s\n' "$1"; PP_SIM=1; else printf '%s' "$2" | gh secret set "$1" >/dev/null; fi; ok "Secret $1 saved"; }
ghvar() { run gh variable set "$1" --body "$2" >/dev/null; ok "Variable $1 = $2"; }
#@if generic
ghvar REGISTRY "$PP_REGISTRY"
ghvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE"
ghsecret REGISTRY_USER "$PP_REGISTRY_USER"
ghsecret REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD"
#@end
#@if builtin
ok "Images go to ghcr.io with the built-in GITHUB_TOKEN, nothing to add"
#@end
#@if helm
ghsecret KUBECONFIG_B64 "$(base64 < "$KCFG" | tr -d '\n')"
#@end
#@if platform
for k in @PSECRETS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then ghsecret "$k" "$\{!v}"; fi; done
for k in @PVARS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then ghvar "$k" "$\{!v}"; fi; done
#@end
#@if oidc
for k in @OLDSECRETS@; do
  if [ "$DRY" = 0 ] && gh secret list --json name -q '.[].name' 2>/dev/null | grep -x "$k" >/dev/null; then gh secret delete "$k" >/dev/null && ok "Removed the old secret $k (not needed with OIDC)"; fi
done
REVIEW=""
#@end
#@if staging
# Production approval: add you as a required reviewer. Whether it worked is checked further down.
REVIEW_ERR=""
if [ "$DRY" = 1 ]; then would 'require your approval on the production environment\n'
else
  UID_="$(gh api user -q .id)"
  if REVIEW_ERR="$(printf '{"reviewers":[{"type":"User","id":%s}]}' "$UID_" | gh api -X PUT "repos/$REPO/environments/production" --input - 2>&1 >/dev/null)"; then
#@if oidc
    REVIEW=",\"reviewers\":[{\"type\":\"User\",\"id\":$UID_}]"
#@end
    :
  fi
fi
#@end
#@if oidc
# The cloud trusts the deploy jobs by environment name, so only @BRANCH@ may deploy to those environments.
for e in @GHENVS@; do
  if [ "$DRY" = 1 ]; then would 'let only @BRANCH@ deploy to the %s environment\n' "$e"; continue; fi
  R=""; [ "$e" = production ] && R="$REVIEW"
  if printf '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}%s}' "$R" | gh api -X PUT "repos/$REPO/environments/$e" --input - >/dev/null 2>&1 \
    && { gh api "repos/$REPO/environments/$e/deployment-branch-policies" -q '.branch_policies[].name' 2>/dev/null | grep -x '@BRANCH@' >/dev/null \
      || gh api -X POST "repos/$REPO/environments/$e/deployment-branch-policies" -f name='@BRANCH@' -f type=branch >/dev/null 2>&1; }; then
    ok "Only @BRANCH@ can deploy to the $e environment"
  else todo "Limit the $e environment to the @BRANCH@ branch: Settings → Environments → $e → Deployment branches (private repositories need GitHub Pro or Team). Until then, a workflow pushed to another branch of your repository could deploy."; fi
done
#@end
#@if staging
# You chose approval before production. Read the rule back from GitHub: setup only says so once it is really there.
# If it isn't, production stays blocked (the workflow's production job checks the same rule and stops) until you
# add a reviewer, or explicitly agree to deploy production without approval.
if [ "$DRY" = 1 ]; then would 'check on GitHub that production requires approval, and stop production if it does not\n'
else
  n="$(gh api "repos/$REPO/environments/production" --jq '[.protection_rules[]? | select(.type == "required_reviewers")] | length' 2>/dev/null || true)"
  if [ "$\{n:-0}" -gt 0 ] 2>/dev/null; then
    ok "Production waits for your approval after staging (checked on GitHub)"
    if gh variable list --json name -q '.[].name' 2>/dev/null | grep -x PRODUCTION_WITHOUT_APPROVAL >/dev/null; then
      gh variable delete PRODUCTION_WITHOUT_APPROVAL >/dev/null && ok "Removed PRODUCTION_WITHOUT_APPROVAL: approval is in place"
    fi
  else
    PROD_BLOCKED=1
    printf '\n  %s✗ Production approval could not be turned on.%s\n' "$R" "$N"
    printf '    GitHub did not accept a required reviewer for the production environment.\n'
    [ -n "$REVIEW_ERR" ] && printf '    GitHub said: %s\n' "$(printf '%s' "$REVIEW_ERR" | tr '\n' ' ' | cut -c1-300)"
    printf '    Required reviewers need a public repository, or GitHub Pro, Team or Enterprise for a private one.\n'
    printf '    Staging is set up as normal. Production is blocked: its job stops before deploying until this is fixed.\n\n'
    a="$\{PP_PRODUCTION_WITHOUT_APPROVAL:-}"
    if [ -z "$a" ]; then
      printf '  To deploy production right after staging %swithout anyone approving%s, type: deploy without approval\n' "$B" "$N" >&2
      printf '  Anything else keeps production blocked: ' >&2
      IFS= read -r a <"$TTY" || true
    fi
    if [ "$a" = "deploy without approval" ] || [ "$a" = 1 ]; then
      gh variable set PRODUCTION_WITHOUT_APPROVAL --body true >/dev/null
      warn "Production will deploy right after staging, without approval, as you chose. Delete the repository variable PRODUCTION_WITHOUT_APPROVAL to block it again."
    else
      if gh variable list --json name -q '.[].name' 2>/dev/null | grep -x PRODUCTION_WITHOUT_APPROVAL >/dev/null; then gh variable delete PRODUCTION_WITHOUT_APPROVAL >/dev/null; fi
      todo "Production is blocked until it requires approval: add yourself under Settings → Environments → production → Required reviewers, then re-run the production job. Or run this again and type \"deploy without approval\" to deploy production without it."
    fi
  fi
fi
#@end
#@end
#@if gitlab
case "$GL_PROJECT" in *'"web_url":"https://gitlab.com/'*) ok "GitLab.com runners can build images, nothing to change" ;;
  *) todo "Self-hosted GitLab: the runner must allow Docker-in-Docker (privileged = true under [runners.docker] in config.toml)." ;; esac
glvar() {  # glvar KEY VALUE [flags]: replaces the variable, value goes through stdin
  local k="$1" v="$2"; shift 2
  if [ "$DRY" = 1 ]; then would 'set CI/CD variable %s\n' "$k"; return; fi
  glab variable delete "$k" >/dev/null 2>&1 || true
  printf '%s' "$v" > "$TMP/val"
  glab variable set "$k" "$@" < "$TMP/val" >/dev/null 2>&1 || {
    [ "$\{1:-}" = "--masked" ] && shift && glab variable set "$k" "$@" < "$TMP/val" >/dev/null && warn "$k couldn't be masked (too short or has special characters), saved unmasked" && return
    die "Couldn't save the CI/CD variable $k. You need the Maintainer role."; }
  ok "CI/CD variable $k saved"
}
#@if builtin
run glab api --method PUT projects/:fullpath -f container_registry_access_level=enabled >/dev/null
ok "Container registry is switched on"
#@end
#@if generic
glvar REGISTRY "$PP_REGISTRY"
glvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE"
glvar REGISTRY_USER "$PP_REGISTRY_USER"
glvar REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD" --masked
#@end
#@if helm
glvar KUBECONFIG "$(cat "$KCFG")" --type file
#@end
#@if platform
for k in @PSECRETS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then glvar "$k" "$\{!v}" --masked; fi; done
#@if fly
# Setups before FLY_API_TOKEN_B64 saved the token unmasked: remove it.
if [ "$DRY" = 0 ] && glab variable get FLY_API_TOKEN >/dev/null 2>&1; then glab variable delete FLY_API_TOKEN >/dev/null && ok "Removed the old unmasked FLY_API_TOKEN variable"; fi
#@end
for k in @PVARS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then glvar "$k" "$\{!v}"; fi; done
#@end
#@if staging
ok "Production is a manual job: press ▶ on deploy_production after checking staging"
#@end
#@end
#@if bitbucket
REMOTE="$(git remote get-url origin 2>/dev/null || true)"
PP_BB_REPO="$\{PP_BB_REPO:-$(printf '%s' "$REMOTE" | sed -n 's#.*bitbucket.org[:/]\([^/]*/[^/]*\)$#\1#p' | sed 's/\.git$//')}"
ask PP_BB_REPO "Bitbucket workspace/repository (like acme/my-app)"
case "$PP_BB_REPO" in */*) ok "Repository $PP_BB_REPO" ;; *) die "Give the repository as workspace/repository." ;; esac
printf '  Create an API token with Pipelines and Repository write scopes: https://id.atlassian.com/manage-profile/security/api-tokens\n'
ask PP_BB_USER "Your Atlassian account email (or Bitbucket username for an app password)"
secret PP_BB_TOKEN "API token (or app password)"
printf 'user = "%s:%s"\n' "$PP_BB_USER" "$PP_BB_TOKEN" > "$TMP/curlrc"
BBR="https://api.bitbucket.org/2.0/repositories/$PP_BB_REPO"
bb() { curl -sS -K "$TMP/curlrc" -H 'Content-Type: application/json' -o "$TMP/resp" -w '%{http_code}' "$@"; }
bbvar() {  # bbvar KEY VALUE secured(true|false)
  if [ "$DRY" = 1 ]; then would 'set repository variable %s\n' "$1"; return; fi
  printf '{"key":"%s","value":"%s","secured":%s}' "$1" "$(jesc "$2")" "$3" > "$TMP/body"
  local code; code="$(bb -X POST "$BBR/pipelines_config/variables/" -d @"$TMP/body")"
  if [ "$code" = 409 ] || grep -q 'already exists' "$TMP/resp" 2>/dev/null; then
    bb "$BBR/pipelines_config/variables/?pagelen=100" >/dev/null
    local uuid; uuid="$(python3 -c 'import json,sys; print(next((v["uuid"] for v in json.load(open(sys.argv[1]))["values"] if v["key"]==sys.argv[2]), ""))' "$TMP/resp" "$1" 2>/dev/null || true)"
    [ -n "$uuid" ] && code="$(bb -X PUT "$BBR/pipelines_config/variables/$uuid" -d @"$TMP/body")"
  fi
  case "$code" in 2*) ok "Repository variable $1 saved" ;; *) die "Bitbucket refused to save $1 (HTTP $code). Check the token's scopes." ;; esac
}
if [ "$DRY" = 1 ]; then would 'enable Pipelines\n'
else
  code="$(bb -X PUT "$BBR/pipelines_config" -d '{"enabled":true}')"
  case "$code" in 2*) ok "Pipelines are enabled" ;; 401|403) die "Bitbucket rejected the token (HTTP $code)." ;; *) die "Couldn't enable Pipelines (HTTP $code)." ;; esac
fi
#@if generic
bbvar REGISTRY "$PP_REGISTRY" false
bbvar REGISTRY_IMAGE "$PP_REGISTRY_IMAGE" false
bbvar REGISTRY_USER "$PP_REGISTRY_USER" false
bbvar REGISTRY_PASSWORD "$PP_REGISTRY_PASSWORD" true
#@end
#@if helm
bbvar KUBECONFIG_B64 "$(base64 < "$KCFG" | tr -d '\n')" true
#@end
#@if platform
for k in @PSECRETS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then bbvar "$k" "$\{!v}" true; fi; done
for k in @PVARS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then bbvar "$k" "$\{!v}" false; fi; done
#@end
#@if staging
ok "Production is a manual step: press Deploy after checking staging"
#@end
#@end
#@if jenkins
need curl "Install curl."
need java "The Jenkins CLI needs Java 17+ on this computer."
ask PP_JENKINS_URL "Jenkins address (like https://jenkins.example.com)"
PP_JENKINS_URL="$\{PP_JENKINS_URL%/}"
ask PP_JENKINS_USER "Your Jenkins username"
printf '  Make an API token in Jenkins: your name (top right) → Security → API Token → Add new token\n'
secret PP_JENKINS_TOKEN "Jenkins API token"
printf '%s:%s' "$PP_JENKINS_USER" "$PP_JENKINS_TOKEN" > "$TMP/auth"
curl -fsSL "$PP_JENKINS_URL/jnlpJars/jenkins-cli.jar" -o "$TMP/cli.jar" || die "Couldn't reach $PP_JENKINS_URL from this computer."
jcli() { java -jar "$TMP/cli.jar" -s "$PP_JENKINS_URL" -auth @"$TMP/auth" "$@"; }
jcli who-am-i >/dev/null 2>&1 || die "Jenkins didn't accept that username and token."
ok "Connected to $PP_JENKINS_URL"
xesc() { local s="$1"; s="$\{s//&/&amp;}"; s="$\{s//</&lt;}"; s="$\{s//>/&gt;}"; s="$\{s//\"/&quot;}"; printf '%s' "$s"; }
jcred() {  # jcred ID FILE: creates or updates a global credential
  if [ "$DRY" = 1 ]; then would 'save credential %s\n' "$1"; return; fi
  jcli create-credentials-by-xml system::system::jenkins _ < "$2" >/dev/null 2>&1 \
    || jcli update-credentials-by-xml system::system::jenkins _ "$1" < "$2" >/dev/null 2>&1 \
    || die "Couldn't save the credential $1. Your Jenkins user needs Credentials/Create rights."
  ok "Credential $1 saved"
}
#@if generic
cat > "$TMP/reg.xml" <<EOF
<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>registry-creds</id>
  <description>PipelinePass: push to $(xesc "$PP_REGISTRY")</description>
  <username>$(xesc "$PP_REGISTRY_USER")</username>
  <password>$(xesc "$PP_REGISTRY_PASSWORD")</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
EOF
jcred registry-creds "$TMP/reg.xml"
#@end
#@if helm
cat > "$TMP/kube.xml" <<EOF
<org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>kubeconfig</id>
  <description>PipelinePass: deploy account for @NSS@</description>
  <fileName>kubeconfig</fileName>
  <secretBytes>$(base64 < "$KCFG" | tr -d '\n')</secretBytes>
</org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl>
EOF
jcred kubeconfig "$TMP/kube.xml"
#@end
#@if ecs
cat > "$TMP/aws.xml" <<EOF
<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>aws-deploy</id>
  <description>PipelinePass: AWS deploy user for @APP@</description>
  <username>$(xesc "$PV_AWS_ACCESS_KEY_ID")</username>
  <password>$(xesc "$PV_AWS_SECRET_ACCESS_KEY")</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
EOF
jcred aws-deploy "$TMP/aws.xml"
#@end
#@if platform&!ecs
v="PV_@JSECRET@"
cat > "$TMP/str.xml" <<EOF
<org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>@JCRED@</id>
  <description>PipelinePass: @JSECRET@ for @APP@</description>
  <secret>$(xesc "$\{!v}")</secret>
</org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
EOF
jcred @JCRED@ "$TMP/str.xml"
#@end
jset() {  # jset KEY VALUE: sets KEY = '...' in the Jenkinsfile's environment block
  if [ "$DRY" = 1 ]; then would 'set %s in Jenkinsfile\n' "$1"; return; fi
  pp_track Jenkinsfile
  sed "s#^\(    $1 *= \)'[^']*'#\1'$2'#" Jenkinsfile > "$TMP/Jenkinsfile" && cat "$TMP/Jenkinsfile" > Jenkinsfile
  pp_written Jenkinsfile
}
jset REGISTRY "$PP_REGISTRY"
jset IMAGE "$PP_REGISTRY_IMAGE"
#@if platform
for k in @JVARS@; do v="PV_$k"; if [ -n "$\{!v:-}" ]; then jset "$k" "$\{!v}"; fi; done
#@end
ok "Jenkinsfile pushes to $PP_REGISTRY_IMAGE"
PP_GIT_URL="$\{PP_GIT_URL:-$(git remote get-url origin 2>/dev/null || true)}"
ask PP_GIT_URL "Git URL Jenkins should clone"
[ -n "$PP_GIT_URL" ] || die "Jenkins needs the repository's git URL."
GIT_URL="$PP_GIT_URL"
ask PP_JENKINS_GIT_CRED "Jenkins credential ID for cloning (leave empty for a public repo)" ""
cat > "$TMP/job.xml" <<EOF
<org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject plugin="workflow-multibranch">
  <description>@APP@, set up by PipelinePass</description>
  <sources class="jenkins.branch.MultiBranchProject\$BranchSourceList">
    <data>
      <jenkins.branch.BranchSource>
        <source class="jenkins.plugins.git.GitSCMSource">
          <id>pipelinepass-@APP@</id>
          <remote>$(xesc "$GIT_URL")</remote>
          <credentialsId>$(xesc "$PP_JENKINS_GIT_CRED")</credentialsId>
          <traits><jenkins.plugins.git.traits.BranchDiscoveryTrait/></traits>
        </source>
      </jenkins.branch.BranchSource>
    </data>
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </sources>
  <factory class="org.jenkinsci.plugins.workflow.multibranch.WorkflowBranchProjectFactory">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
    <@SP@>Jenkinsfile</@SP@>
  </factory>
</org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject>
EOF
if [ "$DRY" = 1 ]; then would 'create the Multibranch Pipeline job @APP@\n'
elif jcli get-job "@APP@" >/dev/null 2>&1; then jcli update-job "@APP@" < "$TMP/job.xml" >/dev/null && ok "Updated the Multibranch Pipeline job @APP@"
else jcli create-job "@APP@" < "$TMP/job.xml" >/dev/null && ok "Created the Multibranch Pipeline job @APP@"; fi
todo "Check that the Jenkins agent has Docker@JKHELM@ (docker version@JKHELMCMD@ in a test job)."
#@end

# ------------------------------------------------------------------ 5. ship it
FILES=(@FILES@)
# What goes in the commit: PipelinePass's files, a package-lock.json it may have created, and of requirements.txt
# only the line it adds. The commit is built in a separate index, so your working files and anything you have
# staged stay exactly as they are, and a change of yours in requirements.txt is never committed for you.
# A dependency file the build needs but git doesn't have (package-lock.json, requirements.txt) is yours unless this
# run created it: it goes in only if you say so, and one git ignores is reported, since CI can't build without it.
PP_PATHS=(); PP_REQ=0; PP_ASKDEP=()
PP_DEP=""
#@if node
PP_DEP=@PMLOCK@
#@end
#@if python
PP_DEP=requirements.txt
[ ! -f requirements.txt ] && [ -f pyproject.toml ] && PP_DEP=pyproject.toml
#@end
if git rev-parse --git-dir >/dev/null 2>&1; then
  PP_CAND=("$\{FILES[@]}")
  if [ -n "$PP_DEP" ] && [ -f "$PP_DEP" ] && ! git cat-file -e "HEAD:$PP_DEP" 2>/dev/null && ! git ls-files --error-unmatch -- "$PP_DEP" >/dev/null 2>&1; then
    if git check-ignore -q -- "$PP_DEP"; then todo "$PP_DEP is ignored by git (see .gitignore), so CI won't have it and the build fails. Take it out of .gitignore and commit it."
    elif [ "$PP_DEP" = package-lock.json ] && [ "$PP_MADE_LOCK" = 1 ]; then PP_CAND+=(package-lock.json)
    elif [ "$DRY" = 1 ]; then would "ask whether to include your $PP_DEP in the commit: it isn't in git yet, and CI needs it\n"
    else PP_ASKDEP+=("$PP_DEP"); fi
  fi
fi
if [ "$DRY" = 0 ] && git rev-parse --git-dir >/dev/null 2>&1; then
  for f in "$\{PP_CAND[@]}"; do
    { [ -e "$f" ] || [ -L "$f" ]; } && ! git check-ignore -q -- "$f" && [ -n "$(git status --porcelain -- "$f")" ] && PP_PATHS+=("$f")
  done
#@if pyserver
  if grep -qi '^@PYSERVER@' requirements.txt 2>/dev/null && git cat-file -e HEAD:requirements.txt 2>/dev/null; then
    grep -qi '^@PYSERVER@' < <(git show HEAD:requirements.txt) || PP_REQ=1
  fi
#@end
fi
pp_commit() {
  local idx="$TMP/index" old p blob mode had_head=0
  old="$(git rev-parse -q --verify HEAD || true)"; [ -n "$old" ] && had_head=1
  if [ "$had_head" = 1 ]; then GIT_INDEX_FILE="$idx" git read-tree HEAD; else GIT_INDEX_FILE="$idx" git read-tree --empty; fi
  [ "$\{#PP_PATHS[@]}" -eq 0 ] || GIT_INDEX_FILE="$idx" git add -A -- "$\{PP_PATHS[@]}"
#@if pyserver
  if [ "$PP_REQ" = 1 ]; then
    mode="$(git ls-tree HEAD -- requirements.txt | cut -d' ' -f1)"
    blob="$({ git show HEAD:requirements.txt; printf '\n%s\n' '@PYSERVER@'; } | git hash-object -w --stdin)"
    GIT_INDEX_FILE="$idx" git update-index --cacheinfo "$mode,$blob,requirements.txt"
  fi
#@end
  if [ "$PP_REQ" = 2 ]; then GIT_INDEX_FILE="$idx" git add -- requirements.txt; fi
  GIT_INDEX_FILE="$idx" git commit -q -m "Add PipelinePass pipeline" || return 1
  # Your index: a path you hadn't staged anything for now matches the new commit; one you had keeps what you staged.
  for p in $\{PP_PATHS[@]+"$\{PP_PATHS[@]}"} $([ "$PP_REQ" != 0 ] && echo requirements.txt); do
    if [ "$(git ls-files -s -- "$p" | awk '{print $1, $2}')" = "$([ "$had_head" = 1 ] && git ls-tree "$old" -- "$p" | awk '{print $1, $3}')" ]; then git reset -q -- "$p" 2>/dev/null || git rm -q --cached -- "$p"
    else
#@if pyserver
      if [ "$p" = requirements.txt ] && ! grep -qi '^@PYSERVER@' < <(git show ":requirements.txt"); then
        blob="$({ git show ":requirements.txt"; printf '\n%s\n' '@PYSERVER@'; } | git hash-object -w --stdin)"
        git update-index --cacheinfo "$(git ls-files -s -- requirements.txt | cut -d' ' -f1),$blob,requirements.txt"
      fi
#@end
      ok "What you had staged in $p is still staged"
    fi
  done
}
step "First push"
if [ "$DRY" = 1 ]; then would 'offer to commit and push the PipelinePass files (only those)\n'
elif ! git rev-parse --git-dir >/dev/null 2>&1; then todo "This folder isn't a git repository yet. Commit the files and push to @BRANCH@."
elif [ "$\{#PP_PATHS[@]}" -eq 0 ] && [ "$PP_REQ" = 0 ] && [ "$\{#PP_ASKDEP[@]}" -eq 0 ]; then ok "Files are already committed"
else
  for f in $\{PP_ASKDEP[@]+"$\{PP_ASKDEP[@]}"}; do
    if confirm "Your $f isn't in git yet, and CI needs it to build. Include it, as it is, in this commit?"; then
      if [ "$f" = requirements.txt ]; then PP_REQ=2; else PP_PATHS+=("$f"); fi
    else todo "Commit $f yourself (git add $f): CI can't build without it."; fi
  done
  BR="$(git symbolic-ref --short -q HEAD || git rev-parse --abbrev-ref HEAD)"
  git rev-parse -q --verify HEAD >/dev/null || warn "This repository has no commits yet, so your own code isn't in git: only the files listed below go in this first commit. Commit your app as well, or the first pipeline has nothing to build."
  AHEAD="$(git rev-list --count HEAD --not --remotes 2>/dev/null || echo 0)"
  OTHER="$({ git diff --cached --name-only; git diff --name-only; git ls-files --others --exclude-standard; } 2>/dev/null | grep -vxF -f <(printf '%s\n' $\{PP_PATHS[@]+"$\{PP_PATHS[@]}"} requirements.txt) | sort -u || true)"
  printf '  The commit holds these, and nothing else:\n'
  for f in $\{PP_PATHS[@]+"$\{PP_PATHS[@]}"}; do printf '    %s\n' "$f"; done
#@if pyserver
  [ "$PP_REQ" = 1 ] && printf '    requirements.txt (only the @PYSERVER@ line)\n'
#@end
  [ "$PP_REQ" = 2 ] && printf '    requirements.txt (yours, as it is: you agreed to include it)\n'
  [ -n "$OTHER" ] && ok "Your other changes, staged or not, stay as they are and won't be part of this commit"
  [ "$\{AHEAD:-0}" -gt 0 ] && warn "$BR has $AHEAD earlier commit(s) that aren't on origin yet: pushing sends them too"
  if confirm "Commit these and push $BR now? This starts your first pipeline$([ "$PROD_BLOCKED" = 1 ] && printf ' (staging deploys, production stays blocked)')."; then
    if ! pp_commit; then todo "The commit didn't go through (see above), so nothing was committed or pushed. Fix that, then run ./pipelinepass-up.sh again."
    else
      ok "Committed only the files listed"
      if git push -u origin HEAD; then ok "Pushed $BR"
        [ "$BR" = "@BRANCH@" ] || todo "You pushed $BR. Deploys only run from @BRANCH@: merge it there when you're ready."
      else todo "The push failed (see above), so no pipeline ran. Your commit is safe locally: once you can push to origin, run git push -u origin $BR"; fi
    fi
  else todo "Commit the files and push to @BRANCH@ when you're ready."; fi
fi

#@if ecs
for u in $\{URLS[@]+"$\{URLS[@]}"}; do ok "After the first deploy: $u"; done
#@end
printf '\n'
if [ "$DRY" = 1 ]; then
  printf '%sDry run: the lines with · are what it would do. Nothing was changed.%s\n' "$B" "$N"
elif [ "$\{#LEFT[@]}" -eq 0 ]; then
  printf '%s%s✓ All set.%s Every push to @BRANCH@ now tests, builds@SHIPS@.\n' "$B" "$G" "$N"
else
  printf '%sAlmost there. Left for you:%s\n' "$B" "$N"
  i=1; for t in "$\{LEFT[@]}"; do printf '  %d. %s\n' "$i" "$t"; i=$((i+1)); done
fi
`; // end UP_TPL
  function upScript(c, names) {
    const helm = c.deploy === 'helm', nss = helm ? targets(c).map(t => t.ns) : [], T = targets(c);
    const f = { helm, staging: deploys(c) && c.envs === 'staging', ingress: c.ingress, hpa: c.hpa, builtin: c.registry === 'builtin', generic: c.registry === 'generic',
      pyserver: c.lang === 'python' && /^(gunicorn|uvicorn)\b/.test(c.start), platform: deploys(c) && !helm, oidc: oidc(c), gradle: c.lang === 'java' && c.fw === 'gradle', testsvc: testSvcs(c).length > 0,
      npmlock: c.lang === 'node' && pmName(c) === 'npm', ownlock: c.lang === 'node' && pmName(c) !== 'npm' };
    f[c.ci] = true; f[c.lang] = true; f[c.deploy] = true;
    const n = needs(c);
    const out = [], stack = [];
    UP_TPL.replace(/\$\\\{/g, '${').replace(/\\`/g, '`').split('\n').forEach(line => {
      const m = line.match(/^#@if (.+)$/);
      if (m) { stack.push(m[1].split('&').every(x => x[0] === '!' ? !f[x.slice(1)] : !!f[x])); return; }
      if (line === '#@end') { stack.pop(); return; }
      if (stack.every(Boolean)) out.push(line);
    });
    const sub = { PM: pmName(c), PMLOCK: pmLock(c),
      APP: c.app, BRANCH: c.branch, PORT: String(c.port), START: c.start, PYSERVER: (c.start.match(/^(gunicorn|uvicorn)\b/) || [''])[0], CIFILE: CIS[c.ci].file, NS: c.ns, NSS: nss.join(' '),
      HOSTS: c.ingress ? T.map(t => t.host).join(' ') : '',
      CINAME: { gitlab: 'GitLab', github: 'GitHub', jenkins: 'Jenkins', bitbucket: 'Bitbucket' }[c.ci], PLATNAME: PLATNAME[c.deploy] ? ' and ' + PLATNAME[c.deploy] : '',
      LABEL: [CIS[c.ci].label, fwLabel(c), deploys(c) ? (helm ? 'Kubernetes' : DEPLOYS[c.deploy].head) + (f.staging ? ', staging then production' : '') : 'image only'].join(' · '),
      JKHELM: helm ? ' and Helm 3' : '', JKHELMCMD: helm ? '; helm version' : '',
      SHIPS: deploys(c) ? ' and deploys' : ' and pushes the image',
      NAMES: T.map(t => t.name).join(' '), GHENVS: T.map(t => t.env).join(' '), OLDSECRETS: oidc(c) ? NEEDS[c.deploy].s.join(' ') : '', GCPPOOL: gcpPool, GCPPROV: gcpProvider(c), ENVS: T.map(t => t.name + ':' + t.v).join(' '),
      PSECRETS: n.s.join(' '), PVARS: n.v.join(' '), JVARS: n.v.filter(x => x !== 'ECR_REGISTRY').join(' '),
      JSECRET: n.s[0] || '', JCRED: { cloudrun: 'gcp-deploy-key', fly: 'fly-api-token', render: 'render-api-key', ssh: 'ssh-deploy-key' }[c.deploy] || '',
      GCPSA: gcpSa(c), TESTSVCS: svcList(c), TESTONE: testSvcs(c).length > 1 ? 'them' : 'it',
      SP: 'script' + 'Path',
      FILES: names.map(n => "'" + n + "'").join(' ')
    };
    return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/@([A-Z]+)@/g, (m, k) => k in sub ? sub[k] : m);
  }

  const PLATNAME = { helm: 'your cluster', ecs: 'your AWS account', cloudrun: 'your Google Cloud project', fly: 'Fly.io', render: 'Render', ssh: 'your VM' };
  // One paste: writes every file, then offers to run the setup helper.
  // The one-line installer. Files go to a temporary folder first and are compared with the project:
  // new files are added, identical ones left alone, and files that differ are only replaced after you say so
  // (yours are saved, and .pipelinepass-backup/<time>/undo.sh puts the files back). Without a terminal to ask,
  // it changes nothing unless PP_EXISTING=replace or PP_EXISTING=keep says what to do.
  const UNDO = [
    '#!/usr/bin/env bash',
    '# Undoes one PipelinePass install: restores the files it replaced and removes the files it added.',
    '# A file you changed after PipelinePass wrote it is left alone (and listed), so your later work is never lost.',
    '# This puts files back only. It does not undo a commit or push, or settings made in your CI or cloud.',
    '#   bash undo.sh             undo',
    '#   bash undo.sh --dry-run   only show what it would do',
    'set -euo pipefail',
    'D="$(cd "$(dirname "$0")" && pwd)"; cd "$D/../.."',
    'DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1',
    'do_() { if [ "$DRY" = 1 ]; then echo "  would $*"; else "$@"; fi; }',
    'kept=0',
    '# An install that was interrupted wrote only some files: the others are still yours, untouched.',
    'while read -r kind f; do',
    '  if [ -e "$f" ] || [ -L "$f" ]; then',
    '    if [ "$kind" != new ] && { [ -L "$f" ] || [ -L "$D/files/$f" ]; } && [ "$(readlink "$f")" = "$(readlink "$D/files/$f")" ]; then continue; fi',
    '    if [ "$kind" != new ] && [ ! -L "$f" ] && [ ! -L "$D/files/$f" ] && cmp -s "$f" "$D/files/$f"; then continue; fi',
    '    if [ ! -e "$D/written/$f" ] || ! cmp -s "$f" "$D/written/$f"; then echo "  kept $f: it changed after PipelinePass wrote it"; kept=1; continue; fi',
    '    do_ rm -f "$f"',
    '  elif [ "$kind" = new ]; then continue',
    '  fi',
    '  if [ "$kind" != new ]; then do_ mkdir -p "$(dirname "$f")"; do_ cp -P -p "$D/files/$f" "$f"; echo "  restored $f"',
    '  else echo "  removed $f"; [ "$DRY" = 1 ] || rmdir -p "$(dirname "$f")" 2>/dev/null || true; fi',
    'done < <(sort -r "$D/manifest")',
    'if [ "$DRY" = 1 ]; then echo "Dry run: nothing was changed."',
    'elif [ "$kept" = 1 ]; then echo "Undone, except the files listed as kept. Their earlier versions are in $D/files/."',
    'else echo "Undone. Your files are as they were before PipelinePass."; fi',
    '[ "$DRY" = 1 ] || rm -f "$D/incomplete"',
    '[ "$DRY" = 1 ] || echo "Only files were undone: commits, pushes, CI settings and cloud resources are unchanged."'
  ];
  function install(g) {
    const names = Object.keys(g.files), plat = PLATNAME[g.config.deploy] ? ' and ' + PLATNAME[g.config.deploy] : '';
    // Folders PipelinePass's files fill entirely: anything else of yours in them would ship with it (Helm
    // deploys every template in a chart), so it counts as a conflict and is moved aside only if you agree.
    const owned = names.some(n => n.startsWith('chart/')) ? ['chart'] : [];
    const lines = ['#!/usr/bin/env bash', '# PipelinePass setup for ' + g.config.app + ' - run from your repository root',
      '#   ... | bash                    adds the files below. If any already exist and differ, it shows them and asks',
      '#                                 first: replace them (yours are saved, and one command undoes it), keep yours,',
      '#                                 or stop. Then it asks before it runs the setup helper.',
      '#   ... | bash -s -- --dry-run    changes nothing: shows which files it would add or replace, then the',
      '#                                 setup helper\'s own dry run of everything it would set up',
      '# Without a terminal it never replaces a file unless PP_EXISTING=replace (or PP_EXISTING=keep) is set.',
      'set -euo pipefail',
      'PP_DRY=0; [ "${1:-}" = "--dry-run" ] && PP_DRY=1',
      'PP_FILES=(' + names.map(n => "'" + n + "'").join(' ') + ')',
      '# Everything is written to a temporary folder first, deleted at the end.',
      'OUT="$(mktemp -d)"; trap \'rm -rf "$OUT"\' EXIT',
      '[ "$PP_DRY" = 1 ] && echo "PipelinePass dry run: nothing in this folder will change."',
      ''];
    Object.entries(g.files).forEach(([p, body]) => {
      if (p.includes('/')) lines.push("mkdir -p \"$OUT/" + p.slice(0, p.lastIndexOf('/')) + '"');
      lines.push("cat > \"$OUT/" + p + "\" <<'KG_EOF'", body.replace(/\n$/, ''), 'KG_EOF', '');
    });
    lines.push('chmod +x "$OUT/pipelinepass-up.sh"',
      "# Your own .dockerignore is kept: PipelinePass only adds the rules that keep environment files (and the secrets",
      "# in them) out of the image, after your lines. Nothing of yours is removed.",
      "PP_DI_ADD=\"\"",
      "if [ -f .dockerignore ] && [ ! -L .dockerignore ]; then",
      "  cp .dockerignore \"$OUT/.dockerignore\"",
      "  for r in " + ENV_IGNORE.map(r => "'" + r + "'").join(' ') + "; do grep -qxF -- \"$r\" .dockerignore || PP_DI_ADD=\"$PP_DI_ADD$r\"$'\\n'; done",
      "  if [ -n \"$PP_DI_ADD\" ]; then",
      "    [ -z \"$(tail -c1 .dockerignore)\" ] || echo >> \"$OUT/.dockerignore\"",
      "    printf '# Added by PipelinePass: keep environment files (and the secrets in them) out of the image\\n%s' \"$PP_DI_ADD\" >> \"$OUT/.dockerignore\"",
      "  fi",
      "fi",
      "pp_di_note() { if [ \"$1\" = .dockerignore ] && [ -n \"$PP_DI_ADD\" ]; then printf '; it only adds rules that keep .env files out of the image, nothing of yours is removed'; fi; }",
      "pp_di_warn() {",
      "  [ -n \"$PP_DI_ADD\" ] || return 0",
      "  echo \"Warning: your .dockerignore still lets environment files such as .env.production into your Docker image.\" >&2",
      "  echo \"  Before you build an image, add these lines to the end of .dockerignore:\" >&2",
      "  printf '%s' \"$PP_DI_ADD\" | sed 's/^/    /' >&2",
      "}",
      '# Compare with what is already here',
      'PP_NEW=(); PP_DIFF=(); PP_MOVE=(); PP_SAME=0',
      'pp_ours() { local x; for x in "${PP_FILES[@]}"; do [ "$x" = "$1" ] && return 0; done; return 1; }',
      ...owned.map(d => 'if [ -d ' + d + ' ]; then while IFS= read -r -d "" f; do pp_ours "$f" || PP_MOVE+=("$f"); done < <(find ' + d + ' \\( -type f -o -type l \\) -print0 | sort -z); fi'),
      'for f in "${PP_FILES[@]}"; do',
      '  if [ -d "$f" ] && [ ! -L "$f" ]; then echo "PipelinePass: $f is a folder here, but PipelinePass needs a file with that name. Nothing was changed." >&2; exit 1',
      '  elif [ ! -e "$f" ] && [ ! -L "$f" ]; then PP_NEW+=("$f")',
      '  elif [ ! -L "$f" ] && cmp -s "$f" "$OUT/$f"; then PP_SAME=$((PP_SAME + 1))',
      '  else PP_DIFF+=("$f"); fi',
      'done',
      '# Things of yours PipelinePass leaves alone, said up front so nothing about them is a surprise.',
      'for w in .github/workflows/*.yml .github/workflows/*.yaml; do [ -e "$w" ] && ! pp_ours "$w" && echo "Note: your workflow $w stays as it is and keeps running alongside PipelinePass\'s."; done',
      ...(owned.length ? ['while IFS= read -r c; do echo "Note: your Helm chart in ${c%/Chart.yaml} stays as it is. PipelinePass\'s chart goes in chart/ and deploys on its own."; done < <(find . -maxdepth 4 -name Chart.yaml -not -path "./chart/*" -not -path "*/node_modules/*" -not -path "./.git/*" 2>/dev/null | sed "s#^\\./##" | sort)'] : []),
      '# Folders it must be able to write to: checked before anything changes.',
      'PP_RO=()',
      'pp_wdir() { local d="$1"; while [ ! -e "$d" ] && [ ! -L "$d" ]; do d="$(dirname "$d")"; done; [ -d "$d" ] && [ -w "$d" ] && [ -x "$d" ] || { echo "$d"; return 1; }; }',
      'if [ "${#PP_NEW[@]}" -gt 0 ] || [ "${#PP_DIFF[@]}" -gt 0 ] || [ "${#PP_MOVE[@]}" -gt 0 ]; then',
      '  for f in . ${PP_NEW[@]+"${PP_NEW[@]}"} ${PP_DIFF[@]+"${PP_DIFF[@]}"} ${PP_MOVE[@]+"${PP_MOVE[@]}"}; do d="$(pp_wdir "$(dirname "$f")")" || PP_RO+=("$d"); done',
      '  [ "${#PP_RO[@]}" -gt 0 ] && mapfile -t PP_RO < <(printf \'%s\\n\' "${PP_RO[@]}" | sort -u)',
      'fi',
      'pp_ro_msg() { echo "PipelinePass can\'t write to: ${PP_RO[*]} (permission denied)."; echo "Fix it with chmod u+w ${PP_RO[*]}, or run this as the user who owns them (ls -ld ${PP_RO[*]} shows who), then run the same command again."; }',
      'pp_diffstat() { local a d; a="$(diff "$1" "$OUT/$1" 2>/dev/null | grep -c \'^>\' || true)"; d="$(diff "$1" "$OUT/$1" 2>/dev/null | grep -c \'^<\' || true)"; printf \'+%s -%s lines\' "$a" "$d"; }',
      'if [ "$PP_DRY" = 1 ]; then',
      '  echo "Files it would write (' + names.length + '):"',
      '  for f in "${PP_FILES[@]}"; do',
      '    if [ ! -e "$f" ] && [ ! -L "$f" ]; then echo "  + $f (new)"',
      '    elif [ ! -L "$f" ] && cmp -s "$f" "$OUT/$f"; then echo "  = $f (unchanged)"',
      '    else echo "  ~ $f (already here and different: $(pp_diffstat "$f")$(pp_di_note "$f"); you would be asked before it is replaced)"; fi',
      '  done',
      '  for f in ${PP_MOVE[@]+"${PP_MOVE[@]}"}; do echo "  ! $f (yours, in PipelinePass\'s chart folder, so it would be deployed with it; you would be asked before it is moved to the backup)"; done',
      '  [ "${#PP_RO[@]}" -eq 0 ] || { echo; pp_ro_msg; }',
      '  echo',
      '  echo "What the setup helper would do in ' + CIS[g.config.ci].label + plat.replace(/^ and /, ' and ') + ' (dry run, it changes nothing):"',
      '  if { : </dev/tty; } 2>/dev/null; then PP_FILES_DIR="$OUT" bash "$OUT/pipelinepass-up.sh" --dry-run </dev/tty; else PP_FILES_DIR="$OUT" bash "$OUT/pipelinepass-up.sh" --dry-run </dev/null; fi',
      '  echo',
      '  echo "To do it for real, run the same command without -s -- --dry-run."',
      '  exit 0',
      'fi',
      'PP_EARLIER=(); for m in .pipelinepass-backup/*/incomplete; do [ -e "$m" ] && PP_EARLIER+=("${m%/incomplete}"); done',
      'for b in ${PP_EARLIER[@]+"${PP_EARLIER[@]}"}; do echo "Note: an earlier PipelinePass install was interrupted. This run finishes it; to put back what that one changed instead, stop here and run: bash $b/undo.sh"; done',
      'if [ "${#PP_RO[@]}" -gt 0 ]; then pp_ro_msg >&2; echo "Nothing was changed." >&2; exit 1; fi',
      'PP_TTY=0; { : </dev/tty; } 2>/dev/null && PP_TTY=1',
      'if [ "${#PP_DIFF[@]}" -gt 0 ] || [ "${#PP_MOVE[@]}" -gt 0 ]; then',
      '  echo "These files are already in your project and differ from PipelinePass\'s:"',
      '  for f in ${PP_DIFF[@]+"${PP_DIFF[@]}"}; do echo "  ~ $f ($(pp_diffstat "$f")$(pp_di_note "$f"))"; done',
      '  for f in ${PP_MOVE[@]+"${PP_MOVE[@]}"}; do echo "  ! $f (yours, in PipelinePass\'s chart folder: it would be deployed with it, so replacing moves it to the backup)"; done',
      '  a="${PP_EXISTING:-}"',
      '  if [ -z "$a" ] && [ "$PP_TTY" = 1 ]; then',
      '    echo "  r  replace them: yours are saved first, and one command puts the files back"',
      '    echo "  k  keep yours: PipelinePass\'s files go to .pipelinepass-new/ for you to compare, nothing else changes"',
      '    echo "  s  stop: change nothing"',
      "    printf 'Replace, keep or stop? [r/k/S] ' >&2",
      '    read -r a </dev/tty || a=s',
      '  fi',
      '  case "$a" in',
      '    r|R|replace) ;;',
      '    k|K|keep)',
      '      rm -rf .pipelinepass-new && mkdir -p .pipelinepass-new && cp -R "$OUT/." .pipelinepass-new/ && printf \'*\\n\' > .pipelinepass-new/.gitignore',
      '      echo "Nothing in your project changed. PipelinePass\'s files are in .pipelinepass-new/ (git ignores that folder)."',
      '      echo "Compare with: diff -ru . .pipelinepass-new | less    Run the setup helper only once its files are in place."',
      '      pp_di_warn',
      '      exit 0 ;;',
      '    *)',
      '      if [ -z "${PP_EXISTING:-}" ] && [ "$PP_TTY" = 0 ]; then echo "Stopped: no terminal to ask whether to replace them. Nothing was changed. Set PP_EXISTING=replace or PP_EXISTING=keep to choose." >&2',
      '      else echo "Stopped. Nothing was changed. See the differences first with: ... | bash -s -- --dry-run" >&2; fi',
      '      pp_di_warn',
      '      exit 1 ;;',
      '  esac',
      'fi',
      'if [ "${#PP_NEW[@]}" -eq 0 ] && [ "${#PP_DIFF[@]}" -eq 0 ] && [ "${#PP_MOVE[@]}" -eq 0 ]; then',
      '  echo "PipelinePass: all ' + names.length + ' files are already here and up to date. Nothing was changed."',
      'else',
      '  # Undo record: what was replaced (saved in files/), what was added, and what was written (in written/), so',
      '  # undo.sh puts back exactly this and leaves alone anything you change afterwards. Git ignores the folder.',
      '  # Its own folder every time, even for two runs in the same second: an earlier backup is never overwritten.',
      '  PP_BAK=".pipelinepass-backup/$(date +%Y%m%d-%H%M%S)"; PP_N=2; PP_B0="$PP_BAK"',
      '  while [ -e "$PP_BAK" ]; do PP_BAK="$PP_B0-$PP_N"; PP_N=$((PP_N + 1)); done',
      '  mkdir -p "$PP_BAK/files" "$PP_BAK/written"',
      '  [ -f .pipelinepass-backup/.gitignore ] || printf \'*\\n\' > .pipelinepass-backup/.gitignore',
      '  : > "$PP_BAK/manifest"; : > "$PP_BAK/incomplete"',
      '  # The backup and undo.sh are complete before the first file of yours changes, so an interrupted',
      '  # install can always be undone (or finished by running it again).',
      "  cat > \"$PP_BAK/undo.sh\" <<'KG_EOF'", ...UNDO, 'KG_EOF',
      '  for f in ${PP_DIFF[@]+"${PP_DIFF[@]}"}; do mkdir -p "$PP_BAK/files/$(dirname "$f")"; cp -P -p "$f" "$PP_BAK/files/$f"; echo "replaced $f" >> "$PP_BAK/manifest"; done',
      '  for f in ${PP_MOVE[@]+"${PP_MOVE[@]}"}; do mkdir -p "$PP_BAK/files/$(dirname "$f")"; cp -P -p "$f" "$PP_BAK/files/$f"; echo "moved $f" >> "$PP_BAK/manifest"; done',
      '  for f in ${PP_NEW[@]+"${PP_NEW[@]}"}; do echo "new $f" >> "$PP_BAK/manifest"; done',
      '  trap \'rm -rf "$OUT"; if [ -f "$PP_BAK/incomplete" ]; then echo "PipelinePass stopped before it finished writing files. Run the same command again to finish, or put everything back with: bash $PP_BAK/undo.sh" >&2; fi\' EXIT',
      '  for f in ${PP_MOVE[@]+"${PP_MOVE[@]}"}; do rm -f "$f"; done',
      '  for f in ${PP_DIFF[@]+"${PP_DIFF[@]}"} ${PP_NEW[@]+"${PP_NEW[@]}"}; do',
      '    mkdir -p "$(dirname "$f")" "$PP_BAK/written/$(dirname "$f")"',
      '    cp -p "$OUT/$f" "$PP_BAK/written/$f"',
      '    rm -f "$f"  # a link is replaced, never written through',
      '    cp -p "$OUT/$f" "$f"',
      '  done',
      '  rm -f "$PP_BAK/incomplete"',
      '  for b in ${PP_EARLIER[@]+"${PP_EARLIER[@]}"}; do rm -f "$b/incomplete"; echo "The interrupted install\'s backup stays in $b: its undo.sh still puts back the files it replaced."; done',
      '  echo "PipelinePass: ${#PP_NEW[@]} files added, ${#PP_DIFF[@]} replaced, $PP_SAME already up to date.$([ "${#PP_MOVE[@]}" -gt 0 ] && echo " ${#PP_MOVE[@]} of yours moved to the backup.")"',
      '  echo "To undo these file changes: bash $PP_BAK/undo.sh  (add --dry-run to see what it would do first)"',
      '  echo "Undo restores files only. It does not undo commits, pushes, CI settings or cloud resources."',
      '  export PP_UNDO_DIR="$PWD/$PP_BAK"',
      'fi',
      'if [ -z "${PP_NO_RUN:-}" ] && [ "$PP_TTY" = 1 ]; then',
      "  printf 'Run the setup helper now? It connects your CI' >&2",
      "  printf '%s and tells you what is left. [Y/n] ' '" + plat + "' >&2",
      '  read -r a </dev/tty || a=n',
      '  case "$a" in [nN]*) echo "Later: ./pipelinepass-up.sh (or ./pipelinepass-up.sh --dry-run to see what it would change)" ;; *) exec bash ./pipelinepass-up.sh </dev/tty ;; esac',
      'else', '  echo "Next: ./pipelinepass-up.sh (or ./pipelinepass-up.sh --dry-run to see what it would change)"', 'fi');
    return lines.join('\n') + '\n';
  }


  function generate(cfg) {
    const c = normalize(cfg);
    const files = {};
    files[CIS[c.ci].file] = ({ gitlab, github, jenkins, bitbucket })[c.ci](c);
    files['Dockerfile'] = dockerfile(c);
    files['.dockerignore'] = dockerignore(c);
    if (c.deploy === 'helm') Object.assign(files, chart(c));
    Object.assign(files, platformFiles(c));
    files['docker-compose.yml'] = compose(c);
    files['.env.example'] = envExample(c);
    const checklist = preflight(c);
    files['PREFLIGHT.md'] = readme(c, checklist);
    files['pipelinepass-up.sh'] = upScript(c, Object.keys(files).concat('pipelinepass-up.sh'));
    return { config: c, files, checklist, handled: handled(c) };
  }

  // Every distinct stack the generator can produce.
  function combos() {
    const out = [];
    for (const ci of Object.keys(CIS)) for (const lang of Object.keys(LANGS))
    for (const registry of CIS[ci].builtin ? ['builtin', 'generic'] : ['generic'])
    for (const scan of [true, false]) for (const lint of [true, false])
    for (const postgres of [true, false]) for (const redis of [true, false]) {
      const base = { ci, lang, registry, scan, lint, postgres, redis, cipg: postgres, ciredis: redis, cimysql: !lint, cimongo: !lint && !redis };
      out.push(Object.assign({ deploy: 'none' }, base));
      for (const envs of ['prod', 'staging']) {
        for (const ingress of [true, false]) for (const hpa of [true, false]) out.push(Object.assign({ deploy: 'helm', envs, ingress, hpa }, base));
        for (const ingress of [true, false]) out.push(Object.assign({ deploy: 'ssh', envs, ingress }, base));
        out.push(Object.assign({ deploy: 'render', envs }, base));
        // These push to the platform's own registry, so the registry choice doesn't change them.
        if (registry === 'generic') for (const deploy of ['ecs', 'cloudrun', 'fly']) out.push(Object.assign({ deploy, envs }, base));
      }
    }
    return out;
  }

  // What the project's own checks (.github/workflows/verify.yml) actually exercise for this stack, and how.
  // real: runs for real on every change. standin: runs on every change, against stand-ins for a cloud API.
  // checked: parsed, linted or syntax-checked only, not run. Keep this in step with verify.yml and tests/.
  function verification(cfg) {
    const c = normalize(cfg), L = LANGS[c.lang].label.replace(/ \(.*\)/, ''), v = [];
    const add = (level, title, detail) => v.push({ level, title, detail });
    // Frameworks other than the default have their own sample app (verify.yml, job frameworks); Maven differs
    // from Spring Boot only by SERVER_PORT, so the Java sample, a plain Maven app, covers both.
    const own = c.fw !== Object.keys(FWS[c.lang])[0] && c.fw !== 'maven';
    const FW = c.fw === 'generic' ? L + ' without a framework' : c.fw === 'custom' ? 'Go with a custom build path' : c.fw === 'gradle' ? 'Java with Gradle' : FWS[c.lang][c.fw].label;
    if (own) add('real', FW + ' build and image', 'A sample ' + FW + ' app runs the generated test commands in the generated CI image, builds with the generated Dockerfile, and is checked to run as a non-root user and answer on its port. The Trivy gate and the Helm deploy run on the ' + L + ' sample.');
    else add('real', L + ' build, image and scan', 'A sample ' + L + ' app runs the generated test commands in the generated CI image, builds with the generated Dockerfile, is checked to run as a non-root user and answer on its port, and passes the same Trivy gate.');
    add('real', 'Test results tell passed, failed and no tests apart', 'With its tests removed, the sample app\'s generated test step reports No tests found as a warning (as GitHub, GitLab and Jenkins show it), and fails with Require tests on. A failing test still fails it.');
    if (c.ci === 'github' && c.envs === 'staging' && c.deploy !== 'none') add('standin', 'Production waits for approval', 'Against a stand-in for gh: the production job stops unless its environment has a required reviewer (or PRODUCTION_WITHOUT_APPROVAL is true on purpose), and the setup helper only reports approval once it reads it back from GitHub.');
    const ci = {
      github: ['checked', 'GitHub Actions workflow', 'Linted with actionlint. Its steps run above; the workflow file itself isn\'t run on GitHub on every change.'],
      gitlab: ['checked', 'GitLab CI file', 'YAML parsed and every shell line syntax-checked.' + (c.lang === 'java' ? '' : ' A ' + L.replace(/ [0-9.]+$/, '') + ' pipeline (test, Docker-in-Docker build and push, Trivy) was also run on GitLab.com by hand, not on every change.')],
      jenkins: ['checked', 'Jenkinsfile', 'Every shell step syntax-checked. It isn\'t run on a real Jenkins.'],
      bitbucket: ['checked', 'Bitbucket Pipelines file', 'YAML parsed and every shell line syntax-checked. It isn\'t run on Bitbucket.']
    }[c.ci];
    add(...ci);
    if (testSvcs(c).length) add(c.lang === 'node' || c.lang === 'python' ? 'real' : 'checked', 'Temporary ' + andList(testSvcs(c).map(t => t.label)) + ' for tests', c.lang === 'node' || c.lang === 'python'
      ? 'For GitHub, GitLab, Bitbucket and Jenkins, the generated test job is started the way each one starts it, against real services and ' + L + ' sample apps whose tests need them (and the database migration): they pass, and fail without them.'
      : 'The services, settings and cleanup are parsed and syntax-checked; the runs themselves are tested with Node.js and Python sample apps.');
    if (c.deploy === 'helm') {
      add('real', 'Helm deploy to Kubernetes', 'The generated chart' + (c.ingress || c.hpa ? ', with Ingress and autoscaling on,' : '') + ' is deployed to a throwaway cluster (kind) and the app answers through its Service.');
      add(c.ci === 'github' ? 'real' : 'checked', 'Setup helper', c.ci === 'github'
        ? 'pipelinepass-up.sh runs against a real cluster (with a stand-in for GitHub): namespaces, deploy account, pull secrets, Traefik, cert-manager and metrics-server, then staging and production deploy with only the kubeconfig it uploaded.'
        : 'Its cluster steps run against a real cluster for GitHub stacks; the ' + CIS[c.ci].label + ' steps are syntax-checked only.');
    }
    const AP = { ecs: 'AWS', cloudrun: 'Google Cloud', render: 'Render' }[c.deploy];
    if (AP) {
      add('standin', DEPLOYS[c.deploy].head + ' deploy script', 'Run against a stand-in for the ' + AP + ' API: the right calls, ' + (c.deploy === 'render' ? 'the key kept off the command line' : 'the image and settings filled in') + ', and a failed or rolled-back deploy fails the pipeline. Not deployed to a real ' + AP + ' account on every change.');
      if (oidc(c)) add('standin', 'Keyless login (OIDC)', 'The setup helper runs against stand-ins for ' + (c.deploy === 'ecs' ? 'aws' : 'gcloud') + ' and gh: the trust it creates accepts only your repository, branch and environments, and no key is created.');
      else add('checked', 'Setup helper', 'Syntax-checked and linted. Its ' + AP + ' steps aren\'t run against ' + AP + '.');
    }
    if (c.deploy === 'fly') {
      add('checked', 'Fly.io deploy', 'fly.toml and deploy/fly.sh are checked; flyctl is pinned and its download checksum-verified. The deploy itself isn\'t run against Fly.io on every change.');
      if (c.ci === 'gitlab') add('standin', 'Masked Fly.io token on GitLab', 'The token is encoded so GitLab can mask it, and decoded back exactly by fly.sh and the scan job, in the same BusyBox tools GitLab\'s images use.');
    }
    if (c.deploy === 'ssh') add('real', 'Deploy over SSH', 'Deployed over real SSH with Docker Compose to a container standing in for the VM: the app answers, a version that crashes is rolled back and fails the pipeline, and an unknown host key is refused.');
    if (c.ci === 'github' && ['none', 'ecs', 'cloudrun'].includes(c.deploy)) add('standin', 'Dry run changes nothing', 'The one-line command\'s dry run runs on every change against stand-ins for gh' + (c.deploy === 'none' ? '' : ' and ' + (c.deploy === 'ecs' ? 'aws' : 'gcloud')) + ': your folder is byte for byte the same afterwards, and no command that changes anything is sent.');
    else add('checked', 'Dry run', 'The dry run is tested on every change for GitHub stacks (image only, ECS and Cloud Run). This stack uses the same code, but its dry run isn\'t run in CI.');
    add('real', 'Your existing files, and undo', 'In a throwaway git repository, for real: a file that differs is only replaced after you choose to, a symlink is never written through, undo.sh restores everything (including the setup helper\'s edits) but keeps a file you changed later, and the helper\'s commit holds only PipelinePass\'s files. Run with a GitHub + Python stack; the same install code serves every stack.');
    add('checked', 'All ' + combos().length.toLocaleString('en-US') + ' stacks', 'Every combination the generator can produce is parsed, syntax-checked and (for Helm) rendered on every change, and Require tests on every CI and language.');
    return v;
  }

  // The page's settings before anything is picked. "" means the language's own default (framework, port, start).
  const DEFAULTS = { ci: 'gitlab', lang: 'node', fw: '', gomain: '', registry: 'builtin', deploy: 'helm', envs: 'prod', ingress: false, hpa: false, host: '',
    scan: true, lint: true, strict: false, postgres: false, redis: false, cipg: false, pgver: '16', cimysql: false, mysqlver: '8.4', ciredis: false, redisver: '7', cimongo: false, mongover: '8.0', pyver: '3.12', pm: 'npm', srcfirst: false, buildtools: false, app: 'my-app', port: '', branch: 'main', namespace: '', start: '' };
  const ADDONS = ['scan', 'lint', 'strict', 'postgres', 'redis', 'cipg', 'cimysql', 'ciredis', 'cimongo', 'ingress', 'hpa', 'srcfirst', 'buildtools'];
  // The one-line command's query: only settings that change what is generated. A setting is left out when it is
  // the default, or when setting it back to the default generates the same (staging with Build only, a domain off
  // Kubernetes and VMs, a build path without Custom build path, ...). Settings are dropped one at a time and each
  // drop is checked against the whole config, so the query always generates exactly what the page shows.
  function query(S) {
    const want = JSON.stringify(normalize(S)), W = Object.assign({}, DEFAULTS, S);
    for (const k of Object.keys(DEFAULTS)) {
      if (W[k] === DEFAULTS[k]) continue;
      const old = W[k]; W[k] = DEFAULTS[k];
      if (JSON.stringify(normalize(W)) !== want) W[k] = old;
    }
    return Object.keys(DEFAULTS).filter(k => W[k] !== DEFAULTS[k] && W[k] !== '' && W[k] != null)
      .map(k => [k, typeof W[k] === 'boolean' ? (W[k] ? '1' : '0') : String(W[k])]);
  }
  // A choice on the page, applied to the settings S. mem keeps what isn't a setting: the target picked before
  // Build only, so choosing a deploying strategy again brings it back.
  function choose(S, k, v, mem) {
    if (k === 'lang') { if (S.lang !== v) Object.assign(S, { port: '', start: '', fw: '', gomain: '' }); S.lang = v; }
    else if (k === 'fw') { if (S.fw !== v) S.start = ''; S.fw = v; }
    else if (k === 'deploy') { S.deploy = v; mem.lastTarget = v; }
    else if (k === 'strategy') {
      if (v === 'none') { if (S.deploy !== 'none') mem.lastTarget = S.deploy; S.deploy = 'none'; }
      else { if (S.deploy === 'none') S.deploy = mem.lastTarget || 'helm'; S.envs = v; }
    } else if (k === 'clear') ADDONS.forEach(a => S[a] = false);
    else if (ADDONS.includes(k)) S[k] = v === undefined ? !S[k] : !!v;
    else S[k] = v;
    return S;
  }
  const strategyOf = c => c.deploy === 'none' ? 'none' : c.envs;


  // ---------------------------------------------------------------- Deployment readiness
  // What a dropped project needs before its first deploy can work, read from its files in the browser:
  // services it connects to, settings it reads from the environment (names only: values are never kept),
  // and what PipelinePass can't build yet. Pure: the page and the tests hand it the same scan.
  //   cfg:  the settings (lang, fw, start, ...) after detection; det: { lang, mono, startFound, startChoices }
  //   scan: { files: { path: text }, paths: [every path walked], truncated }
  // Returns { verdict: 'ready' | 'review' | 'config' | 'unsupported', first, sooner, then, checks: [...], env: [...], services: [...], actions: [...] }
  const RD_STAGES = [['structure', 'Project structure'], ['dependencies', 'Dependencies'], ['build', 'Build'], ['tests', 'Tests'], ['startup', 'Startup'], ['config', 'Configuration'], ['endpoint', 'Endpoint']];
  // Each check: { group, label, status: 'ready' | 'config' | 'missing' | 'unsupported' | 'info', detail }.
  const RD_SKIP = /^(PORT|HOST|NODE_ENV|DEBUG|HOME|PATH|PWD|USER|SHELL|TERM|TZ|LANG|CI|HOSTNAME|PYTHONPATH|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|GOPATH|GOOS|GOARCH|JAVA_HOME|FLASK_APP|FLASK_ENV|FLASK_DEBUG|FLASK_RUN_PORT|DJANGO_SETTINGS_MODULE|NODE_OPTIONS|NODE_DEBUG|TESTING|PYTEST_\w+|npm_\w+|GITHUB_\w+|GITLAB_\w+|VERCEL\w*|RENDER\w*|HEROKU_\w+|FLY_\w+|RAILWAY_\w+|K_SERVICE|K_REVISION|K_CONFIGURATION|DYNO|WEB_CONCURRENCY|SERVER_PORT|NEXT_RUNTIME|TEST\w*|\w+_TEST)$/;
  const RD_APPSECRET = /^((DJANGO|FLASK|APP|RAILS)_)?SECRET_KEY$|^(SESSION|COOKIE|AUTH|NEXTAUTH|JWT|APP|TOKEN|ENCRYPTION)_SECRET(_KEY)?$|^SECRET_KEY_BASE$|^APP_KEY$|^SECRET$/;
  const RD_SECRET = /SECRET|PASSWORD|PASSWD|_PASS$|TOKEN|PRIVATE|API_?KEY|ACCESS_KEY|_KEY$|^KEY$|CREDENTIAL|SALT|_DSN$|^DSN$|^(DATABASE|DB|MONGO\w*|REDIS|AMQP|RMQ|RABBIT\w*|NATS|BROKER|CELERY_BROKER|PG|POSTGRES\w*|MYSQL|SPRING_DATASOURCE)_(URL|URI)$/;
  const RD_NOTSECRET = /(_EXPIRY|_EXPIRES?(_IN)?|_TTL|_TIMEOUT|_ENABLED|_MODEL|_ID|_NAME|_PORT|_HOST|_VERSION|_LIFETIME|_LENGTH|_SIZE)$/;
  // Settings without which the app usually can't start or keep users safe: its secret and its services' addresses
  const RD_ESSENTIAL = /^(DATABASE|DB|MONGO\w*|REDIS|AMQP|RMQ|RABBIT\w*|NATS|BROKER|CELERY_BROKER|PG|POSTGRES\w*|MYSQL|SPRING_DATASOURCE|KAFKA\w*)_(URL|URI|DSN|BROKERS|HOST)$|^(DB|PG|POSTGRES|MYSQL)_(PASSWORD|USER|NAME|DATABASE)$|^MONGODB_URI$|^DATABASE_URL$/;
  const RD_PUBLIC = /^(REACT_APP_|VITE_|NEXT_PUBLIC_|PUBLIC_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/;
  const RD_SERVICES = [
    { id: 'postgres', label: 'PostgreSQL', env: 'DATABASE_URL',
      deps: { python: ['psycopg2', 'psycopg2-binary', 'psycopg', 'psycopg-binary', 'asyncpg', 'pg8000'], node: ['pg', 'postgres', 'pg-promise', '@neondatabase/serverless', '@vercel/postgres'], go: ['github.com/lib/pq', 'github.com/jackc/pgx', 'gorm.io/driver/postgres'], java: ['org.postgresql:postgresql', 'postgresql'] },
      image: /^(postgres|postgis\/postgis|bitnami\/postgresql)\b/, addon: /postgres/, jdbc: /jdbc:postgresql:/, prisma: /postgres/ },
    { id: 'mysql', label: 'MySQL', env: 'DATABASE_URL',
      deps: { python: ['mysqlclient', 'pymysql', 'mysql-connector-python', 'aiomysql'], node: ['mysql', 'mysql2'], go: ['github.com/go-sql-driver/mysql', 'gorm.io/driver/mysql'], java: ['com.mysql:mysql-connector-j', 'mysql:mysql-connector-java', 'mysql-connector-j', 'mysql-connector-java', 'org.mariadb.jdbc:mariadb-java-client', 'mariadb-java-client'] },
      image: /^(mysql|mariadb|bitnami\/mysql)\b/, addon: /mysql|jawsdb|cleardb/, jdbc: /jdbc:(mysql|mariadb):/, prisma: /mysql/ },
    { id: 'mongo', label: 'MongoDB', env: 'MONGODB_URI',
      deps: { python: ['pymongo', 'motor', 'mongoengine', 'beanie'], node: ['mongoose', 'mongodb'], go: ['go.mongodb.org/mongo-driver'], java: ['spring-boot-starter-data-mongodb', 'mongodb-driver-sync'] },
      image: /^(mongo|bitnami\/mongodb)\b/, addon: /mongo/, prisma: /mongodb/ },
    { id: 'redis', label: 'Redis', env: 'REDIS_URL',
      deps: { python: ['redis', 'django-redis', 'rq', 'celery[redis]'], node: ['redis', 'ioredis', 'bullmq', 'bull'], go: ['github.com/redis/go-redis', 'github.com/go-redis/redis', 'github.com/gomodule/redigo'], java: ['spring-boot-starter-data-redis'] },
      image: /^(redis|valkey\/valkey|bitnami\/redis)\b/, addon: /redis/ },
    { id: 'rabbitmq', label: 'RabbitMQ', env: 'AMQP_URL',
      deps: { python: ['pika', 'aio-pika', 'kombu'], node: ['amqplib', 'amqp-connection-manager'], go: ['github.com/rabbitmq/amqp091-go', 'github.com/streadway/amqp'], java: ['spring-boot-starter-amqp'] },
      image: /^(rabbitmq|bitnami\/rabbitmq)\b/, addon: /rabbit|cloudamqp/ },
    { id: 'kafka', label: 'Kafka', env: 'KAFKA_BROKERS',
      deps: { python: ['kafka-python', 'confluent-kafka', 'aiokafka'], node: ['kafkajs'], go: ['github.com/segmentio/kafka-go', 'github.com/IBM/sarama', 'github.com/Shopify/sarama'], java: ['spring-kafka'] },
      image: /^(bitnami\/kafka|confluentinc\/cp-kafka|apache\/kafka)\b/, addon: /kafka/ }
  ];
  // What installing a Node.js project needs: its files (src), Git and a compiler (tools), and whether an install
  // script reads the Git history (repo), which the image build doesn't have. Each is the reason, or ''.
  const NODE_NATIVE = ['better-sqlite3', 're2', 'isolated-vm', 'microtime', 'deasync', 'node-expat', 'farmhash', 'node-gyp'];
  function nodeNeeds(pj, fw, npmrc) {
    const sc = (pj && pj.scripts) || {}, deps = Object.assign({}, pj && pj.devDependencies, pj && pj.dependencies);
    // Express with npm installs without the project's prepare script (usually husky)
    const hooks = ['preinstall', 'install', 'postinstall'].concat(fw === 'express' ? [] : 'prepare').filter(k => typeof sc[k] === 'string')
      .map(k => ({ k, parts: sc[k].split(/&&|;/).map(x => x.trim()).filter(x => x && !/\|\|/.test(x) && !/^(husky\b|npx (-y |--yes )?(only-allow|husky|simple-git-hooks|lefthook)\b|simple-git-hooks|lefthook\b|is-ci\b|echo\b|exit 0|true$)/.test(x)) }));
    const git = hooks.find(h => h.parts.some(x => /^git\s/.test(x))), nat = NODE_NATIVE.find(d => deps[d]) || (/^[\^~]?4\./.test(deps.bcrypt || '') ? 'bcrypt 4' : '');
    const repo = hooks.find(h => h.parts.some(x => /^git\s+(config(?!\s+--(global|system))|submodule|rev-parse|log|describe|update-index)\b/.test(x)));
    const src = hooks.find(h => h.parts.some(x => !/^git\s/.test(x)));
    return { src: src ? 'its ' + src.k + ' script (' + sc[src.k] + ')' : /^\s*(legacy-peer-deps|force|registry|@[\w-]+:registry|install-strategy|omit|node-linker)\s*=/m.test(npmrc || '') ? 'its .npmrc settings' : '',
      tools: git ? 'its ' + git.k + ' script runs git' : nat ? nat + ' is compiled when it is installed' : '', repo: repo ? { k: repo.k, cmd: sc[repo.k] } : null };
  }
  // The packages Yarn 1 keeps without the development ones: what dependencies need, and what those need
  function yarnProd(lock, deps) {
    const by = new Map(), seen = new Set(), todo = Object.entries(deps || {}).map(([n, v]) => n + '@' + v);
    for (const b of String(lock || '').replace(/\r/g, '').split(/\n(?=\S)/)) {
      const m = b.match(/^([^#\s].*):$/m); if (!m) continue;
      const d = (b.match(/^  (?:dependencies|optionalDependencies):\n(?: {4}.*\n?)+/gm) || []).join('\n'), out = [...d.matchAll(/^ {4}"?([^\s"]+)"? "?([^"\n]+)"?$/gm)].map(x => x[1] + '@' + x[2]);
      for (const k of m[1].split(', ')) by.set(k.replace(/^"|"$/g, ''), out);
    }
    while (todo.length) { const k = todo.pop(); if (seen.has(k)) continue; seen.add(k); todo.push(...(by.get(k) || [])); }
    return new Set([...seen].map(k => k.replace(/(.)@.*$/, '$1')));
  }
  // What a Python project declares, by the file it is installed from. Requirement lines are kept as written.
  const pyName = l => ((String(l).match(/^\s*([A-Za-z0-9][\w.-]*)/) || [])[1] || '').toLowerCase().replace(/[_.]+/g, '-');
  function pyProject(text) {
    const t = String(text || '').replace(/\r/g, ''), tables = [];
    let cur = { name: '', body: '' }; tables.push(cur);
    for (const l of t.split('\n')) { const m = l.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/); if (m && !/^\s*\[\s*["']/.test(l)) tables.push(cur = { name: m[1].replace(/\s*\.\s*/g, '.'), body: '' }); else cur.body += l + '\n'; }
    const body = n => tables.filter(x => x.name === n).map(x => x.body).join('\n');
    // the strings of a list, whatever brackets (extras) and comments are inside it
    const list = (b, i) => { const out = []; let k = b.indexOf('[', i); for (k++; k > 0 && k < b.length && b[k] !== ']'; k++) { const c = b[k]; if (c === '#') { while (k < b.length && b[k] !== '\n') k++; } else if (c === '"' || c === "'") { let e = k + 1; while (e < b.length && b[e] !== c) e += b[e] === '\\' && c === '"' ? 2 : 1; out.push(b.slice(k + 1, e)); k = e; } } return out; };
    const lists = b => Object.fromEntries([...b.matchAll(/^\s*["']?([\w.-]+)["']?\s*=\s*\[/gm)].map(m => [m[1], list(b, m.index + m[0].length - 1)]));
    const poetry = b => [...b.matchAll(/^\s*["']?([A-Za-z0-9][\w.-]*)["']?\s*=\s*(.+)$/gm)].filter(m => m[1].toLowerCase() !== 'python').map(m => m[1]);
    const src = {}, sb = body('tool.uv.sources');
    for (const m of sb.matchAll(/^\s*["']?([\w.-]+)["']?\s*=\s*([\[{])/gm)) { const rest = sb.slice(m.index + m[0].length), v = rest.slice(0, m[2] === '{' ? (rest + '}').indexOf('}') : (rest + '\n]').search(/^\s*\]/m) + 1 || rest.length); const k = v.match(/\b(index|git|url|path|workspace)\s*=\s*(?:["']([^"']*)["']|(true))/); if (k) src[pyName(m[1])] = { kind: k[1], at: k[2] || '' }; }
    const val = (b, k) => (b.match(new RegExp('^\\s*' + k + '\\s*=\\s*["\']([^"\']*)["\']', 'm')) || [])[1] || '';
    const proj = body('project'), pd = lists(proj).dependencies || [], pt = body('tool.poetry.dependencies');
    const uv = body('tool.uv'), indexes = tables.filter(x => x.name === 'tool.uv.index' || x.name === 'tool.poetry.source').map(x => ({ name: val(x.body, 'name'), url: val(x.body, 'url'), main: /^\s*default\s*=\s*true/m.test(x.body) }));
    const groups = Object.assign({}, lists(body('project.optional-dependencies')), lists(body('dependency-groups')));
    if (lists(uv)['dev-dependencies']) groups.dev = (groups.dev || []).concat(lists(uv)['dev-dependencies']);
    for (const x of tables) { const m = x.name.match(/^tool\.poetry\.(?:group\.([\w-]+)\.dependencies|dev-dependencies)$/); if (m) groups[m[1] || 'dev'] = poetry(x.body); }
    return { deps: proj ? pd : [], poetry: poetry(pt), groups, sources: src, indexes, findLinks: lists(uv)['find-links'] || [] };
  }
  // uv.lock: the packages the app itself needs (not its dev groups) that are locked from somewhere other than PyPI
  function uvElsewhere(text, mainUrl) {
    const pk = new Map(); let root = null;
    for (const b of String(text || '').split(/^\[\[package\]\]\s*$/m).slice(1)) {
      const name = pyName((b.match(/^name\s*=\s*"([^"]+)"/m) || [])[1]), s = (b.match(/^source\s*=\s*\{([^}]*)\}/m) || [])[1] || '';
      const dl = (b.match(/^dependencies\s*=\s*\[([\s\S]*?)^\]/m) || [])[1] || '', k = s.match(/(registry|git|url|path|directory|editable|virtual)\s*=\s*"([^"]*)"/) || [];
      const e = { name, kind: k[1] || '', at: k[2] || '', deps: [...dl.matchAll(/name\s*=\s*"([^"]+)"/g)].map(m => pyName(m[1])) };
      if ((e.kind === 'virtual' || e.kind === 'editable') && e.at === '.') root = e;
      pk.set(name, (pk.get(name) || []).concat(e));
    }
    const seen = new Set(), todo = root ? root.deps.slice() : [], out = [];
    while (todo.length) { const n = todo.pop(); if (seen.has(n)) continue; seen.add(n); for (const e of pk.get(n) || []) { todo.push(...e.deps); if (!(e.kind === 'registry' && (/^https:\/\/pypi\.org\/simple\/?$/.test(e.at) || mainUrl && e.at.replace(/\/$/, '') === mainUrl.replace(/\/$/, ''))) && e.kind && !out.some(x => x.name === n)) out.push(e); } }
    return out;
  }
  // Which wsgi.py starts a Django project. Every candidate is collected first; the project's own configuration decides
  // (the Procfile, then WSGI_APPLICATION in the settings manage.py names, then the package of those settings).
  // Without that, or when it disagrees with itself, the developer chooses: the order folders are listed in never does.
  //   top, src: folder names at the top and in src/; read(path) -> text or null, may be async
  //   -> { start: 'demo.wsgi' or '--pythonpath src demo.wsgi', or '', choices: [the same, several] }
  async function djangoEntry(top, src, read) {
    const cands = new Map(), sorted = l => [...new Set(l)].sort();  // module -> { base, text }
    const cmd = m => (cands.get(m).base ? '--pythonpath src ' : '') + m, one = m => ({ start: cmd(m), choices: [] }), ask = l => ({ start: '', choices: sorted(l).map(cmd) });
    const file = async (m, base) => { const p = base + m.replace(/\./g, '/'); for (const f of [p + '.py', p + '/__init__.py']) { const t = await read(f); if (t != null) return { path: f, text: t }; } return null; };
    // a module the configuration names, also one deeper than the folders looked at (backend.config.wsgi)
    const known = async m => { if (cands.has(m)) return true; for (const base of ['', 'src/']) { const f = await file(m, base); if (f) { cands.set(m, { base, text: f.text }); return true; } } return false; };
    for (const d of sorted(top)) { const t = await read(d + '/wsgi.py'); if (t != null) cands.set(d + '.wsgi', { base: '', text: t }); }
    for (const d of sorted(src)) { const t = await read('src/' + d + '/wsgi.py'); if (t != null && !cands.has(d + '.wsgi')) cands.set(d + '.wsgi', { base: 'src/', text: t }); }

    // the settings a file names: directly, or through a variable that is one of a few names
    const settingsIn = t => {
      const code = String(t || '').replace(/^\s*#.*$/gm, ''), out = [];
      for (const m of code.matchAll(/DJANGO_SETTINGS_MODULE["']\s*(?:,|\]\s*=(?!=))\s*(?:["']([\w.]+)["']|([A-Za-z_]\w*))/g)) {
        if (m[1]) out.push(m[1]);
        else for (const a of code.matchAll(new RegExp('^\\s*' + m[2] + '\\s*=([^\\n]*)', 'gm'))) for (const q of a[1].matchAll(/["']([A-Za-z_]\w*(?:\.\w+)+)["']/g)) out.push(q[1]);
      }
      return [...new Set(out)];
    };
    const manage = settingsIn(await read('manage.py')), mods = manage.length ? manage : settingsIn(await read('src/manage.py'));
    // WSGI_APPLICATION in a settings file, or in the project files it takes everything from (from .base import *)
    const wsgiApp = async (m, seen) => {
      if (seen.has(m) || seen.size > 8) return ''; seen.add(m);
      const f = await file(m, '') || await file(m, 'src/'); if (!f) return '';
      const own = [...f.text.matchAll(/^WSGI_APPLICATION\s*(?::[^=\n]*)?=\s*["']([\w.]+)\.\w+["']/gm)].pop(); if (own) return own[1];
      const pkg = /__init__\.py$/.test(f.path) ? m.split('.') : m.split('.').slice(0, -1);
      for (const i of [...f.text.matchAll(/^from\s+(\.*)([\w.]*)\s+import\s+\*/gm)].reverse()) {
        const at = i[1] ? pkg.slice(0, pkg.length - i[1].length + 1).concat(i[2] ? i[2].split('.') : []).join('.') : i[2], r = at && await wsgiApp(at, seen);
        if (r) return r;
      }
      return '';
    };
    const named = new Set(); let gone = false;
    const proc = (String(await read('Procfile') || '').match(/^web:.*?\b(?:gunicorn|uvicorn|daphne|hypercorn)\b[^\n]*?\s([A-Za-z_][\w.]*)\.([aw]sgi\w*)(?::\w+)?(?=\s|$)/m) || []);
    if (proc[1]) { const m = proc[1] + '.' + (proc[2][0] === 'a' ? 'wsgi' : proc[2]); if (await known(m)) named.add(m); }
    for (const s of mods) { const m = await wsgiApp(s, new Set()); if (m) { if (await known(m)) named.add(m); else gone = true; } }
    const all = [...cands.keys()], top1 = m => m.split('.')[0], uses = m => settingsIn(cands.get(m).text);
    if (named.size > 1) return ask(named);
    if (named.size) {
      // named, but its own file starts other settings while another one starts these: it disagrees with itself
      const m = [...named][0], own = uses(m), other = all.filter(x => x !== m && uses(x).some(u => mods.includes(u)));
      return mods.length && own.length && !own.some(u => mods.some(s => top1(s) === top1(u))) && other.length ? ask([m, ...other]) : one(m);
    }
    if (gone) return { start: '', choices: all.length > 1 ? ask(all).choices : [] };  // the file it names isn't there: another project's isn't a replacement
    const home = sorted(mods.map(s => top1(s) + '.wsgi')).filter(m => cands.has(m));
    if (home.length === 1) return one(home[0]);
    if (all.length < 2) return all.length ? one(all[0]) : { start: '', choices: [] };
    // samples and tests, and files that don't start Django, aren't what gets deployed
    const real = all.filter(m => !/^(tests?|testing|docs?|examples?|samples?|demos|benchmarks?|node_modules)\./.test(m) && /django|\bapplication\b/i.test(cands.get(m).text));
    return real.length === 1 ? one(real[0]) : ask(real.length ? real : all);
  }
  // The files a requirements file includes (-r) or takes limits from (-c), from the including file's folder. to: the
  // path in the project, or '' when it is outside it; url: an address
  function reqIncludes(from, text) {
    const out = [];
    for (const l of String(text || '').replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
      const m = l.replace(/(^|\s)#.*$/, '').match(/^\s*(-r|--requirement|-c|--constraint)(?:\s*=\s*|\s*)(\S+)\s*$/); if (!m || m[1][1] === '-' && !/^\s*--\w+[\s=]/.test(l)) continue;
      const raw = m[2].replace(/^["']|["']$/g, ''), constraint = /^--?c/.test(m[1]);
      if (/^\w+:\/\//.test(raw)) { out.push({ raw: bareUrl(raw), to: '', url: true, constraint }); continue; }
      let seg = from.split('/').slice(0, -1), ok = !/^([/\\~]|\w:)/.test(raw);
      for (const s of raw.split('/')) if (s === '..') { if (!seg.length) ok = false; seg = seg.slice(0, -1); } else if (s && s !== '.') seg.push(s);
      out.push({ raw, to: ok ? seg.join('/') : '', url: false, constraint });
    }
    return out;
  }
  // The module a Python start command names, and the folder it is imported from
  function pyStart(start) {
    const dir = (start.match(/(?:--app-dir|--pythonpath|--chdir)[\s=]+(\S+)/) || [])[1];
    return { mod: (start.split(/\s+/).slice(1).find((t, i, a) => !/^(--app-dir|--pythonpath|--chdir|--bind|-b)$/.test(a[i - 1] || '') && /^[A-Za-z_][\w.]*(:[\w()]+)?$/.test(t) && /[.:]/.test(t)) || '').split(':')[0],
      dir: dir ? dir.replace(/^\.\//, '').replace(/\/?$/, '/').replace(/^\.\/$/, '') : '' };
  }
  // An address without the user and password it may hold: they are never shown
  const bareUrl = u => String(u).replace(/\/\/[^/@]*@/, '//').replace(/[?#].*$/, '');
  // A package registry that asks for a login: a variable or credentials in its address, or a host that only serves private ones
  const RD_PRIVATE_INDEX = /\$\{?\w+|\/\/[^/@]+@|\.jfrog\.io|artifactory|nexus|codeartifact|pkg\.dev\/|pkgs\.dev\.azure\.com|pkgs\.visualstudio\.com|pypi\.fury\.io|dl\.cloudsmith\.io\/(?!public)|\/packages\/pypi|\.(internal|corp|local|lan)([:/]|$)/i;
  const RD_PUBLIC_INDEX = /^https:\/\/(pypi\.org|test\.pypi\.org|files\.pythonhosted\.org|download\.pytorch\.org|data\.pyg\.org|www\.piwheels\.org|pypi\.nvidia\.com|storage\.googleapis\.com\/jax-releases)\//;
  function readiness(cfg, det, scan) {
    const c = normalize(cfg), files = scan.files || {}, paths = scan.paths || Object.keys(files);
    const has = p => paths.includes(p) || files[p] != null, txt = p => files[p] || '';
    const checks = [], actions = [];
    // stage: where on the way to a working deploy it matters (RD_STAGES), in the order a developer meets it.
    // more.blocks: it stops the deploy although its status is only "config"; more.advice: worth knowing, stops nothing.
    const add = (group, label, status, detail, stage, more) => checks.push(Object.assign({ group, label, status, detail, stage: stage || 'config' }, more));
    const act = (id, text) => { if (!actions.some(a => a.id === id)) actions.push({ id, text }); };
    const L = LL(c), lang = det.lang ? c.lang : null;

    // ---- the project itself
    // A start command the page corrected (pm2 start -> node <file>), while it is still the one chosen
    const startFixed = !!(det.startCorrected && det.startCorrected.cmd === c.start);
    // A Python start command the developer set, whose module is in the project, answers the question
    const setMod = c.lang === 'python' && String(cfg.start || '').trim() ? pyStart(c.start) : null;
    const chosen = !!setMod && [setMod.dir, 'src/'].some(b => [setMod.mod.replace(/\./g, '/') + '.py', setMod.mod.replace(/\./g, '/') + '/__init__.py', setMod.mod.replace(/\.py$/, '') + '.py'].some(p => has(b + p)));
    const asking = (det.startChoices || []).length > 1 && !chosen, assumed = det.startFound === false && !startFixed && !chosen;
    if (det.mono) add('Project', 'One app per folder', 'unsupported', 'This folder holds several apps (' + det.mono + '). Drop the folder of the app to deploy.', 'structure');
    else if (!lang) add('Project', 'Language', 'unsupported', 'No Node.js, Python, Go or Java project found at the top of this folder.', 'structure');
    else {
      add('Project', L.label.replace(/ \(.*\)/, '') + ' detected', 'ready', '', 'structure');
      const fw = FWS[c.lang][c.fw];
      if (fw) add('Project', fw.label === 'Other' ? 'No framework (built as plain ' + L.label.replace(/ [\d.]+.*$/, '') + ')' : fw.label + ' detected', 'ready', c.gomain && c.gomain !== '.' ? 'Builds ' + c.gomain : '', 'structure');
      if (asking) add('Project', 'Startup command: ' + det.startChoices.length + ' possible entry points', 'config',
        'Found ' + det.startChoices.map(x => '`' + x + '`').join(', ') + '. PipelinePass won\'t guess: set the one to run under Customize (start command), e.g. `' + (c.fw === 'fastapi' ? 'uvicorn ' + det.startChoices[0] + ' --host 0.0.0.0 --port ' + c.port : 'gunicorn --bind 0.0.0.0:' + c.port + ' ' + det.startChoices[0]) + '`.', 'startup', { blocks: true });
      else if (c.lang === 'node' || c.lang === 'python') add('Project', 'Startup command', assumed ? 'config' : 'ready',
        startFixed ? '`' + c.start + '`, corrected: ' + det.startCorrected.why : assumed ? 'Not found in your project: PipelinePass assumes `' + c.start + '`. Check it, or set it under Customize.' : '`' + c.start + '`', 'startup', { blocks: assumed });
    }

    // ---- what PipelinePass can't build (yet), before anything is installed
    const no = (stage, label, detail, fix) => { add('Project', label, 'unsupported', detail, stage, { fix }); if (fix) act('unsupported', fix); };
    const warn = (stage, label, detail, more) => add('Project', label, 'config', detail, stage, more);
    let pj = null; try { pj = has('package.json') ? JSON.parse(txt('package.json')) : null; } catch (x) { pj = null; }
    const pdeps = pj ? Object.assign({}, pj.dependencies, pj.devDependencies) : {};
    if (lang === 'node') {
      const eng = String((pj && pj.engines && pj.engines.node) || txt('.nvmrc') || txt('.node-version')).match(/(\d+)/);
      const want = eng ? +eng[1] : 0;
      if (want > 24) no('dependencies', 'Node.js ' + want, 'Your project asks for Node.js ' + want + ' (' + (pj && pj.engines && pj.engines.node ? 'engines in package.json' : '.nvmrc') + '); PipelinePass builds with Node.js 24.', 'Allow Node.js 24 in engines, or wait for a newer Node.js in PipelinePass.');
      else if (want && want < 18) warn('dependencies', 'Node.js ' + want, 'Your project asks for Node.js ' + want + '; PipelinePass builds with Node.js 24. Old dependencies can fail to install there.');
      // The apps in folders below: a package.json with a server framework
      const APPFW = { next: 'Next.js', '@nestjs/core': 'NestJS', express: 'Express', fastify: 'Fastify', koa: 'Koa', '@hapi/hapi': 'hapi', hono: 'Hono', nuxt: 'Nuxt' };
      const inner = paths.filter(p => /^(?!.*(^|\/)(examples?|tests?|docs?|e2e|templates?|fixtures?)\/)([^/]+\/){1,2}package\.json$/.test(p) && files[p] != null).map(p => { let j; try { j = JSON.parse(files[p]); } catch (x) { return null; } const f = Object.keys(APPFW).find(d => (j.dependencies || {})[d]); return f && j.scripts && (j.scripts.start || j.scripts.build) ? { dir: p.slice(0, -13), fw: APPFW[f] } : null; }).filter(Boolean);
      const innerList = inner.slice(0, 4).map(x => x.dir + ' (' + x.fw + ')').join(', ') + (inner.length > 4 ? ' and ' + (inner.length - 4) + ' more' : '');
      const psc = (pj && pj.scripts) || {}, pmn = pmName(c), prod = (pj && pj.dependencies) || {};
      // A root that only holds the apps: nothing to start, no server framework of its own
      const bareRoot = pj && inner.length && !psc.start && !pj.main && !Object.keys(APPFW).some(d => pdeps[d]) && !paths.some(p => /^(server|index|app|main)\.[cm]?[jt]s$/.test(p));
      if (bareRoot && !has('pnpm-workspace.yaml')) no('structure', 'No app in the top folder', 'This folder\'s package.json starts nothing: the apps are in ' + innerList + '. PipelinePass deploys one app per folder.', 'Drop the folder of one app, such as ' + inner[0].dir + '.');
      // Packages only the workspace around this folder has
      const wsd = Object.keys(pdeps).filter(d => /^(workspace|catalog|link|portal):/.test(pdeps[d]));
      if (wsd.length && !has('pnpm-workspace.yaml')) no('dependencies', 'Packages from the workspace', wsd.slice(0, 3).join(', ') + (wsd.length > 3 ? ' and ' + (wsd.length - 3) + ' more' : '') + (wsd.length > 1 ? ' come' : ' comes') + ' from the workspace around this folder (' + pdeps[wsd[0]] + '), which the image build doesn\'t have, so installing stops.', 'Publish ' + (wsd.length > 1 ? 'them' : 'it') + ' to a registry and use the published version, or write your own Dockerfile that builds from the workspace.');

      // ---- the package manager
      const lockOf = { pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }[pmn];
      if (lockOf && !has(lockOf)) no('dependencies', 'No ' + lockOf, 'This pipeline installs with ' + c.pm.replace('@', ' ') + ', which needs ' + lockOf + '.', 'Run ' + pmn + ' install and commit ' + lockOf + ', or choose another package manager under Customize.');
      else if (lockOf) add('Project', 'Installed with ' + (pmn === 'yarn' ? 'Yarn 1' : 'pnpm ' + c.pm.split('@')[1]), 'ready', 'The exact versions in ' + lockOf + '.', 'dependencies');
      // npm refuses to run anything where devEngines names another package manager
      const de = [].concat((pj && pj.devEngines && pj.devEngines.packageManager) || []).filter(x => x && x.name);
      if (de.length && !de.some(x => x.name === 'npm') && !/^(warn|ignore)$/.test(de[de.length - 1].onFail || '')) {
        if (pmn === 'npm') no('dependencies', 'npm not allowed by devEngines', 'package.json allows only ' + de.map(x => x.name).join(' or ') + ' (devEngines), and this pipeline installs with npm, which then stops.', 'Choose your package manager under Customize, or allow npm in devEngines.');
        else if (/^npm\s/.test(c.start)) no('startup', 'npm not allowed by devEngines', 'The start command is ' + c.start + ', and package.json allows only ' + de.map(x => x.name).join(' or ') + ' (devEngines): npm stops before it starts your app.', 'Set the start command under Customize to node --run start.');
      }
      // A script that calls a package manager the image doesn't have
      const calls = (s, own) => (String(s || '').match(/(?:^|&&|;|\|\|)\s*(?:\w+=\S+\s+|cross-env\s+)*(pnpm|pnpx|bun|bunx)\b/) || []).slice(1).find(x => !(own && x[0] === 'p'));
      const cs = /^(npm|pnpm|yarn)( run)? start$|^node --run start$/.test(c.start) && calls(psc.start, false), cb = c.fw !== 'express' && calls(psc.build, pmn === 'pnpm');
      if (cb) no('build', 'Build script runs ' + cb, 'Your build script (' + psc.build + ') runs ' + cb + ', which the image build doesn\'t have.', cb[0] === 'p' ? 'Choose pnpm under Customize (it needs pnpm-lock.yaml), or call the tools directly in the script.' : 'Call the tools directly in the build script, such as next build.');
      if (cs) no('startup', 'Start script runs ' + cs, 'Your start script (' + psc.start + ') runs ' + cs + ', which isn\'t in the final image.', 'Start the app directly, such as node dist/server.js: set it under Customize.');

      // ---- what installing runs
      const nn = nodeNeeds(pj, pmn === 'npm' && !c.srcfirst ? c.fw : '', '');
      if (nn.repo) no('dependencies', 'Install script needs the Git repository', 'Your ' + nn.repo.k + ' script (' + nn.repo.cmd + ') runs a git command on the repository. The image build has your files but not the .git folder, so it stops there.', 'Let the script pass without a repository: add || true after the git command.');
      else if (nn.tools && /runs git$/.test(nn.tools) && !c.buildtools) no('dependencies', 'Install script needs Git', 'When your packages are installed, ' + nn.tools + ', and the image that installs them has no git.', 'Turn on Build tools under Customize.');
      if (nn.src && pmn === 'npm' && !c.srcfirst && c.fw !== 'express') warn('build', 'Install script runs before your source is there', 'Installing runs ' + nn.src + ', and the image build installs your packages before it copies your source. If the script reads your files, turn on Copy source first under Customize.');
      // Packages that can't be installed on Node.js 24, or on Alpine Linux, which the image uses
      const dead = ['node-sass', 'fibers', 'grpc'].find(d => pdeps[d]), cv = /^[\^~]?[12]\./.test(prod.canvas || '');
      if (/^[\^~]?[0-3]\./.test(pdeps.bcrypt || '')) no('dependencies', 'bcrypt ' + pdeps.bcrypt + ' on Node.js 24', 'bcrypt before version 4 can\'t be compiled for Node.js 24, so installing your packages stops there.', 'Update bcrypt to version 5 or newer.');
      if (dead) no('dependencies', dead + ' on Node.js 24', dead + ' is no longer maintained and can\'t be compiled for Node.js 24, so installing your packages stops there.', 'Replace it with ' + { 'node-sass': 'sass', fibers: 'async functions', grpc: '@grpc/grpc-js' }[dead] + '.');
      if (cv) warn('dependencies', 'canvas ' + prod.canvas, 'canvas before version 3 has no ready-made build for Alpine Linux, which the image uses, and compiling it needs graphics libraries that aren\'t there.', { blocks: true });
      // next start reads next.config again, in an image without the development packages
      const nc = c.fw === 'next' && ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.cjs'].find(p => files[p] != null);
      if (nc) {
        const code = files[nc].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        const used = [...code.matchAll(/^(?:import\s+(?!type\b)(?:[^'"\n]*?\sfrom\s+)?['"]([^'"./][^'"]*)['"]|(?:(?:const|let|var)\s[^=\n]+=\s*)?require\(\s*['"]([^'"./][^'"]*)['"]\s*\))/gm)].map(m => (m[1] || m[2]).split('/').slice(0, (m[1] || m[2])[0] === '@' ? 2 : 1).join('/'));
        // one that a package under dependencies also needs stays in the image: the lockfile says so
        let lk = {}; try { lk = pmn === 'npm' && txt('package-lock.json') ? JSON.parse(txt('package-lock.json')).packages || {} : {}; } catch (x) { lk = {}; }
        const kept = pmn === 'yarn' && txt('yarn.lock') ? yarnProd(txt('yarn.lock'), prod) : new Set();
        const gone = [...new Set(used)].filter(d => pj && pj.devDependencies && pj.devDependencies[d] && !prod[d] && !(pj.optionalDependencies || {})[d] && !kept.has(d) && !(lk['node_modules/' + d] && !lk['node_modules/' + d].dev));
        if (gone.length) no('startup', 'Development packages in ' + nc, nc + ' loads ' + gone.join(', ') + ', from devDependencies. next start reads ' + nc + ' too, and the image keeps only the packages under dependencies, so the app stops with "Cannot find module".', 'Move ' + gone.join(', ') + ' to dependencies in package.json.');
      }
      // pnpm 10 and later also keep plain settings in this file: a workspace only when it lists packages
      if (has('pnpm-workspace.yaml') && (files['pnpm-workspace.yaml'] == null || /^packages\s*:/m.test(txt('pnpm-workspace.yaml')))) no('structure', 'pnpm workspace', 'pnpm workspaces aren\'t supported: drop the folder of one app' + (inner.length ? ' (here: ' + innerList + ')' : '') + '.', 'Drop the folder of the app inside the workspace' + (inner.length ? ', such as ' + inner[0].dir : '') + '.');
      else if (pmn === 'npm' && !has('package-lock.json') && (has('pnpm-lock.yaml') || has('yarn.lock') || has('bun.lockb') || has('bun.lock'))) warn('dependencies', 'npm, not ' + (has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'Yarn' : 'Bun'), 'PipelinePass installs with npm. The setup helper creates package-lock.json from package.json, which can pick other versions than your lockfile (and can fail where peer dependencies conflict).');
      // Packages the lockfile downloads from somewhere other than the public registry: the CI job and the image
      // build fetch them from there, so both need to reach it (a company registry, or a mirror that was only local)
      const lockHosts = {};
      for (const m of (pmn === 'yarn' ? txt('yarn.lock') : txt('package-lock.json')).matchAll(/"?resolved"?:?\s*"https?:\/\/([^/"]+)/g)) if (!/^(registry\.npmjs\.org|registry\.yarnpkg\.com|codeload\.github\.com|github\.com)$/.test(m[1])) lockHosts[m[1]] = (lockHosts[m[1]] || 0) + 1;
      const lh = Object.keys(lockHosts).sort((a, b) => lockHosts[b] - lockHosts[a]);
      if (lh.length) warn('dependencies', 'Packages from ' + lh[0] + (lh.length > 1 ? ' and ' + (lh.length - 1) + ' more' : ''), lh.map(h => lockHosts[h] + ' package' + (lockHosts[h] > 1 ? 's' : '') + ' from ' + h).join(', ') + ' in ' + pmLock(c) + ', not the public npm registry. The CI tests and the image build download them from there, so both must reach it (with its token in an .npmrc set as a CI secret, if it needs one). If it was only a local mirror, regenerate the lockfile' + (pmn === 'npm' ? ': npm install --registry=https://registry.npmjs.org/.' : ' with the public registry.'));
      // npm start in the image runs the start script, and development tools aren't installed there
      const devTool = c.start === 'npm start' && ((pj && pj.scripts && pj.scripts.start || '').match(/\b(nodemon|ts-node-dev|ts-node|tsx|vite|webpack serve|next dev|nuxt dev)\b/) || [])[1];
      // node-config ("config" package): its settings come from config/default.json and the like. Kept out of git
      // (they often hold secrets), CI and the image don't have them, and config.get() throws at startup.
      const pdepsProd = pj ? Object.assign({}, pj.dependencies) : {};
      const usesCfg = pdepsProd.config && paths.some(p => files[p] != null && /\.[cm]?[jt]s$/.test(p) && !/(^|\/)node_modules\//.test(p) && /require\(\s*['"]config['"]\s*\)|from\s+['"]config['"]/.test(files[p]));
      if (usesCfg) {
        const ign = gitIgnored(txt('.gitignore'));
        const cfgs = paths.filter(p => /^config\/(default|production|custom-environment-variables)(\.[\w-]+)?\.(json5?|ya?ml|[cm]?js|ts|toml|properties|hjson|xml)$/.test(p));
        if (!cfgs.some(p => !ign(p))) {
          const keys = [...new Set(paths.filter(p => files[p] != null && /\.[cm]?[jt]s$/.test(p)).flatMap(p => [...files[p].matchAll(/\bconfig\.(?:get|has)\(\s*['"]([\w.-]+)['"]/g)].map(m => m[1])))];
          const which = cfgs.length ? cfgs.join(', ') + (cfgs.length > 1 ? ' are' : ' is') + ' in .gitignore' : 'There is no config/default.json';
          no('startup', 'Settings file not in the repository', which + ', and your app reads its settings with the config package' + (keys.length ? ' (' + keys.slice(0, 4).join(', ') + (keys.length > 4 ? ' and ' + (keys.length - 4) + ' more' : '') + ')' : '') + '. CI and the image only have what is committed, so config.get() stops the app at startup.',
            'Commit config/default.json without secret values, and add config/custom-environment-variables.json mapping each setting to an environment variable (for example {"' + (keys[0] || 'mongoURI') + '": "' + (keys[0] || 'mongoURI').replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[.-]/g, '_').toUpperCase() + '"}). Then set those variables where the app runs, secrets as secrets.');
        }
      }
      const dmn = c.start === 'npm start' && daemonStart(pj && pj.scripts && pj.scripts.start);
      if (dmn) no('startup', 'Start script runs ' + dmn.tool + ' in the background', 'Your start script (' + pj.scripts.start + ') hands the app to ' + dmn.tool + ', which runs it in the background and returns. In a container the main process then ends, and the container stops before it answers.',
        dmn.file ? 'Set the start command under Customize to node ' + dmn.file + ' (the platform restarts the container if it stops, as ' + dmn.tool + ' would).' : 'Set the start command under Customize to node and your app\'s main file, or use pm2-runtime, which stays in the foreground.');
      if (devTool) {
        // listed in dependencies (not devDependencies), the tool is in the image: it runs, but isn't meant for production
        const inImage = !!pdepsProd[{ 'webpack serve': 'webpack', 'next dev': 'next', 'nuxt dev': 'nuxt' }[devTool] || devTool];
        warn('startup', 'Start script runs ' + devTool, 'Your start script (' + pj.scripts.start + ') runs ' + devTool + ', a development tool' + (inImage ? '' : ' that isn\'t installed in the image (only production dependencies are)') + '. Set the start command to run the built app, such as node dist/server.js.', { blocks: !inImage });
      }
      const meta = ['@remix-run/node', '@remix-run/serve', '@sveltejs/kit', 'nuxt', 'astro', 'gatsby', '@react-router/serve', 'solid-start', '@solidjs/start'].find(d => pdeps[d]);
      const server = ['express', 'next', '@nestjs/core', 'fastify', 'koa', '@hapi/hapi', 'hono'].some(d => pdeps[d]);
      if (pdeps['@sveltejs/kit'] && !pdeps['@sveltejs/adapter-node']) no('build', 'SvelteKit without adapter-node', 'SvelteKit runs as a server only with @sveltejs/adapter-node; ' + (pdeps['@sveltejs/adapter-auto'] ? 'adapter-auto' : 'this adapter') + ' builds for a hosting platform instead.', 'Install @sveltejs/adapter-node and use it in svelte.config.js, then start with node build.');
      else if (meta) warn('startup', 'No PipelinePass framework for ' + meta.replace(/^@|\/.*$/g, '').replace(/^remix-run$/, 'Remix').replace(/^sveltejs$/, 'SvelteKit'), 'Built as "Other": npm run build, then npm start. Check that npm start runs the production server and listens on PORT.');
      else if (!server && (pdeps['react-scripts'] || pdeps.vite || pdeps['@angular/core'] || pdeps['@vue/cli-service']) && !(pj && pj.scripts && /\bnode\b/.test(pj.scripts.start || '')))
        no('structure', 'A static front end', 'This looks like a front end that builds to static files (' + ['react-scripts', 'vite', '@angular/core', '@vue/cli-service'].filter(d => pdeps[d]).join(', ') + '), with no server. PipelinePass deploys server apps.', 'Serve the built files from a server app (Express, say), or use a static host.');
    }
    // Python: pyRun is what the image installs, pyOther the requirement lists it doesn't (dev groups, other files)
    let pyRun = [], pyOther = [], pySrc = '', pyMod = '', pyEntry = '';
    if (lang === 'python') {
      const pyp = txt('pyproject.toml'), pep621 = /^\[project\]\s*$/m.test(pyp), P = pyProject(pyp);
      const dynDeps = pep621 && /^dynamic\s*=\s*\[[^\]]*["']dependencies["']/m.test(pyp);
      // a requirements file with the ones it includes (-r base.txt, found from the including file)
      const lines = p => txt(p).replace(/\\\r?\n/g, ' ').split(/\r?\n/).map(l => l.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean);
      const used = new Set(), bad = [], open = (p, via) => {
        if (via.includes(p)) { bad.push({ kind: 'loop', from: via[via.length - 1], to: p }); return []; }
        if (used.has(p) || files[p] == null) return [];
        used.add(p);
        return lines(p).flatMap(l => {
          const inc = reqIncludes(p, l)[0]; if (!inc) return [l];
          // an address is fetched by pip; a folder the scan skips can't be judged
          if (inc.url || /(^|\/)\./.test(inc.to) || inc.to && !paths.includes(inc.to) && (scan.incomplete && scan.incomplete.paths || inc.to.split('/').slice(0, -1).some(d => RD_PRUNE.test(d)))) bad.push({ kind: 'unknown', from: p, to: inc.raw });
          else if (!inc.to || !paths.includes(inc.to)) bad.push({ kind: 'missing', from: p, to: inc.raw });
          else if (!/^requirements/.test(inc.to)) bad.push({ kind: 'outside', from: p, to: inc.to });
          return inc.to && !inc.constraint ? open(inc.to, via.concat(p)) : [];
        });
      };
      const DEVREQ = /(^|[\/_.-])(dev|devel|development|test|tests|testing|lint|docs?|ci|local|typing|mypy|build|translations)([_.-]|$)/i;
      const reqFiles = paths.filter(p => files[p] != null && /^(requirements[\w.-]*\.txt|requirements\/[\w.-]+\.txt)$/.test(p));
      // the file in requirements/ a deploy would use
      const reqDir = ['production', 'prod', 'base', 'main', 'common', 'requirements'].map(n => 'requirements/' + n + '.txt').find(p => reqFiles.includes(p));
      const pipf = txt('Pipfile').split(/^\[/m), pipSec = n => { const x = pipf.find(z => z.startsWith(n + ']')) || ''; return [...x.matchAll(/^\s*["']?([A-Za-z0-9][\w.-]*)["']?\s*=/gm)].map(m => m[1]); };
      if (has('requirements.txt')) pyRun = open('requirements.txt', []);
      else if (pep621 && !dynDeps) pyRun = P.deps;
      else if (reqDir) pyRun = open(reqDir, []);
      else pyRun = P.poetry.length ? P.poetry : has('Pipfile') ? pipSec('packages') : P.deps;
      const badReq = has('requirements.txt') ? bad.slice() : [];
      for (const p of reqFiles) if (!used.has(p)) pyOther.push({ from: p, dev: DEVREQ.test(p.replace(/\.txt$/, '')), lines: lines(p) });
      for (const [k, v] of Object.entries(P.groups)) pyOther.push({ from: 'the ' + k + ' dependencies in pyproject.toml', dev: true, lines: v });
      if (has('requirements.txt') && P.deps.length) pyOther.push({ from: 'pyproject.toml', dev: false, lines: P.deps });
      if (has('Pipfile')) pyOther.push({ from: 'the dev packages in Pipfile', dev: true, lines: pipSec('dev-packages') });
      const some3 = v => v.slice(0, 3).join(', ') + (v.length > 3 ? ' and ' + (v.length - 3) + ' more' : '');
      const uvx = 'uv export --frozen --no-dev --no-emit-project --no-hashes --emit-index-url --emit-find-links -o requirements.txt';

      // ---- the files requirements.txt includes: pip needs every one of them, in both steps of the image build. The
      // second step has requirements.txt and what is beside it named requirements*, such as the requirements/ folder
      const br = k => badReq.filter(x => x.kind === k), brs = k => some3(br(k).map(x => x.to + ' (in ' + x.from + ')'));
      if (br('missing').length) no('dependencies', 'Requirements file not found', brs('missing') + ' is included, and isn\'t in this project. pip stops when it can\'t open it.', 'Commit the file, or remove the line that includes it.');
      if (br('loop').length) no('dependencies', 'Requirements files include each other', some3(br('loop').map(x => x.from + ' includes ' + x.to)) + ', which already includes it. pip stops on that.', 'Remove one of the two -r lines.');
      if (br('outside').length) no('dependencies', 'Requirements file outside requirements/', brs('outside') + ' is included. The image build keeps only requirements.txt and the requirements/ folder for its last step, so pip can\'t open it there.', 'Move ' + br('outside')[0].to.split('/').pop() + ' into requirements/ and include it from there.');
      if (br('unknown').length) warn('dependencies', 'Requirements file not checked', brs('unknown') + ' is included, and this scan can\'t read it: check the packages it lists yourself.');

      // ---- packages the image can't get: from Git (it has no git), from a folder of the project (the packages are
      // installed before the source is copied), or from a registry that asks for a login
      const git = pyRun.filter(l => /(^|[\s@])(git\+|git@|git:\/\/)/.test(l)), ssh = git.filter(l => /git\+ssh:|git@/.test(l));
      const gname = l => pyName(l.replace(/^(-e|--editable)[\s=]+/, '').replace(/^git\+.*/, '')) || ((l.match(/[#&]egg=([\w.-]+)/) || l.match(/\/([\w.-]+?)(?:\.git)?(?:[@#].*)?$/) || [])[1] || 'a package');
      if (git.length) warn('dependencies', ssh.length ? 'Packages from private Git repositories' : 'Packages from Git', some3(git.map(gname)) + (git.length > 1 ? ' are' : ' is') + ' installed from a Git address. The image that installs your packages has no git' + (ssh.length ? ', and no key for a private repository' : '') + ', so the build stops there. Use a published version' + (ssh.length ? ', or a package registry.' : ', or the address of a release archive (https://github.com/<owner>/<repo>/archive/<tag>.tar.gz).'), { blocks: true });
      const local = pyRun.filter(l => /^(-e|--editable)[\s=]+(?!git)|^\.{0,2}\/|^\.$|^\.\[|@\s*file:/.test(l));
      if (local.length) warn('dependencies', 'Packages from a folder of this project', some3(local.map(l => l.replace(/^(-e|--editable)[\s=]+/, ''))) + (local.length > 1 ? ' are' : ' is') + ' installed from a local folder. The image installs your packages before it copies your source, so that folder isn\'t there and the build stops. Remove the line and import the code from your source folder, or publish the package.', { blocks: true });
      const opt = pyRun.map(l => l.match(/^(?:-i|--index-url|--extra-index-url|-f|--find-links)[\s=]+(\S+)/)).filter(Boolean).map(m => m[1]);
      const priv = opt.filter(u => RD_PRIVATE_INDEX.test(u)), host = u => bareUrl(u).replace(/^\w+:\/\//, '').replace(/\/.*$/, '').replace(/^\$\{?\w+\}?@?/, '') || 'an address set by a variable';
      if (priv.length) warn('dependencies', 'Private package registry', 'Your requirements install from ' + some3([...new Set(priv.map(host))]) + ', which asks for a login. The generated build passes no credentials to it, so installing stops there. PipelinePass can\'t set that up yet: use packages from a public registry, or add a build secret to the Dockerfile yourself.', { blocks: true });
      const odd = opt.filter(u => !priv.includes(u) && !RD_PUBLIC_INDEX.test(u.replace(/\/?$/, '/')));
      if (odd.length) warn('dependencies', 'Packages from another registry', 'Your requirements also install from ' + some3([...new Set(odd.map(host))]) + '. The build can use it only if it is public: check that it doesn\'t ask for a login.');

      // ---- the start command: which module it names, and where that file is
      // While the developer still has to choose, no file is the one that starts
      pyMod = asking ? '' : pyStart(c.start).mod;
      const dirOpt = (c.start.match(/(?:--app-dir|--pythonpath|--chdir)[\s=]+(\S+)/) || [])[1], root = dirOpt ? dirOpt.replace(/^\.\//, '').replace(/\/?$/, '/').replace(/^\.\/$/, '') : '';
      const at = r => pyMod && [r + pyMod.replace(/\./g, '/') + '.py', r + pyMod.replace(/\./g, '/') + '/__init__.py'].find(p => paths.includes(p)) || '';
      pyEntry = at(root); pySrc = !pyEntry && !dirOpt && !/PYTHONPATH/.test(c.start) && at('src/') ? 'src/' : '';
      if (pySrc) warn('startup', 'src layout', 'The start command runs ' + pyMod + ', which is in src/. The container runs from the folder above it, where Python can\'t import it ("No module named ' + pyMod.split('.')[0] + '"). ' + (/^uvicorn/.test(c.start) ? 'Add --app-dir src' : 'Add --pythonpath src') + ' to the start command under Customize.', { blocks: true });
      // Imported when it starts, and listed only where the image doesn't install from
      const DIST = { yaml: 'pyyaml', pil: 'pillow', cv2: 'opencv-python', dotenv: 'python-dotenv', sklearn: 'scikit-learn', bs4: 'beautifulsoup4', jwt: 'pyjwt', jose: 'python-jose' };
      const runs = new Set(pyRun.map(pyName)), ent = pyEntry || at('src/');
      if (ent && files[ent] != null) {
        const miss = [];
        // compiled files (pip-compile, uv export) say which package brings each one: "# via flask"
        const brought = new Set(runs);
        for (const o of pyOther) {
          const by = new Map(); let cur = '';
          for (const l of (files[o.from] || '').split(/\r?\n/)) {
            const h = l.match(/^([A-Za-z0-9][\w.-]*)/), v = l.match(/#\s*(?:via\s+)?([A-Za-z0-9][\w.-]*)\s*$/);
            if (h) cur = pyName(h[1]);
            if (cur && v && (/#\s*via\s/.test(l) || /^\s+#\s/.test(l)) && pyName(v[1]) !== 'via') by.set(cur, (by.get(cur) || []).concat(pyName(v[1])));
          }
          for (let n = -1; n !== brought.size;) { n = brought.size; for (const [k, ps] of by) if (ps.some(x => brought.has(x))) brought.add(k); }
        }
        for (const m of files[ent].matchAll(/^(?:from\s+([A-Za-z]\w*)[\w.]*\s+import\b|import\s+([A-Za-z]\w*))/gm)) {
          const top = m[1] || m[2], d = DIST[top.toLowerCase()] || pyName(top);
          if (brought.has(d) || miss.some(x => x.d === d) || paths.some(p => new RegExp('^(src/)?' + top + '(\\.py$|/)').test(p))) continue;
          const o = pyOther.find(x => x.lines.some(l => pyName(l) === d)); if (o) miss.push({ d, from: o.from });
        }
        // the framework itself, with nothing installed that is known to bring it: the app can't start
        const gone = miss.some(x => x.d === c.fw) && ![...runs].some(n => n.includes(c.fw) || /^(gradio|connexion|dash|mlflow|apache-|locust|prefect|litellm|chainlit)/.test(n));
        if (miss.length) warn('dependencies', 'Packages the image doesn\'t install', ent + ' imports ' + some3(miss.map(x => x.d)) + ', listed only in ' + some3([...new Set(miss.map(x => x.from))]) + '. The image installs ' + (has('requirements.txt') ? 'requirements.txt' : 'the main dependencies') + ' only, so ' + (gone ? '' : 'unless another package brings ' + (miss.length > 1 ? 'them' : 'it') + ', ') + 'the app stops with "No module named". Add ' + (miss.length > 1 ? 'them' : 'it') + ' there.', { blocks: gone });
      }
      if (!has('requirements.txt') && pep621 && !dynDeps) {
        add('Project', 'Dependencies from pyproject.toml', 'ready', 'The build installs what its [project] table lists' + (pyp.match(/^\[project\.optional-dependencies\]|^\[dependency-groups\]/m) ? ', and the CI tests add your test and dev extras.' : '.'), 'dependencies');
        const lock = ['uv.lock', 'poetry.lock', 'pdm.lock'].find(has), main = (P.indexes.find(x => x.main) || {}).url || '';
        // Packages the project gets from somewhere else than PyPI. pip, which installs them here, doesn't read uv's sources.
        const direct = P.deps.map(pyName).filter(n => P.sources[n]).map(n => { const x = P.sources[n], ix = P.indexes.find(i => i.name === x.at); return { name: n, kind: x.kind, at: x.kind === 'index' ? (ix || {}).url || x.at : x.at }; });
        const locked = uvElsewhere(txt('uv.lock'), main).filter(x => !direct.some(d => d.name === x.name)), other = direct.concat(locked);
        const named = other.map(x => x.name + (/^(path|directory|workspace|editable|virtual)$/.test(x.kind) ? ' (a folder of this project)' : x.at ? ' (' + (x.kind === 'git' ? 'Git, ' : '') + host(x.at) + ')' : ''));
        if (other.length) {
          const loc = other.some(x => /^(path|directory|workspace|editable|virtual)$/.test(x.kind)), g2 = other.some(x => x.kind === 'git'), pv2 = other.some(x => RD_PRIVATE_INDEX.test(x.at));
          warn('dependencies', 'Packages from outside PyPI', 'Your project gets ' + some3(named) + ' from ' + (other.length > 1 ? 'places' : 'a place') + ' only uv reads. The build uses pip, which looks for ' + (other.length > 1 ? 'them' : 'it') + ' on PyPI: it can stop there, or install a different package with the same name. '
            + (loc || g2 || pv2 ? 'PipelinePass can\'t install packages from ' + [loc ? 'a folder of the project' : '', g2 ? 'Git' : '', pv2 ? 'a registry with a login' : ''].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' or $1') + ' yet: publish ' + (other.length > 1 ? 'them' : 'it') + ' to a public registry, or write your own Dockerfile.' : 'Export a requirements.txt that keeps these addresses, and commit it: ' + (has('uv.lock') ? uvx : uvx.replace(' --frozen', '')) + '.'));
        }
        if (lock && !(other.length && lock === 'uv.lock')) warn('dependencies', 'Lockfile not used', 'The build installs the version ranges in pyproject.toml, not the exact versions in ' + lock + '. For those, export a requirements.txt from it and commit it' + (lock === 'uv.lock' ? ': ' + uvx + '.' : '.'));
        // exact versions kept in requirements/, next to the ranges in pyproject.toml
        const pins = reqDir ? open(reqDir, []).filter(l => /^[\w.-]+(\[[^\]]*\])?\s*==/.test(l)).length : 0;
        if (!lock && pins) warn('dependencies', 'Pinned versions not used', reqDir + ' pins ' + pins + ' versions, and the build installs the ranges in pyproject.toml instead. To use the pins, add a requirements.txt with this one line: -r ' + reqDir);
      } else if (!has('requirements.txt')) {
        const tool = /\[tool\.poetry\]/.test(txt('pyproject.toml')) ? ['Poetry', 'poetry export -f requirements.txt --output requirements.txt --without-hashes']
          : has('uv.lock') ? ['uv', uvx]
          : has('Pipfile') ? ['Pipenv', 'pipenv requirements > requirements.txt']
          : ['pyproject.toml', 'pip-compile pyproject.toml -o requirements.txt'];
        if (reqDir) no('dependencies', 'requirements.txt', 'PipelinePass installs from a requirements.txt at the top of the project, and yours are in requirements/. Add a requirements.txt with this one line, and commit it: -r ' + reqDir, 'Add a requirements.txt with this line: -r ' + reqDir);
        else no('dependencies', 'requirements.txt', 'PipelinePass installs from requirements.txt, or from the [project] table in pyproject.toml, and this project has ' + (dynDeps ? 'its dependencies declared as dynamic in pyproject.toml' : 'only ' + (tool[0] === 'Pipenv' ? 'a Pipfile' : tool[0] === 'pyproject.toml' ? 'a pyproject.toml without a [project] table' : tool[0] + ' files')) + '. Generate one and commit it: ' + tool[1], 'Generate requirements.txt: ' + tool[1]);
      }
      // The version the project pins (runtime.txt, .python-version, its Dockerfile) and the lowest its pyproject.toml
      // allows (requires-python = ">=3.13"), against the version this pipeline builds with (c.pyver)
      const pv = ((txt('runtime.txt').match(/python-(\d+\.\d+)/) || [])[1]) || ((txt('.python-version').match(/^(\d+\.\d+)/m) || [])[1]) || ((txt('Dockerfile').match(/^FROM\s+python:(\d+\.\d+)/mi) || [])[1]);
      const rq = (pyp.match(/^requires-python\s*=\s*["'][^"']*?>=?\s*3\.(\d+)/m) || [])[1], cur = +c.pyver.split('.')[1], top = +PYVERS[PYVERS.length - 1].split('.')[1];
      if (rq && +rq > top) no('dependencies', 'Python 3.' + rq, 'Your pyproject.toml requires Python 3.' + rq + ' or newer (requires-python); PipelinePass builds with Python up to ' + PYVERS[PYVERS.length - 1] + '.', 'Allow Python ' + PYVERS[PYVERS.length - 1] + ' in requires-python, or wait for a newer Python in PipelinePass.');
      else if (rq && +rq > cur) no('dependencies', 'Python 3.' + rq + ' required', 'Your pyproject.toml requires Python 3.' + rq + ' or newer (requires-python), and this pipeline builds with Python ' + c.pyver + ': pip would refuse to install it.', 'Choose Python 3.' + rq + ' under Customize.');
      if (pv) {
        const m = +pv.split('.')[1];
        const where = txt('runtime.txt').includes(pv) ? 'runtime.txt' : txt('.python-version').startsWith(pv) ? '.python-version' : 'your Dockerfile';
        if (m < 9) no('dependencies', 'Python ' + pv, 'Your project targets Python ' + pv + ' (' + where + '); PipelinePass builds with Python ' + c.pyver + ', where packages pinned for ' + pv + ' usually don\'t install.', 'Update the pinned packages for Python ' + c.pyver + ', or wait for a Python ' + pv + ' option.');
        else if (m !== cur && !(rq && +rq > cur)) warn('dependencies', 'Python ' + pv, 'Your project targets Python ' + pv + ' (' + where + '); this pipeline builds with Python ' + c.pyver + (PYVERS.includes(pv) ? ': choose ' + pv + ' under Customize to match.' : '. Check that your pinned packages install there.'));
      }
    }
    if (lang === 'java' || c.lang === 'java') {
      const pom = txt('pom.xml');
      if (/<packaging>\s*pom\s*<\/packaging>/.test(pom) && /<modules>/.test(pom)) no('structure', 'Multi-module Maven', 'This pom.xml builds several modules (' + (pom.match(/<module>([^<]+)<\/module>/g) || []).map(x => x.replace(/<\/?module>/g, '')).slice(0, 4).join(', ') + '). PipelinePass builds a single-module project.', 'Drop the folder of the module that runs (if it builds on its own), or wait for multi-module support.');
      if (/<packaging>\s*war\s*<\/packaging>/.test(pom)) no('build', 'WAR packaging', 'This project builds a .war; the PipelinePass image runs a .jar (java -jar).', 'Package as a jar (Spring Boot builds an executable jar by default).');
      const jv = +((pom.match(/<(?:java\.version|maven\.compiler\.release|maven\.compiler\.target)>\s*(\d+)/) || [])[1] || (txt('build.gradle') + txt('build.gradle.kts')).match(/(?:sourceCompatibility\s*=\s*(?:JavaVersion\.VERSION_)?['"]?|languageVersion(?:\.set\()?\s*=?\s*JavaLanguageVersion\.of\()(\d+)/)?.[1] || 0);
      if (jv > 21) no('build', 'Java ' + jv, 'Your build targets Java ' + jv + '; PipelinePass builds with Java 21.', 'Target Java 21, or wait for a newer Java in PipelinePass.');
      const gw = (txt('gradle/wrapper/gradle-wrapper.properties').match(/gradle-(\d+)\.(\d+)/) || []);
      if (gw[1] && (+gw[1] < 8 || (+gw[1] === 8 && +gw[2] < 5))) no('build', 'Gradle ' + gw[1] + '.' + gw[2], 'Your Gradle wrapper is ' + gw[1] + '.' + gw[2] + ', which can\'t run on Java 21 (it needs Gradle 8.5 or newer).', 'Upgrade the wrapper: ./gradlew wrapper --gradle-version 8.14');
    }

    // ---- services it connects to
    const depNames = new Set(), allDeps = new Set();  // what the app is installed with; that and its dev and test packages
    if (lang === 'python') {
      // only what the image installs: a test tool's or a dev group's package isn't something the app needs
      const req = pyRun.join('\n');
      // An exact Django pin too old for the Python it's built with. It fails at startup where it imports a module
      // Python removed: distutils (gone in 3.12, used before Django 3.2) and cgi (gone in 3.13, used before 4.1).
      // Past the newest Python Django supports officially (its own table) it may run: a note, not a stop.
      const dj = req.match(/^\s*["']?django\s*(?:==|~=)\s*(\d+)\.(\d+)/im);
      if (dj) {
        const dv = +dj[1] + +dj[2] / 10, py = +c.pyver.split('.')[1], name = 'Django ' + dj[1] + '.' + dj[2] + ' on Python ' + c.pyver;
        const maxPy = dv < 2.2 ? 7 : dv < 3.2 ? 9 : dv < 4.1 ? 10 : dv < 4.2 ? 11 : dv < 5.1 ? 12 : dv < 5.2 ? 13 : 14;
        const gone = dv < 3.2 ? 'distutils, removed in Python 3.12' : dv < 4.1 && py >= 13 ? 'cgi, removed in Python 3.13' : '';
        if (gone) no('startup', name, 'Your requirements pin Django ' + dj[1] + '.' + dj[2] + ', which imports ' + gone + ': it fails at startup on Python ' + c.pyver + (py > 12 ? '' : ' (PipelinePass builds with 3.12 at the oldest)') + '.', 'Upgrade Django to 4.2 or newer (a long-term support release), then check your other pinned packages.');
        else if (py > maxPy) warn('startup', name, 'Your requirements pin Django ' + dj[1] + '.' + dj[2] + ', which supports Python up to 3.' + maxPy + ' officially; this pipeline builds with Python ' + c.pyver + '. It may run, but isn\'t supported there: upgrade Django' + (maxPy >= 12 && py > maxPy ? ', or choose Python 3.' + maxPy + ' under Customize' : ' (to 4.2 or newer)') + '.');
      }
      for (const [set, lines] of [[depNames, pyRun], [allDeps, pyRun.concat(pyOther.flatMap(x => x.lines))]])
        for (const l of lines) { const n = pyName(l), x = (l.match(/^\s*[\w.-]+\s*(\[[^\]]*\])/) || [])[1]; if (n) { set.add(n); if (x) set.add(n + x.toLowerCase().replace(/\s/g, '')); } }
    }
    if (lang === 'node') Object.keys(pdeps).forEach(d => depNames.add(d));
    // go.mod: direct requirements only (an "// indirect" one comes with a library, a migration tool's drivers say)
    if (lang === 'go') for (const m of txt('go.mod').matchAll(/^\s*(?:require\s+)?([\w.\-]+\.[a-z]+\/[\w.\-/]+)\s+v\S+[ \t]*(\/\/\s*indirect)?/gm)) if (!m[2]) depNames.add(m[1].replace(/\/v\d+$/, ''));
    if (c.lang === 'java') {
      for (const m of txt('pom.xml').matchAll(/<artifactId>([\w.-]+)<\/artifactId>/g)) depNames.add(m[1]);
      for (const m of (txt('build.gradle') + txt('build.gradle.kts')).matchAll(/["']([\w.-]+):([\w.-]+)(?::[\w.-]+)?["']/g)) { depNames.add(m[1] + ':' + m[2]); depNames.add(m[2]); }
    }
    const compose = paths.filter(p => /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(p)).map(txt).join('\n');
    const images = [...compose.matchAll(/^\s*image:\s*["']?([\w./-]+)/gm)].map(m => m[1]);
    let appjson = {}; try { appjson = has('app.json') ? JSON.parse(txt('app.json')) : {}; } catch (x) { appjson = {}; }
    const addons = (appjson.addons || []).map(a => (typeof a === 'string' ? a : a.plan || '').toLowerCase());
    const spring = paths.filter(p => /(^|\/)src\/main\/resources\/application\.(properties|ya?ml)$/.test(p)).map(txt).join('\n');
    const prisma = paths.filter(p => /schema\.prisma$/.test(p)).map(txt).join('\n').match(/datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(\w+)"/);
    const services = [];
    for (const s of RD_SERVICES) {
      const why = [];
      const dep = (s.deps[c.lang] || []).find(d => depNames.has(d) || [...depNames].some(n => n.startsWith(d + '/')));
      if (dep) why.push(dep + ' in ' + ({ python: has('requirements.txt') ? 'requirements.txt' : has('pyproject.toml') ? 'pyproject.toml' : 'Pipfile', node: 'package.json', go: 'go.mod', java: has('pom.xml') ? 'pom.xml' : 'build.gradle' })[c.lang]);
      if (s.jdbc && s.jdbc.test(spring)) why.push('a ' + s.label + ' URL in application settings');
      if (s.prisma && prisma && s.prisma.test(prisma[1])) why.push('Prisma\'s datasource');
      const img = images.find(i => s.image.test(i)); if (img) why.push('your compose file runs ' + img);
      if (addons.some(a => s.addon.test(a))) why.push('an add-on in app.json');
      if (why.length) services.push({ id: s.id, label: s.label, env: s.env, why });
    }
    // Java apps often ship drivers for optional profiles while their default settings use an in-memory database
    // (H2, HSQLDB): then there is nothing to connect for a first deploy.
    const inMem = c.lang === 'java' && ['h2', 'hsqldb', 'derby', 'com.h2database:h2', 'org.hsqldb:hsqldb'].some(d => depNames.has(d)) && !/jdbc:(postgresql|mysql|mariadb):/.test(spring);
    if (inMem) {
      const opt = services.filter(s => s.id === 'postgres' || s.id === 'mysql');
      if (opt.length) add('Services', 'In-memory database by default', 'info', 'Drivers for ' + opt.map(s => s.label).join(' and ') + ' are included, but your default settings use an in-memory database, so a first deploy needs nothing connected. Its data is lost on every restart: connect a database server for production.');
      opt.forEach(s => services.splice(services.indexOf(s), 1));
    }
    // Python's sqlite3 is in the standard library, so it shows in the code, not the dependencies
    const pySqlite = c.lang === 'python' && paths.some(p => p.endsWith('.py') && files[p] != null && !/(^|\/)tests?\//.test(p) && /^\s*import sqlite3\b|^\s*from sqlite3 import|sqlite:\/\/\/(?!:memory:)|["']django\.db\.backends\.sqlite3["']/m.test(files[p]));
    if (prisma && prisma[1] === 'sqlite' || pySqlite || ['sqlite3', 'better-sqlite3', 'github.com/mattn/go-sqlite3', 'modernc.org/sqlite', 'sqlite-jdbc'].some(d => depNames.has(d)))
      add('Services', 'SQLite', 'config', 'Your app keeps data in a SQLite file. In a container that file is lost on every deploy unless it lives on a volume; for production, connect a database server.', 'config', { advice: true });

    // ---- tables: the image starts the app, it doesn't create its tables. A project that creates them with a
    // separate step (migrations, a script, a CLI command) needs that step run against the production database
    // before the first request, or it fails with "no such table" / "relation does not exist".
    const tableStep = (() => {
      const code = p => files[p] != null && !/(^|\/)(tests?|__tests__|spec)\//.test(p);
      const setupScript = paths.find(p => /^(create_db|init_db|create_tables|setup_db|db_init|initdb|create_database)\.py$/.test(p));
      if (lang === 'python') {
        // the app creates them itself when it starts: create_all() outside the setup script and the tests
        const selfCreates = paths.some(p => p.endsWith('.py') && p !== setupScript && code(p) && /\bcreate_all\(/.test(files[p]));
        if (c.fw === 'django' && paths.some(p => /(^|\/)migrations\/0001_[\w]+\.py$/.test(p))) return ['python manage.py migrate', 'Django migrations'];
        if (has('alembic.ini')) return ['alembic upgrade head', 'Alembic migrations'];
        if (has('migrations/alembic.ini') || paths.some(p => p.endsWith('.py') && code(p) && /\bfrom flask_migrate import|\bimport flask_migrate\b/.test(files[p]))) return ['flask db upgrade', 'Flask-Migrate migrations'];
        if (selfCreates) return null;
        if (setupScript) return ['python ' + setupScript, setupScript];
        const cli = paths.filter(p => p.endsWith('.py') && code(p)).map(p => (files[p].match(/\.command\(\s*["']([\w-]*(?:init|create)[\w-]*db[\w-]*|init-db|initdb)["']/) || [])[1]).find(Boolean);
        if (cli) return ['flask ' + cli, 'its ' + cli + ' command'];
      }
      if (lang === 'node') {
        const sc = (pj && pj.scripts) || {};
        if (paths.some(p => /(^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/.test(p))) return ['npx prisma migrate deploy', 'Prisma migrations'];
        if (sc['db:migrate'] || sc.migrate) return ['npm run ' + (sc['db:migrate'] ? 'db:migrate' : 'migrate'), 'its migrate script'];
        if (paths.some(p => /^knexfile\.[cm]?[jt]s$/.test(p))) return ['npx knex migrate:latest', 'knex migrations'];
      }
      return null;
    })();
    if (tableStep) add('Services', 'Database tables', 'config', 'Your project creates its tables with ' + tableStep[1] + '. The container starts the app but doesn\'t run that, so until it has run against the database the app uses, requests fail ("no such table"). Run it once before the first request, and again after a deploy that adds migrations: `' + tableStep[0] + '` (a release step, or your platform\'s one-off command).');

    // ---- settings it reads from the environment (names only)
    const env = new Map();
    // cond: read only on some path (inside an if, or in a settings module for one platform), so it may not be needed
    const note = (name, file, def, how, cond) => {
      if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name) || RD_SKIP.test(name)) return;
      const e = env.get(name) || { name, files: [], def: true, how: new Set(), cond: true };
      if (!e.files.includes(file) && e.files.length < 3) e.files.push(file);
      // a default in the code wins over a listing in .env.example or app.json
      if (how === 'code' && def) e.anyDefault = true;
      e.def = how === 'code' && def ? (e.codeDef = true) : how === 'example' && e.codeDef ? e.def : !e.codeDef && e.def && def; e.how.add(how); if (!def) e.cond = e.cond && !!cond; env.set(name, e);
    };
    const src = paths.filter(p => files[p] != null && !/(^|\/)(tests?|__tests__|spec|e2e|cypress|testdata|fixtures|docs?|examples?|_example|migrations|scripts)\//.test(p) && !/(_test\.go|\.test\.[jt]sx?|\.spec\.[jt]sx?|test_[\w]+\.py|_tests?\.py|conftest\.py)$/.test(p));
    for (const p of src) {
      const t = files[p];
      if (/\.py$/.test(p)) {
        // In a settings file an indented line is inside an if; a settings module for one platform is used only there
        const settings = /settings/.test(p), alt = /(^|\/)(settings\/(?!base|common|__init__|settings|default)\w+|production|prod|deployment|azure|heroku|aws|gcp)\.py$/.test(p);
        // conditional: any enclosing block (the lines above with less indentation) is an if/elif/else/except
        const cnd = i => {
          if (alt) return true;
          if (!settings) return false;
          const lines = t.slice(0, i).split('\n'); let ind = lines.pop().match(/^\s*/)[0].length;
          for (let k = lines.length - 1; k >= 0 && ind > 0; k--) {
            const l = lines[k], n = l.match(/^\s*/)[0].length;
            if (!l.trim() || l.trim().startsWith('#') || n >= ind) continue;
            if (/^\s*(if|elif|else|except)\b/.test(l)) return true;
            ind = n;
          }
          return false;
        };
        const lineAt = i => t.slice(t.lastIndexOf('\n', i - 1) + 1, i), comment = i => /^\s*#/.test(lineAt(i));
        // Always run when the file is imported: at the top level or in a class body, not in a function, a condition or a try
        const always = i => {
          if (alt || /\blambda\b/.test(lineAt(i))) return false;
          const lines = t.slice(0, i).split('\n'); let ind = lines.pop().match(/^\s*/)[0].length;
          if (/^\s*(def|async|try|except)\b/.test(lineAt(i))) return false;
          for (let k = lines.length - 1; k >= 0 && ind > 0; k--) {
            const l = lines[k], n = l.match(/^\s*/)[0].length;
            if (!l.trim() || l.trim().startsWith('#') || n >= ind) continue;
            if (/^\s*(if|elif|else|except|finally|try|def|async|while|for|match|case)\b/.test(l)) return false;
            ind = n;
          }
          const end = t.indexOf('\n', i);
          return !/\bif\b.*\belse\b/.test(t.slice(i, end < 0 ? t.length : end));  // X["A"] if "A" in X else ...
        };
        // Given a value by the code itself before it's read: os.environ.setdefault("X", ...) or os.environ["X"] = ...,
        // always run, or run when it is missing. For a settings file, wsgi.py and asgi.py run first.
        const fills = (name, text, upTo) => [...text.slice(0, upTo).matchAll(new RegExp('^([ \\t]*)os\\.environ(?:\\.setdefault\\(\\s*[\'"]' + name + '[\'"]\\s*,|\\s*\\[\\s*[\'"]' + name + '[\'"]\\s*\\]\\s*=(?!=))', 'gm'))]
          .some(m => !m[1] || new RegExp('(^|\\n)if\\s+(not\\s+os\\.(environ\\.get|getenv)\\(\\s*[\'"]' + name + '[\'"]\\s*\\)|[\'"]' + name + '[\'"]\\s+not\\s+in\\s+os\\.environ)\\s*:\\s*\\n$').test(text.slice(0, m.index)));
        // Only the file the start command runs counts, up to where it loads the settings: another wsgi.py or asgi.py
        // (the one that isn't started, another project's) never runs
        const ent = settings && pyEntry && pyEntry !== p ? files[pyEntry] : null;
        const loads = ent == null ? -1 : ent.search(/get_[aw]sgi_application\s*\(\s*\)|\bdjango\.setup\s*\(|^\s*(?:from\s+[\w.]*settings[\w.]*\s+import|from\s+[\w.]+\s+import\s+[^\n]*\bsettings\b|import\s+[\w.]*settings)\b/m);
        const filled = (name, i) => fills(name, t, i) || loads > 0 && fills(name, ent, loads);
        // A read that fails when the setting is missing. must: nothing elsewhere makes up for it
        const mandatory = (name, i) => {
          if (comment(i)) return;
          if (filled(name, i)) return note(name, p, true, 'code', false);
          note(name, p, false, 'code', cnd(i)); const e = env.get(name); if (!e) return;
          e.hard = true; if (!e.must && always(i)) e.must = p;
        };
        for (const m of t.matchAll(/\bos\.environ\s*\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\](?!\s*=(?!=))/g)) mandatory(m[1], m.index);
        for (const m of t.matchAll(/\bos\.(?:environ\.get|getenv)\(\s*['"]([A-Z][A-Z0-9_]*)['"]\s*(,\s*(?!None\s*\))[^)\s])?/g)) if (!comment(m.index)) note(m[1], p, !!m[2], 'code', cnd(m.index));
        // env("X"), config("X", default=...): the whole call, so a cast with its own brackets doesn't hide the default
        for (const m of t.matchAll(/(?<![\w.])(env|config)(?:\.(?:str|bool|int|float|list|json|url|db|db_url|cache|cache_url))?\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g)) {
          let n = 1, k = m.index + m[0].length; for (; k < t.length && n; k++) if (t[k] === '(') n++; else if (t[k] === ')') n--;
          const args = t.slice(m.index + m[0].length, k - 1);
          const scheme = m[1] === 'env' && new RegExp('\\bEnv\\([\\s\\S]*?\\b' + m[2] + '\\s*=\\s*\\(').test(t);  // Env(X=(str, "default"))
          if (/\bdefault\s*=/.test(args) || /^\s*,\s*(f?['"\d]|True\b|False\b|None\b)/.test(args) || scheme) { if (!comment(m.index)) note(m[2], p, true, 'code', cnd(m.index)); }
          else mandatory(m[2], m.index);
        }
        // A default pointing at a database on localhost doesn't exist in a container: the address is still needed
        for (const m of t.matchAll(/dj_database_url\.(config|parse)\(([^)]*)\)/g)) if (m[1] === 'config' && !( /default\s*=/.test(m[2]) && !/default\s*=\s*f?['"](postgres(ql)?|mysql|mariadb):\/\/[^'"]*@(localhost|127\.0\.0\.1|db|postgres|mysql)\b/.test(m[2]))) note((m[2].match(/env\s*=\s*['"](\w+)/) || [, 'DATABASE_URL'])[1], p, false, 'code', cnd(m.index));
        // The app stops when it's missing (if not os.getenv("X"): raise ...): needed, whatever block it's in
        for (const m of t.matchAll(/\bif\s+(?:not\s+)?os\.(?:getenv|environ\.get)\(\s*['"]([A-Z][A-Z0-9_]*)['"][^\n]*:\s*\n\s*raise\b/g)) if (!comment(m.index) && !filled(m[1], m.index)) { note(m[1], p, false, 'code', false); const e = env.get(m[1]); if (e && !e.must && always(m.index)) e.must = p; }
        if (/^\s*SECRET_KEY\s*=\s*['"][^'"]+['"]/m.test(t) && /settings/.test(p)) add('Settings', 'Django SECRET_KEY is written in settings.py', 'config', 'A secret key in the code is the same for everyone who can read it. Read it from the environment in production: SECRET_KEY = os.environ["SECRET_KEY"].', 'config', { advice: true });
      } else if (/\.(m?[jt]sx?|cjs)$/.test(p)) {
        for (const m of t.matchAll(/\bprocess\.env\.([A-Z][A-Z0-9_]*)\b(\s*(?:\|\||\?\?|!==?\s*undefined\s*\?))?/g)) note(m[1], p, !!m[2], 'code');
        for (const m of t.matchAll(/\bprocess\.env\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\](\s*(?:\|\||\?\?))?/g)) note(m[1], p, !!m[2], 'code');
        for (const m of t.matchAll(/\{([^{}]{1,400})\}\s*=\s*process\.env\b/g)) for (const part of m[1].split(',')) { const x = part.trim().match(/^([A-Z][A-Z0-9_]*)\s*(=)?/); if (x) note(x[1], p, !!x[2], 'code'); }
      } else if (/\.go$/.test(p)) {
        for (const m of t.matchAll(/\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]*)"\s*\)/g)) note(m[1], p, true, 'go');
        for (const m of t.matchAll(/`[^`]*\benv:"([A-Z][A-Z0-9_]*)((?:,\w+)*)"[^`]*`/g)) note(m[1], p, !(/required/.test(m[2]) || /\brequired:"true"/.test(m[0])) || /(envDefault|default):"/.test(m[0]), /\brequired:"true"|,required/.test(m[0]) ? 'code' : 'go');
      } else if (/\.(java|kt)$/.test(p)) {
        for (const m of t.matchAll(/\bSystem\.getenv\(\s*"([A-Z][A-Z0-9_]*)"\s*\)/g)) note(m[1], p, true, 'go');
      } else if (/application\.(properties|ya?ml)$/.test(p)) {
        for (const m of t.matchAll(/\$\{([A-Z][A-Z0-9_]*)(:[^}]*)?\}/g)) note(m[1], p, !!m[2], 'code');
      }
    }
    // A "default" that is a database on this machine or a compose service (postgresql://localhost/app, db:5432)
    // isn't one where the app is deployed: the setting is needed.
    const LOCALDB = /^(?:jdbc:)?(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp)(?:\+\w+)?:\/\/(?:[^@\/'"`}]*@)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|db|database|postgres|postgresql|mysql|mariadb|mongo|mongodb|redis|rabbitmq)\b/;
    for (const p of src) for (const m of files[p].matchAll(/os\.(?:environ\.get|getenv)\(\s*['"]([A-Z][A-Z0-9_]*)['"]\s*,\s*f?['"]([^'"]+)['"]|process\.env\.([A-Z][A-Z0-9_]*)\s*(?:\|\||\?\?)\s*['"`]([^'"`]+)['"`]|\$\{([A-Z][A-Z0-9_]*):([^}]+)\}/g)) {
      const name = m[1] || m[3] || m[5], val = m[2] || m[4] || m[6], e = env.get(name);
      if (e && LOCALDB.test(val)) Object.assign(e, { def: false, codeDef: false, cond: false, localDefault: val.replace(/\/\/[^@\/]*@/, '//') });
    }
    for (const p of paths.filter(p => /^(\.env(\.[\w-]+)*\.(example|sample|template|dist|defaults)|env\.example|example\.env|\.env\.[\w-]*sample)$/.test(p)))
      for (const m of txt(p).matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)) note(m[1], p, false, 'example');
    for (const [k, v] of Object.entries(appjson.env || {})) note(k, 'app.json', !(v && (v.required || v.generator)) && !(typeof v === 'string'), 'example');

    // A read that always runs and fails without the setting decides, whatever fallback another line has
    for (const e of env.values()) if (e.must) Object.assign(e, { def: false, cond: false });
    // Why an app is known to start without its database, or ''. The answer is '' (required) unless everything that
    // runs at startup is accounted for: any code that could connect, or that isn't recognised, keeps it required.
    const opensLater = s => {
      if (s.settings.some(k => env.get(k).hard)) return '';  // reading the setting itself stops the app
      const code = paths.filter(p => files[p] != null && /\.(py|java|kt)$/.test(p) && !/(^|\/)(tests?|src\/test|migrations|management\/commands)\//.test(p) && p !== 'manage.py');
      if (c.lang === 'python' && c.fw === 'django') {
        // runserver checks the migrations when it starts, and a start command can run them itself
        if (!/^(gunicorn|uvicorn|daphne|hypercorn|waitress-serve)\s/.test(c.start) || /&&|;|\|/.test(c.start)) return '';
        const settings = code.filter(p => /(^|\/)settings[\w]*(\/\w+)?\.py$/.test(p) && /^\s*DATABASES\s*=/m.test(files[p]));
        // Another package's ready() can connect: only Django's own apps, the project's, and a few known not to
        const apps = settings.flatMap(p => [...files[p].replace(/#.*$/gm, '').matchAll(/_APPS\s*\+?=\s*[\[(]([^\])]*)[\])]/g)].flatMap(m => [...m[1].matchAll(/['"]([\w.]+)['"]/g)].map(x => x[1])));
        const own = a => paths.some(p => p.endsWith('.py') && new RegExp('(^|/)' + a.split('.')[0] + '(/|\\.py$)').test(p));
        const known = a => /^(django\.contrib\.|whitenoise\b|rest_framework$|corsheaders$|django_extensions$|crispy_forms$|widget_tweaks$)/.test(a) || own(a);
        if (!settings.length || !apps.length || !apps.every(known) || settings.some(p => /INSTALLED_APPS\s*\.|INSTALLED_APPS\s*\+?=\s*(?![\[(\s])/.test(files[p]))) return '';
        const quiet = body => body.split('\n').map(l => l.replace(/#.*$/, '').trim()).filter(Boolean).every(l => /^(pass|\.\.\.|return|super\(.*\)\.ready\(\)|import [\w., ]+|from [\w.]+ import [\w, ]+|(['"]{3}|['"]).*\2)$/.test(l));
        const touches = t => /\bmodels\.Model\b|\bAbstract(Base)?User\b|\bget_user_model\b|\.objects\b|django\.contrib\.auth\.models/.test(t)
          || /^\s*(from\s+django\.db(\.[\w.]+)?\s+import\s+(?!models\s*(#.*)?$)|import\s+django\.db\b)/m.test(t)     // connection, connections, transaction ...
          || /\bconnections?\s*[.\[]|\.(ensure_connection|cursor|connect)\s*\(/.test(t)
          || /\b(psycopg2?|asyncpg|pg8000|MySQLdb|pymysql|sqlalchemy|call_command|execute_from_command_line|import_module|__import__)\b/.test(t)
          || [...t.matchAll(/^([ \t]*)def ready\s*\([^)]*\)[^:\n]*:(.*(?:\n(?:\1[ \t]+.*|[ \t]*(?=\n|$)))*)/gm)].some(m => !quiet(m[2]));
        return code.some(p => touches(files[p])) ? '' : 'Django connects on first use, and nothing in your code connects when it starts';
      }
      if (c.lang === 'java') {
        const url = (spring.match(/(?:spring\.datasource\.url\s*[=:]|^\s+url\s*:)\s*(\S+)/m) || [])[1] || '';
        const early = [...depNames].some(d => /data-jpa|data-jdbc|data-rest|hibernate|flyway|liquibase|session-jdbc|quartz|batch|quarkus|mybatis|jooq/.test(d)) || /spring\.sql\.init|initializ\w*-?fail-?timeout|^\s+init\s*:/im.test(spring) || paths.some(p => /src\/main\/resources\/(schema|data)[\w-]*\.sql$/.test(p));
        const DBUSE = /\bDataSource\b|\bJdbc\w+\b|\bgetConnection\b|\bDriverManager\b/;
        // The body of a block that starts at i, by its braces
        const block = (t, i) => { let n = 0, k = t.indexOf('{', i); const a = k; for (; k < t.length && k >= 0; k++) { if (t[k] === '{') n++; else if (t[k] === '}' && --n === 0) return t.slice(a + 1, k); } return '?'; };
        // Code that runs at startup: hooks, beans, static blocks, field values, main() and constructors
        const runs = code.some(p => {
          const t = files[p].replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
          if (/@PostConstruct|CommandLineRunner|ApplicationRunner|Application(Ready|Started|Prepared|Context\w*)?Event\b|ApplicationListener|@EventListener|ContextRefreshed|InitializingBean|afterPropertiesSet|SmartLifecycle|SmartInitializingSingleton|BeanPostProcessor|initMethod|@Scheduled/.test(t)) return true;
          if (!DBUSE.test(t)) return false;
          if (p.endsWith('.kt') || /@Bean\b|\bstatic\s*\{|\bDriverManager\b/.test(t) || /^\s*(?:private|public|protected|static|final)[^(){};=]*=[^;]*(getConnection|[jJ]dbc\w*\s*\.)/m.test(t)) return true;
          const m = t.match(/\bvoid\s+main\s*\([^)]*\)/); if (m && !/^\s*SpringApplication\.run\([^;{}()]*\);\s*$/.test(block(t, m.index))) return true;
          return [...t.matchAll(/\bclass\s+(\w+)/g)].some(k => [...t.matchAll(new RegExp('^\\s*(?:@\\w+\\s+)*(?:public\\s+|protected\\s+|private\\s+)?' + k[1] + '\\s*\\([^)]*\\)[^;{]*\\{', 'gm'))].some(q => !/^\s*(this\.\w+\s*=\s*\w+;\s*)*$/.test(block(t, q.index + q[0].length - 1))));
        });
        return [...depNames].some(d => /spring-boot-starter-jdbc$/.test(d)) && url && !/\$\{[^:}]*\}/.test(url) && !early && !runs ? 'Spring\'s JDBC support connects on first use' : '';
      }
      return '';
    };
    // A service is configured through its settings: show what the code reads for it, or the usual name.
    for (const s of services.slice()) {
      const re = { postgres: /^(DATABASE_URL|POSTGRES_\w+|PG(HOST|USER|PASSWORD|DATABASE)|DB_\w+|SPRING_DATASOURCE_URL)$/, mysql: /^(DATABASE_URL|MYSQL_\w+|DB_\w+|SPRING_DATASOURCE_URL|JAWSDB_URL)$/, mongo: /^MONGO\w*$/, redis: /^REDIS\w*$/, rabbitmq: /^(AMQP\w*|RABBIT\w*|CLOUDAMQP_URL|BROKER_URL|CELERY_BROKER_URL)$/, kafka: /^KAFKA\w*$/ }[s.id];
      s.settings = [...env.keys()].filter(k => re.test(k));
      // The code reads its address with a fallback (DATABASE_URL defaulting to SQLite, say): nothing to connect first
      if (s.settings.length && s.settings.every(k => env.get(k).def || env.get(k).cond)) {
        add('Services', s.label + ' when configured', 'info', 'Your app can use ' + s.label + ' (' + s.why[0] + '), but reads its address (' + s.settings.slice(0, 3).join(', ') + ') with a fallback or only in some settings, so a first deploy can run without it.');
        services.splice(services.indexOf(s), 1); continue;
      }
      const sql = s.id === 'postgres' || s.id === 'mysql', onlyDriver = s.why.length === 1 && / in (requirements\.txt|pyproject\.toml|Pipfile)$/.test(s.why[0]);
      // A driver in the requirements, a SQLite database in the settings, and nothing in the code that names the other
      if (sql && onlyDriver && pySqlite && !s.settings.length && !scan.truncated && !paths.some(p => files[p] != null && /\.py$/.test(p) && (s.id === 'postgres' ? /postgres|psycopg|asyncpg|pg8000|dj_database_url/i : /mysql|mariadb|dj_database_url/i).test(files[p]))) {
        add('Services', s.label + ' driver, not used', 'info', s.why[0] + ', but the settings use SQLite and nothing in the code connects to ' + s.label + ': a first deploy needs nothing connected.');
        services.splice(services.indexOf(s), 1); continue;
      }
      // It starts without the database, and only the pages that use it fail
      const later = sql && !scan.truncated && opensLater(s);
      if (later) {
        s.later = true;
        add('Services', s.label + ' for some pages', 'config', 'Your app uses ' + s.label + ' (' + s.why.slice(0, 2).join('; ') + '). It can start without it (' + later + '), but every page that uses the database fails until you connect an existing ' + s.label + ' and give the app its address' + (s.settings.length ? ' (' + s.settings.slice(0, 4).join(', ') + ')' : ' (usually ' + s.env + ')') + '.');
        act('service', 'Connect your existing ' + s.label + ' before you use the pages that need it: its address is a setting, set where the app runs.');
        continue;
      }
      add('Services', s.label + ' connection', 'config', 'Your app connects to ' + s.label + ' (' + s.why.slice(0, 2).join('; ') + '). Connect an existing ' + s.label + ' and give the app its address' + (s.settings.length ? ' (' + s.settings.slice(0, 4).join(', ') + ')' : ' (usually ' + s.env + ')') + '.', 'config', { blocks: true });
      act('service', 'Connect your existing ' + s.label + ': the app needs its address as a setting, set where it runs.');
      if (s.id === 'postgres' || s.id === 'redis') act('local-' + s.id, 'Add ' + s.label + ' for local development: docker-compose.yml starts one next to your app.');
    }
    const svcSettings = new Set(services.filter(s => !s.later).flatMap(s => s.settings)), laterSettings = new Set(services.filter(s => s.later).flatMap(s => s.settings));
    // Django answers HTTP 400 to a request for a host that isn't in ALLOWED_HOSTS (with DEBUG off, or a domain
    // other than localhost): read from the environment, it must be set where the app runs; written in the code,
    // it must name the domain.
    if (lang === 'python' && c.fw === 'django') {
      const dom = cfg && cfg.host ? c.host : 'your domain';
      const sp = paths.filter(p => files[p] != null && /(^|\/)settings[\w]*(\/[\w]+)?\.py$/.test(p) && /^\s*ALLOWED_HOSTS\s*\+?=/m.test(files[p]));
      const st = sp.map(p => files[p]).join('\n'), hostLine = (st.match(/^\s*ALLOWED_HOSTS\s*=.*$/gm) || []).join('\n');
      const hostEnv = (st.match(/["']((?:DJANGO_)?ALLOWED_HOSTS)["']/) || [])[1];
      if (sp.length && !/["']\*["']/.test(hostLine)) {
        if (hostEnv) { const e = env.get(hostEnv) || { name: hostEnv, files: [sp[0]], how: new Set(['code']) }; Object.assign(e, { def: false, cond: false, mustSet: 'Django answers HTTP 400 to requests for any host not in it: set it to ' + (dom === 'your domain' ? dom : dom + ', your domain') }); env.set(hostEnv, e); }
        else {
          const lit = (st.match(/^\s*ALLOWED_HOSTS\s*=\s*[\[(]([^\])]*)[\])]/m) || [])[1];
          const hosts = lit == null ? null : [...lit.matchAll(/["']([^"']+)["']/g)].map(m => m[1]);
          if (hosts && !hosts.some(h => !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1)$/.test(h)))
            warn('endpoint', 'Django ALLOWED_HOSTS', sp[0] + ' sets ALLOWED_HOSTS to ' + (hosts.length ? hosts.join(', ') : 'an empty list') + ', so Django answers HTTP 400 to requests for your domain. Add ' + dom + ' (or read it from the environment).');
        }
      }
    }
    const list = [...env.values()].map(e => Object.assign(e, { how: [...e.how], secret: RD_SECRET.test(e.name) && !RD_NOTSECRET.test(e.name), appSecret: RD_APPSECRET.test(e.name) }));
    const required = list.filter(e => !e.def && !RD_PUBLIC.test(e.name)), optional = list.filter(e => e.def || RD_PUBLIC.test(e.name));
    // Only listed in an example file, while no code names it (or the code writes the value itself): something to
    // review. In any spelling a settings library maps it from (SECRET_KEY, secretKey, secret.key), and only when
    // the whole project was read.
    const unusedName = e => {
      if (scan.truncated || e.mustSet || svcSettings.has(e.name) || !e.how.every(h => h === 'example')) return false;
      const any = new RegExp('(^|[^A-Za-z0-9])\\w*' + e.name.split('_').join('[_.-]?'), 'i'), own = new RegExp('^\\s*' + e.name + '\\s*=\\s*([\'"])[^\'"\\n]*\\1\\s*(#.*)?$', 'gm');
      return !src.some(p => (/\.(py|[cm]?[jt]sx?|go|java|kt)$/.test(p) || /application\.(properties|ya?ml)$/.test(p)) && any.test(files[p].replace(own, '')));
    };
    const essential = required.filter(e => !e.cond && !laterSettings.has(e.name) && !unusedName(e) && (e.mustSet || e.must && (e.must === pyEntry || c.fw === 'django' && /(^|\/)settings(\.py|\/(base|common|__init__)\.py)$/.test(e.must)) || e.appSecret || RD_ESSENTIAL.test(e.name) || svcSettings.has(e.name))), review = required.filter(e => !essential.includes(e));
    const whereFrom = e => e.must && !e.mustSet && !e.localDefault ? 'Read from the environment in ' + e.must + ' in a way that stops the app when it isn\'t set' + (e.anyDefault ? ' (a fallback elsewhere doesn\'t change that)' : '') : e.mustSet ? 'Read from the environment in ' + e.files[0] + '. ' + e.mustSet : e.localDefault ? 'Its default in ' + e.files[0] + ' is a database on the same machine (' + e.localDefault + '), which isn\'t there where the app runs' : e.how.includes('code') ? 'Read from the environment with no default (' + e.files[0] + ')' : 'Listed in ' + e.files[0];
    for (const e of essential.filter(e => e.appSecret)) add('Settings', 'Application secret: ' + e.name, 'missing', whereFrom(e) + '. Generate a long random value and set it where the app runs, never in git.');
    for (const e of essential.filter(e => !e.appSecret)) add('Settings', e.name, 'missing', whereFrom(e) + (e.secret ? '. It holds a password: treat it as a secret.' : '.'), e.mustSet ? 'endpoint' : 'config');
    if (review.length) add('Settings', (essential.length ? review.length + ' more' : review.length) + ' setting' + (review.length > 1 ? 's' : '') + ' to review', 'config',
      review.slice(0, 12).map(e => e.name + (e.secret ? ' (secret)' : '')).join(', ') + (review.length > 12 ? ' and ' + (review.length - 12) + ' more' : '') + ': read with no default, only in some settings, or listed as needed. Often these are for optional features (sign-in providers, email, payments) or one platform: set the ones your app needs to start.');
    if (optional.length) add('Settings', optional.length + ' optional setting' + (optional.length > 1 ? 's' : ''), 'info', optional.slice(0, 8).map(e => e.name).join(', ') + (optional.length > 8 ? ', ...' : '') + (optional.some(e => e.how.includes('go')) ? ': read from the environment; whether each has a default isn\'t visible here, so check them.' : ': read from the environment, with a default in the code (or built into the front end).'));
    const need = essential;
    if (need.length) act('settings', 'Set ' + need.slice(0, 5).map(e => e.name).join(', ') + (need.length > 5 ? ' and ' + (need.length - 5) + ' more' : '') + ' where the app runs. Secret values never go through this page.');
    if (review.length) act('review', 'Review the other settings your app reads, and set the ones it needs to start.');

    // ---- tests that need what the pipeline doesn't have: cloud settings read by the tests themselves
    const TESTP = p => /(^|\/)(tests?|__tests__|spec|e2e|src\/test)\//.test(p) || /(_test\.go|\.(test|spec)\.[cm]?[jt]sx?|(^|\/)test_\w+\.py|_test\.py|(^|\/)tests\.py|Tests?\.(java|kt))$/.test(p);
    const testFiles = paths.filter(p => files[p] != null && TESTP(p));
    const CLOUD = /^(GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT|GOOGLE_APPLICATION_CREDENTIALS|GCP_[A-Z0-9_]+|AWS_[A-Z0-9_]+|AZURE_[A-Z0-9_]+|ARM_[A-Z0-9_]+|CLOUDSDK_[A-Z0-9_]+|SERVICE_ACCOUNT)$/;
    const testEnv = new Map();
    for (const p of testFiles) {
      const t = files[p];
      const set = new Set([...t.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)\s*=(?!=)|os\.environ\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]\s*=(?!=)|setenv\(\s*['"]([A-Z][A-Z0-9_]*)/g)].map(m => m[1] || m[2] || m[3]));
      const reads = [...t.matchAll(/\bos\.environ\s*\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]|\bos\.(?:environ\.get|getenv)\(\s*['"]([A-Z][A-Z0-9_]*)['"]|\bprocess\.env\.([A-Z][A-Z0-9_]*)|\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]*)"|\bSystem\.getenv\(\s*"([A-Z][A-Z0-9_]*)"/g)].map(m => m.slice(1).find(Boolean));
      for (const m of t.matchAll(/\{([^{}]{1,300})\}\s*=\s*process\.env\b/g)) for (const part of m[1].split(',')) { const x = part.trim().match(/^([A-Z][A-Z0-9_]*)/); if (x) reads.push(x[1]); }
      for (const n of reads) if (CLOUD.test(n) && !set.has(n)) { const e = testEnv.get(n) || []; if (!e.includes(p) && e.length < 2) e.push(p); testEnv.set(n, e); }
    }
    const tsc = (pj && pj.scripts && pj.scripts.test) || '';
    // by path, not only the files read: a scan that ran out before the tests must not say there are none
    // folders that were never listed: nothing can be said about what isn't there
    const unlisted = !!scan.truncated && (!scan.incomplete || !!scan.incomplete.paths || (scan.incomplete.deep || []).length > 0 || (scan.incomplete.unreadable || []).length > 0);
    const hasTests = paths.some(p => TESTP(p) && /\.(py|[cm]?[jt]sx?|go|java|kt)$/.test(p)) && !/no test specified/.test(tsc);
    if (testEnv.size) {
      const names = [...testEnv.keys()];
      add('Tests', 'Tests need cloud settings', 'config', 'Your tests read ' + names.slice(0, 4).join(', ') + (names.length > 4 ? ' and ' + (names.length - 4) + ' more' : '') + ' (' + [...new Set([...testEnv.values()].flat())].slice(0, 3).join(', ') + '). The generated test step runs your tests as they are, so the first pipeline fails until these are set. PipelinePass never skips them for you.', 'tests');
      act('tests', 'Your tests need ' + names.slice(0, 3).join(', ') + ': set them as variables in your CI provider (their values never go through this page), or move the tests that need them into a separate integration job.');
    } else if (lang && !hasTests && unlisted) add('Tests', 'No tests in the files listed', 'info', 'Not every folder was listed, so there may be tests this check didn\'t see. The pipeline runs them if there are, and warns if there are none.', 'tests');
    else if (lang && !hasTests) add('Tests', 'No tests found', 'info', 'The pipeline runs and warns that there are no tests. A green pipeline then only means the app builds.', 'tests');

    // ---- where the app listens: a port written in the code ignores the PORT the platform sets
    const srcFiles = paths.filter(p => files[p] != null && !TESTP(p));
    // ---- Go: a .env file the app can't start without. .env files hold secrets, so they're kept out of the image
    // (and aren't committed); the platform sets the same values as environment variables. An app that stops when
    // the file is missing never starts: godotenv.Load, or viper set to a .env file, followed by log.Fatal, panic or
    // os.Exit on the error. Not when it checks for the file first, or names another file that is committed.
    if (lang === 'go') {
      const DOTENV = /err\s*:?=\s*(godotenv\.(?:Load|Overload)|viper\.ReadInConfig)\(([^)]*)\)\s*(?:;\s*err\s*!=\s*nil\s*\{|\n\s*if\s+err\s*!=\s*nil\s*\{)\s*(?:\/\/[^\n]*\n\s*)*(?:log\.(?:Fatal|Panic)\w*|panic|os\.Exit|[\w.]*\.(?:Fatal|Panic)\w*)\(/;
      const envFile = srcFiles.filter(p => p.endsWith('.go')).map(p => {
        const t = files[p], m = t.match(DOTENV);
        if (!m || /os\.Stat\(\s*"[^"]*\.env"/.test(t)) return null;
        const named = m[1].startsWith('viper') ? (t.match(/viper\.SetConfigFile\(\s*"([^"]+)"/) || [])[1] || (/viper\.SetConfigType\(\s*"env"/.test(t) ? '.env' : '') : ((m[2].match(/"([^"]+)"/) || [])[1] || '.env');
        if (!named || !/(^|\/)\.env[\w.-]*$|\.env$/.test(named)) return null;  // viper reading config.yaml and the like
        if (!/(^|\/)\.env$/.test(named) && paths.includes(named.replace(/^\.\//, ''))) return null;  // another file, committed
        return { file: p, named, viper: m[1].startsWith('viper') };
      }).find(Boolean);
      if (envFile) no('startup', 'Needs a ' + envFile.named.replace(/^.*\//, '') + ' file to start', envFile.file + ' stops the app when ' + envFile.named + ' is missing. .env files hold secrets, so they aren\'t in the image: the platform sets the same values as environment variables, and the app would exit before it starts.',
        'In ' + envFile.file + ', let the app start without the file and read the environment: ' + (envFile.viper ? 'ignore the error from viper.ReadInConfig when the file is missing, and call viper.AutomaticEnv() (with viper.BindEnv for each setting, so Unmarshal sees them).' : 'replace the check with `_ = godotenv.Load()`, which loads the file when it exists (on your machine) and leaves the environment as it is otherwise.'));
    }
    let fixedPort = null;
    if (lang === 'go') for (const p of srcFiles.filter(p => p.endsWith('.go'))) {
      const m = files[p].match(/\b(?:ListenAndServe(?:TLS)?|Listen|Run|Start)\(\s*"(?:0\.0\.0\.0|localhost|127\.0\.0\.1)?:(\d{2,5})"/);
      if (m && !/Getenv\(\s*"PORT"\s*\)/.test(files[p])) { fixedPort = { port: +m[1], file: p }; break; }
    }
    if (lang === 'node' && !srcFiles.some(p => /process\.env\.PORT\b|process\.env\[\s*['"]PORT['"]\s*\]|\{[^{}]*\bPORT\b[^{}]*\}\s*=\s*process\.env/.test(files[p])))
      for (const p of srcFiles.filter(p => /\.[cm]?[jt]s$/.test(p))) { const m = files[p].match(/\.listen\(\s*(\d{2,5})\s*[,)]/); if (m) { fixedPort = { port: +m[1], file: p }; break; } }
    if (fixedPort) add('Build', 'Port ' + fixedPort.port + ' written in the code', fixedPort.port === c.port ? 'info' : 'config', 'Your app listens on ' + fixedPort.port + ' whatever PORT says (' + fixedPort.file + '). ' + (fixedPort.port === c.port ? 'The generated files use port ' + c.port + ' to match.' : 'The generated files use port ' + c.port + ': set the port to ' + fixedPort.port + ' under Customize, or make the app read PORT.') + (fixedPort.port < 1024 ? ' Ports below 1024 can need extra permissions for a non-root container on Kubernetes.' : ''), 'endpoint', { blocks: fixedPort.port !== c.port });

    // ---- several programs: which one to deploy is the user's choice
    let entries = [];
    if (lang === 'go') entries = [...new Set(srcFiles.filter(p => p.endsWith('.go') && /^package main\b/m.test(files[p]) && /\bfunc main\(\)/.test(files[p]) && !/(^|\/)(examples?|_examples?|tools?|tooling|scripts?|hack|internal\/tools|testdata)\//.test(p))
      .map(p => p.includes('/') ? './' + p.slice(0, p.lastIndexOf('/')) : '.'))].sort();
    if (entries.length > 1) add('Project', entries.length + ' programs in this module', 'config', entries.slice(0, 6).join(', ') + (entries.length > 6 ? ', ...' : '') + '. ' + (entries.includes(c.gomain || '.') ? 'PipelinePass builds ' + (c.gomain || '.') + ': check it\'s the one to deploy.' : 'Choose the one to deploy.'), 'structure');

    // ---- the lockfile the build installs from
    if (lang === 'node' && !has('package-lock.json') && !has('pnpm-lock.yaml') && !has('yarn.lock') && !has('bun.lock') && !has('bun.lockb'))
      add('Build', 'No package-lock.json', 'config', 'The setup helper creates one (npm install --package-lock-only) before the first commit. If npm finds a dependency conflict, it stops and says which packages disagree: PipelinePass never forces the install with --legacy-peer-deps.', 'dependencies');

    if (lang) add('Build', 'Dockerfile generated', 'ready', has('Dockerfile') ? 'You have one already: it\'s replaced only if you agree, and saved first.' : '', 'build');
    // unsupported: PipelinePass can't build it yet. config: a setting or service it needs is missing.
    // review: nothing known to be missing, but something to check. ready: nothing to check.
    // App code, project files or settings that weren't read can hold any of these: said, with every reason, and
    // never "ready". Tests and docs that weren't read are noted, and the verdict stands.
    const left = scan.incomplete || {}, kb = n => n >= 1 << 20 ? (n >> 20) + ' MB' : (n >> 10) + ' KB';
    const starting = c.start + ' ' + ((txt('package.json').match(/"start"\s*:\s*"([^"]*)"/) || [])[1] || '');
    const aside = p => RD_ASIDE(p) && !starting.includes(p) && !starting.includes(p.replace(/\.\w+$/, '')) && !starting.includes(p.replace(/\.\w+$/, '').replace(/\//g, '.'));
    const split = l => [(l || []).filter(p => !aside(p)), (l || []).filter(aside)];
    const [unreadApp, unreadAside] = split(left.unread), [overApp, overAside] = split(left.over), [largeApp, largeAside] = split(left.large);
    const some = v => v.slice(0, 3).join(', ') + (v.length > 3 ? ' and ' + (v.length - 3) + ' more' : ''), files_ = n => n + ' file' + (n > 1 ? 's' : '');
    const largeCode = largeApp.filter(p => !/(^|\/)(package-lock\.json|yarn\.lock|uv\.lock)$/.test(p));  // a lockfile holds no settings
    const total = Object.keys(files).length + ['unread', 'over', 'large'].reduce((n, k) => n + (left[k] || []).length, 0);
    const reasons = [
      largeApp.length ? files_(largeApp.length) + ' too large to read (over ' + kb(RD_LIMITS.file) + (largeApp.some(p => p === 'package-lock.json' || p === 'yarn.lock' || p === 'uv.lock') ? ', or ' + kb(RD_LIMITS.lock) + ' for a lockfile' : '') + '): ' + some(largeApp) : '',
      unreadApp.length ? unreadApp.length + ' of ' + total + ' files it looks for not read, because it reads up to ' + RD_LIMITS.files + ': ' + some(unreadApp) : '',
      overApp.length ? files_(overApp.length) + ' not read, because it reads up to ' + kb(RD_LIMITS.bytes) + ' in all: ' + some(overApp) : '',
      left.paths ? 'it stopped listing files at ' + RD_LIMITS.paths : '',
      (left.deep || []).length ? 'folders nested too deep: ' + some(left.deep) : '',
      (left.unreadable || []).length ? 'couldn\'t open: ' + some(left.unreadable) : ''].filter(Boolean);
    const inc = reasons.length > 0 || (!!scan.truncated && !scan.incomplete), asideAll = unreadAside.concat(overAside, largeAside);
    if (inc) add('Scan', 'Only part of this project was read', 'config', (reasons.length ? reasons.join('; ').replace(/^./, x => x.toUpperCase()) + '. ' : '') + 'There may be requirements this list doesn\'t show: ' + (largeCode.length ? 'check ' + (largeCode.length > 1 ? 'the large files' : 'the large file') + ' yourself for settings, databases or a .env file the app needs to start' + (reasons.length > 1 ? ', and drop only the folder of the app to have more of it read' : '') : reasons.length === 1 && largeApp.length ? 'the packages in it weren\'t checked' : 'drop only the folder of the app to have more of it read') + '.', 'structure', { advice: true });
    if (asideAll.length) add('Scan', 'Some tests and docs weren\'t read', 'info', files_(asideAll.length) + (largeAside.length ? ' (' + largeAside.length + ' too large)' : '') + ': ' + some(asideAll) + '.' + (inc ? '' : ' All of the project files and app code this check looks for were read.'), 'structure');
    // In the order a developer meets them: a missing database matters only once the app builds and starts.
    // blocker: it stops the deploy. risk: it can. Kept in the order found within a stage, blockers first.
    const kind = x => x.status === 'unsupported' || x.status === 'missing' || x.blocks ? 'blocker' : x.status === 'config' && !x.advice ? 'risk' : '';
    const at = x => RD_STAGES.findIndex(z => z[0] === x.stage), KO = { blocker: 0, risk: 1 };
    const item = x => ({ stage: x.stage, step: RD_STAGES[at(x)][1], label: x.label, detail: x.detail, fix: x.fix || '', kind: kind(x) });
    const order = checks.filter(kind).map((x, i) => [x, i]).sort((a, b) => at(a[0]) - at(b[0]) || KO[kind(a[0])] - KO[kind(b[0])] || a[1] - b[1]).map(z => item(z[0]));
    const fi = order.findIndex(x => x.kind === 'blocker');
    // first: the first thing known to stop the deploy; sooner: what might stop it before that; then: what follows
    const first = fi < 0 ? null : order[fi], sooner = fi < 0 ? order : order.slice(0, fi), then = fi < 0 ? [] : order.slice(fi + 1);
    const verdict = checks.some(x => x.status === 'unsupported') ? 'unsupported' : first ? 'config' : checks.some(x => x.status === 'config') ? 'review' : 'ready';
    add('Deploy', 'Deployment', { ready: 'ready', review: inc ? 'config' : 'ready', config: 'config', unsupported: 'unsupported' }[verdict],
      { ready: 'Ready: nothing missing that PipelinePass can see.', review: inc ? 'Review required: part of this project wasn\'t read, so something it needs may be missing from this list.' : 'Ready, once you\'ve checked the notes above: nothing is known to be missing.', config: 'Waiting for configuration: the first deploy can only work once the items above are set.', unsupported: 'Not supported yet: see above.' }[verdict]);
    if (verdict !== 'unsupported') act('continue', verdict === 'config' ? 'Continue once these are in place: the files and pipeline can be set up now, and the first deploy works when the settings are.' : 'Continue: pick where it runs and copy the command.');
    // ---- the short version for the page: one row per question a developer asks before deploying
    const by = f => checks.filter(f), S = (st, result, detail) => ({ status: st, result, detail: detail || '' });
    const worst = l => l.some(x => x.status === 'unsupported') ? 'block' : l.some(x => x.status === 'config' || x.status === 'missing') ? 'warn' : 'ok';
    const fwc = checks.find(x => x.group === 'Project' && x.status === 'ready' && /detected|No framework/.test(x.label) && x !== checks[0]) || checks.find(x => x.group === 'Project' && x.status === 'ready');
    const proj = by(x => x.group === 'Project' && x.status !== 'ready' && x.status !== 'info' && x.stage !== 'startup' && x.stage !== 'dependencies' && !/programs in this module/.test(x.label) && !(x.label === 'Language' || x.label === 'One app per folder'));
    const blocked = by(x => x.group === 'Project' && (x.label === 'Language' || x.label === 'One app per folder'));
    const dbIds = ['postgres', 'mysql', 'mongo'];
    const dbs = services.filter(x => dbIds.includes(x.id)), others = services.filter(x => !dbIds.includes(x.id));
    const sqlite = checks.find(x => x.label === 'SQLite'), optDb = checks.filter(x => x.group === 'Services' && x.status === 'info' && x.label !== 'Database tables');
    const tables = checks.find(x => x.label === 'Database tables');
    // Go apps usually connect, and stop, at startup: a driver plus an Open/Connect call in the code means it's needed
    const goConnects = lang === 'go' ? (srcFiles.filter(p => p.endsWith('.go')).find(p => /\b(?:sql|sqlx)\.(?:Open|Connect|MustConnect)\(|\bpgx(?:pool)?\.(?:Connect|New|NewWithConfig)\(|\bgorm\.Open\(|\bmongo\.Connect\(/.test(files[p])) || '') : '';
    const dps = by(x => x.stage === 'dependencies' && x.status !== 'ready' && x.status !== 'info');
    const starts = by(x => x.stage === 'startup' && x.status !== 'ready' && x.status !== 'info');
    const missing = essential.length, tports = fixedPort && fixedPort.port !== c.port;
    const summary = [
      ['Framework', blocked.length ? S('block', 'Not found', blocked[0].detail) : S('ok', fwc ? fwc.label : 'Detected')],
      ['Docker compatibility', !lang ? S('block', '-') : worst(proj) === 'block' ? S('block', 'Not supported yet', proj.filter(x => x.status === 'unsupported').map(x => x.label).join(', ')) : worst(proj) === 'warn' ? S('warn', 'Supported, with notes', proj.map(x => x.label).join(', ')) : S('ok', 'Supported')],
      ['Dependencies', worst(dps) === 'block' ? S('block', 'Can\'t be installed as they are', dps.map(x => x.label).join(', ')) : dps.some(x => x.label !== 'No package-lock.json') ? S('warn', 'May not install as they are', dps.map(x => x.label).join(', ')) : checks.some(x => x.label === 'No package-lock.json') ? S('warn', 'No lockfile', 'Created by the setup helper; a dependency conflict stops it with an explanation') : S('ok', lang === 'node' ? 'Lockfile found' : lang === 'python' && !has('requirements.txt') && checks.some(x => x.label === 'Dependencies from pyproject.toml') ? 'pyproject.toml [project]' : 'Declared', checks.some(x => x.label === 'Lockfile not used') ? 'Your lockfile isn\'t used: the version ranges are' : '')],
      ['Application entry point', !lang ? S('block', '-') : checks.some(x => / in the background$/.test(x.label)) ? S('block', 'Runs in the background: the container would stop', checks.find(x => / in the background$/.test(x.label)).detail)
        : worst(starts) === 'block' ? S('block', 'Would stop at startup', starts.filter(x => x.status === 'unsupported').map(x => x.label).join(', '))
        : starts.some(x => x.label === 'src layout' && x.blocks) ? S('warn', 'Can\'t be imported from where it starts', c.start)
        : startFixed ? S('ok', 'Detected · automatically corrected', c.start + '. ' + det.startCorrected.why) : checks.some(x => /^Start script runs /.test(x.label)) ? S('warn', checks.find(x => /^Start script runs /.test(x.label)).label.replace('runs', 'uses a development tool,'), 'Only production dependencies are in the image: start the built app instead (node dist/server.js, say)') : entries.length > 1 ? S('warn', entries.length + ' programs: choose one', entries.join(', ')) : asking ? S('warn', det.startChoices.length + ' possible entry points: choose one', det.startChoices.join(', ') + '. Set it under Customize (start command), e.g. gunicorn --bind 0.0.0.0:' + c.port + ' ' + det.startChoices[0]) : assumed ? S('warn', 'Assumed, not found', c.start) : S('ok', 'Detected', c.lang === 'go' ? (c.gomain || '.') : c.lang === 'java' ? 'the Spring Boot / Maven jar' : c.start)],
      ['Database', !dbs.length && optDb.length && goConnects ? S('warn', optDb.map(x => x.label.replace(/ when configured$/, '')).join(' and ') + ' likely required', 'The code opens a database connection (' + goConnects + '), and its address comes from settings PipelinePass can\'t see') : dbs.length && dbs.every(x => x.later) ? S('warn', dbs.map(x => x.label).join(' and ') + ' needed by some pages', 'The app starts without it; pages that use it fail') : dbs.length ? S('warn', dbs.map(x => x.label).join(' and ') + ' required', dbs.map(x => x.why[0]).join('; ')) : sqlite ? S('warn', 'SQLite file', 'Lost on every deploy unless it lives on a volume') : optDb.length ? S('ok', 'Optional', optDb.map(x => x.label).join(', ')) : S('ok', 'None needed')],
      ['Other services', others.length ? S('warn', others.map(x => x.label).join(', ') + ' required', others.map(x => x.why[0]).join('; ')) : S('ok', 'None found')],
      ['Environment variables', missing ? S('warn', missing + ' missing', essential.map(e => e.name).join(', ')) : review.length ? S('note', review.length + ' to review', review.slice(0, 6).map(e => e.name).join(', ')) : S('ok', 'None required')],
      ['Application tests', testEnv.size ? S('warn', 'External service required', [...testEnv.keys()].slice(0, 4).join(', ')) : !lang ? S('block', '-') : hasTests ? S('ok', 'Found') : unlisted ? S('note', 'None in the files listed', 'Not every folder was listed') : S('note', 'No tests found', 'The pipeline warns; green then only means it builds')],
      ['Deployment port', tports ? S('warn', 'Fixed at ' + fixedPort.port + ' in the code', fixedPort.file + '; the generated files use ' + c.port) : S('ok', String(c.port), fixedPort ? 'written in ' + fixedPort.file : 'read from PORT')]
    ].map(([check, r]) => Object.assign({ check }, r));
    // "None" only covers what was read
    if (inc) for (const r of summary) { if (r.status === 'ok' && /^None /.test(r.result)) Object.assign(r, S('note', 'None found in the files read')); else if (r.detail === 'read from PORT') r.detail = 'the default; no other port in the files read'; }
    if (inc) summary.unshift(Object.assign({ check: 'Project scan' }, S('warn', 'Incomplete', checks.find(x => x.label === 'Only part of this project was read').detail)));
    // tables a separate step creates: on the Database row, whatever else it says
    const dbRow = summary.find(r => r.check === 'Database'), tcmd = tables && tables.detail.match(/`([^`]+)`/)[1];
    if (tables && dbRow.status === 'ok') Object.assign(dbRow, S('warn', 'Tables to create', 'Run ' + tcmd + ' once before the first request'));
    else if (tables) dbRow.detail += '; then create its tables: ' + tcmd;
    const attention = summary.filter(r => r.status === 'warn' || r.status === 'block').length;
    // ---- temporary databases for the CI tests: recommended when detected, switched on only by the developer
    const ciFiles = paths.filter(p => /^(\.gitlab-ci\.ya?ml|bitbucket-pipelines\.yml|Jenkinsfile|\.github\/workflows\/[^/]+\.ya?ml)$/.test(p) && files[p] != null);
    const TESTDB = {
      postgres: { image: /\b(?:postgres|postgis\/postgis|bitnami\/postgresql|cimg\/postgres|circleci\/postgres):[\w.-]+|image:\s*['"]?postgres\b|--name[= ]\S*postgres/,
        deps: ['testcontainers', '@testcontainers/postgresql', 'org.testcontainers:postgresql', 'pytest-postgresql', 'testing.postgresql', 'embedded-postgres', 'pg-mem', 'github.com/testcontainers/testcontainers-go', 'github.com/fergusstrange/embedded-postgres', 'io.zonky.test:embedded-postgres'] },
      mysql: { image: /\b(?:mysql|mariadb):[\w.-]+/, deps: ['@testcontainers/mysql', 'org.testcontainers:mysql'] },
      redis: { image: /\bredis:[\w.-]+/, deps: ['@testcontainers/redis', 'fakeredis', 'redis-memory-server', 'ioredis-mock', 'github.com/alicebob/miniredis/v2'] },
      mongo: { image: /\bmongo:[\w.-]+/, deps: ['mongodb-memory-server', '@testcontainers/mongodb', 'mongomock'] }
    };
    const offered = services.map(s => ({ id: s.id, label: s.label, why: s.why[0], required: true }))
      .concat(optDb.map(x => ({ id: (dbIds.concat(['redis']).find(i => RD_SERVICES.find(z => z.id === i).label === x.label.replace(/ when configured$/, '')) || ''), label: x.label.replace(/ when configured$/, ''), why: x.detail, required: false })))
      .filter((x, i, a) => TESTDB[x.id] && a.findIndex(y => y.id === x.id) === i);
    const testDbs = offered.map(x => {
      const inCi = ciFiles.find(p => TESTDB[x.id].image.test(files[p]));
      const dep = TESTDB[x.id].deps.find(d => depNames.has(d) || allDeps.has(d));
      const ts = TEST_SVCS[x.id], forLang = !!ts && svcFor(ts, c.lang);
      return Object.assign(x, { supported: forLang, unsupported: forLang ? '' : 'A temporary ' + x.label + ' for CI tests isn\'t available ' + (ts ? 'for ' + L.label.replace(/ [\d.]+.*$/, '') + ' projects yet: it is for ' + andList(ts.langs.map(l => LANGS[l].label.replace(/ [\d.]+.*$/, ''))) + '.' : 'yet: PostgreSQL, MySQL, MongoDB and Redis are.'), key: TEST_SVCS[x.id] ? TEST_SVCS[x.id].key : '', recommended: x.required && !inCi && !dep, enabled: !!TEST_SVCS[x.id] && c[TEST_SVCS[x.id].key],
        existing: inCi ? 'Your CI file ' + inCi + ' already starts ' + x.label + '.' : dep ? 'Your tests may start their own ' + x.label + ' (' + dep + ').' : '' });
    });
    return { verdict, first, sooner, then, incomplete: inc, checks, summary, attention, entries, testDbs, port: fixedPort, env: list.map(e => ({ name: e.name, required: !e.def, secret: e.secret, appSecret: e.appSecret, files: e.files })), services: services.map(s => ({ id: s.id, label: s.label, why: s.why, settings: s.settings })), actions };
  }
  // Whether .gitignore (top level) ignores a path: *, **, a leading / and directory patterns; later lines and
  // ! negations win, as git applies them.
  function gitIgnored(text) {
    const rules = String(text || '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => {
      const neg = l.startsWith('!'); let pt = neg ? l.slice(1) : l; const dir = pt.endsWith('/'); pt = pt.replace(/\/+$/, '');
      const anch = pt.includes('/'); pt = pt.replace(/^\//, '');
      const re = pt.split('**').map(x => x.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*');
      return { neg, re: new RegExp((anch ? '^' : '(^|/)') + re + (dir ? '/' : '(/|$)')) };
    });
    return p => rules.reduce((ig, r) => r.re.test(p) ? !r.neg : ig, false);
  }
  // A start script that hands the app to a process manager in the background (pm2 start, forever start) returns
  // at once: in a container, the main process ends and the container stops. pm2-runtime and pm2-docker, and
  // --no-daemon, stay in the foreground. file: the script it starts, when it names one (not an ecosystem file).
  function daemonStart(script) {
    const m = String(script || '').match(/(?:^|[\s;&|])(pm2|forever)\s+start\b([^;&|]*)/);
    if (!m || /--no-daemon\b/.test(m[2])) return null;
    const f = (m[2].match(/(?:^|\s)["']?((?:\.\/)?[\w@./-]+\.[cm]?js)\b/) || [])[1];
    return { tool: m[1], file: f && !/(^|\/)(ecosystem|pm2|process)[\w.-]*\.config\.[cm]?js$|ecosystem\.[cm]?js$/.test(f) ? f.replace(/^\.\//, '') : '' };
  }
  // Which files readiness() wants, for the page's folder walk: manifests and config, and source to scan.
  // depth is only a guard against endless nesting: the other three bound the work and the memory.
  const RD_LIMITS = { depth: 16, paths: 5000, files: 700, bytes: 8 << 20, file: 256 << 10, lock: 3 << 20 };
  // Folders that say little about how an app deploys: walked and read last, so they never use up the limits first
  const RD_LAST = /^(docs?|[\w-]*website|tests?|__tests__|specs?|e2e|cypress|testdata|fixtures|examples?|samples?|demos?|benchmarks?|locales?|i18n|translations|migrations|scripts|images)$/i;
  // Tests and docs, and nothing else: only these can go unread without the check being incomplete. Narrower than
  // RD_LAST, which is only an order: a folder called website, scripts or migrations can hold app code.
  const RD_ASIDE = p => { const parts = p.split('/'), base = parts.pop(); return parts.some(d => /^(docs?|tests?|__tests__|specs?|e2e|cypress|testdata|fixtures)$/i.test(d)) || /^test_|_test\.|\.(test|spec|stories)\./.test(base); };
  // The order files are read in: manifests, lockfiles, runtime and build files; then entry points and settings;
  // then other code; then tests, docs and examples. Nearest the top first within each.
  function readRank(p) {
    const parts = p.split('/'), base = parts.pop();
    if (parts.some(d => RD_LAST.test(d)) || /^test_|_test\.|\.(test|spec|stories)\./.test(base)) return 3;
    if (!/\.(py|m?[jt]sx?|cjs|go|java|kt)$/.test(base)) return 0;
    return /^(main|app|server|index|manage|wsgi|asgi|settings|config|run|next\.config|\w*Application)\.\w+$/.test(base) || parts.some(d => /^(cmd|settings|config)$/.test(d)) ? 1 : 2;
  }
  // Reads a project for readiness(): the same walk for the page and the command line.
  //   list(folder) -> [[name, isFolder]]; open(path) -> { size, text() }, or null. Both may be async; '' is the top.
  // Breadth first, so the top of a large project is always seen. What a limit left out is in incomplete.
  async function scanProject(list, open) {
    const files = {}, paths = [], unread = [], over = [], deep = [], unreadable = [], large = [];
    let bytes = 0, full = false, level = [['', 0]], last = [];
    while (!full && (level.length || last.length)) {
      if (!level.length) { level = last; last = []; }
      const next = [];
      for (const [rel, depth] of level) {
        if (full) break;
        let kids; try { kids = await list(rel); } catch (x) { kids = null; }
        if (!kids) { unreadable.push(rel || '.'); continue; }
        for (const [n, isDir] of kids.slice().sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) {
          const p = rel ? rel + '/' + n : n;
          if (isDir) { if (RD_PRUNE.test(n)) continue; if (depth >= RD_LIMITS.depth) deep.push(p); else (RD_LAST.test(n) ? last : next).push([p, depth + 1]); continue; }
          if (paths.length >= RD_LIMITS.paths) { full = true; break; }
          paths.push(p);
        }
      }
      level = next;
    }
    const key = p => [readRank(p), p.split('/').length];
    const want = paths.filter(p => readinessWants(p, 0)).map(p => [p, ...key(p)]).sort((a, b) => a[1] - b[1] || a[2] - b[2] || (a[0] < b[0] ? -1 : 1));  // never opens .env and the like
    let n = 0;
    // requirements files bring the files they include, whatever those are called: read right after them, each once,
    // within the project and under the same limits. Hidden files (.env) are never opened.
    const there = new Set(paths), tried = new Set(), included = new Set();
    const wants = (p, size) => included.has(p) ? size <= RD_LIMITS.file : readinessWants(p, size);
    const todo = want.map(x => x[0]);
    while (todo.length) {
      const p = todo.shift();
      if (tried.has(p)) continue;
      tried.add(p);
      if (n >= RD_LIMITS.files) { unread.push(p); continue; }
      let f; try { f = await open(p); } catch (x) { f = null; }
      if (!f) { unreadable.push(p); continue; }
      if (f.size != null && !wants(p, f.size)) { large.push(p); continue; }
      if (f.size != null && bytes + f.size > RD_LIMITS.bytes) { over.push(p); continue; }
      let t; try { t = await f.text(); } catch (x) { unreadable.push(p); continue; }
      // in bytes, as the limits are: a string's length counts most non-Latin characters as one
      const size = f.size != null ? f.size : new TextEncoder().encode(t).byteLength;
      if (!wants(p, size)) { large.push(p); continue; }
      if (bytes + size > RD_LIMITS.bytes) { over.push(p); continue; }
      files[p] = t; bytes += size; n++;
      if (included.has(p) || RD_REQFILE.test(p)) {
        const inc = reqIncludes(p, t).map(x => x.to).filter(x => x && there.has(x) && !tried.has(x) && !/(^|\/)\./.test(x));
        inc.forEach(x => included.add(x)); todo.unshift(...inc);
      }
    }
    // folder by folder, whatever order they were walked in: the first match is the same for any size of project
    const seg = paths.map(p => p.split('/'));
    seg.sort((a, b) => { for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return a.length - b.length; });
    return { files, paths: seg.map(x => x.join('/')), truncated: full || [unread, over, deep, unreadable, large].some(l => l.length > 0), incomplete: { paths: full, unread, over, deep, unreadable, large } };
  }
  const RD_PRUNE = /^(node_modules|\.git|vendor|venv|\.venv|env|__pycache__|dist|build|target|out|\.next|\.nuxt|\.svelte-kit|coverage|\.gradle|\.mvn|\.idea|\.vscode|bin|obj|tmp|log|logs|\.cache|\.pytest_cache|\.tox|site-packages|static|staticfiles|media|uploads|assets|public)$/;
  const RD_REQFILE = /(^|\/)(requirements[\w.-]*|requirements\/[\w.-]+)\.txt$/;
  function readinessWants(p, size) {
    if (/(^|\/)\.env$/.test(p) || /(^|\/)\.env\.(local|production|prod|development|dev)$/.test(p)) return false;  // real values: never read
    // package-lock.json is often larger than the other files: where its packages are downloaded from
    if (p === 'package-lock.json' || p === 'yarn.lock' || p === 'uv.lock') return size <= RD_LIMITS.lock;
    if (size > RD_LIMITS.file) return false;
    const base = p.split('/').pop(), depth = p.split('/').length;
    if (/^(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|uv\.lock|go\.mod|pom\.xml|build\.gradle(\.kts)?|gradle-wrapper\.properties|runtime\.txt|\.python-version|\.nvmrc|\.node-version|Dockerfile|app\.json|schema\.prisma|Procfile)$/.test(base) && depth <= 3) return true;
    if (RD_REQFILE.test(p) && depth <= 3) return true;  // requirements/base.txt, production.txt, dev.txt ...
    if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(base) && depth === 1) return true;
    if (p === 'pnpm-workspace.yaml') return true;
    if (p === '.gitignore') return true;  // which files CI won't have
    // CI files: whether the project already starts a database for its tests
    if (/^(\.gitlab-ci\.ya?ml|bitbucket-pipelines\.yml|Jenkinsfile)$/.test(base) && depth === 1 || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)) return true;
    if (/^(\.env(\.[\w-]+)*\.(example|sample|template|dist|defaults)|env\.example|example\.env|\.env\.[\w-]*sample)$/.test(base) && depth <= 2) return true;
    if (/application\.(properties|ya?ml)$/.test(base)) return true;
    return /\.(py|m?[jt]sx?|cjs|go|java|kt)$/.test(base) && !/\.(min|d)\.[jt]s$/.test(base);
  }

  const api = { pyProject, pyName, reqIncludes, djangoEntry, scanProject, readRank, RD_STAGES, daemonStart, nodeNeeds, PMS, PYVERS, TEST_SVCS, readiness, readinessWants, RD_PRUNE, RD_LIMITS, generate, install, normalize, combos, verification, query, choose, strategyOf, DEFAULTS, ADDONS, LANGS, FWS, CIS, DEPLOYS, REGS, VERSIONS: V, TRIVY_FLAGS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PipelinePass = api;
})(this);
