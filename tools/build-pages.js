// Writes one static page per error in errors.js, an index of them, and sitemap.xml.
// Run from the repo root: node tools/build-pages.js
const fs = require('fs'), path = require('path');
const { ERRORS } = require('../errors.js');
const ROOT = path.join(__dirname, '..');
const SITE = 'https://pipelinepass.com';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const css = `:root{color-scheme:dark;--bg:#0d1116;--panel:#121820;--line:#263342;--ink:#eef3f8;--mute:#92a2b3;--red:#e8251a;--acc:#22c55e;--err:#f85149;--info:#58a6ff;--code:#0a0e12;--codeink:#e3e7ea}
body{background:linear-gradient(180deg,#0f151c,#0d1116 400px)!important}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 Inter,system-ui,sans-serif}
a{color:var(--ink)}.wrap{max-width:860px;margin:0 auto;padding:0 20px}
header{position:sticky;top:0;z-index:20;background:var(--panel);border-bottom:1px solid var(--line)}html{scroll-padding-top:72px}header .wrap{display:flex;align-items:center;gap:16px;min-height:60px}
.logo{display:flex;align-items:center;gap:10px;font:700 20px "Inter Tight",Inter,sans-serif;text-decoration:none}
header nav{margin-left:auto;display:flex;gap:18px;font-weight:500;font-size:15px}header nav a{text-decoration:none}
main{padding:36px 0 56px}.w{font-size:13px;font-weight:600;color:var(--err)}
h1{font:600 clamp(22px,3.2vw,30px)/1.3 "JetBrains Mono",ui-monospace,monospace;margin:6px 0 20px;overflow-wrap:anywhere}
h2{font:700 22px/1.2 "Inter Tight",Inter,sans-serif;margin:28px 0 8px}
pre{background:var(--code);color:var(--codeink);padding:10px 12px;overflow-x:auto;font:14px/1.5 "JetBrains Mono",ui-monospace,monospace}
.ok{margin-top:24px;padding:14px 16px;border:1px solid var(--line);border-left:4px solid var(--acc);background:var(--panel)}
.cta{display:inline-block;margin-top:14px;padding:12px 18px;background:var(--acc);color:#04110a;font-weight:600;text-decoration:none;border-radius:6px}
header nav a:hover{color:var(--info)}:focus-visible{outline:3px solid var(--info);outline-offset:2px}
ul.list{padding-left:20px}ul.list li{margin:6px 0}ul.plain li{margin:8px 0}code{font:15px "JetBrains Mono",ui-monospace,monospace;background:var(--panel);padding:1px 5px;border-radius:4px}ul.list a{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:15px}
footer{background:var(--panel);border-top:1px solid var(--line);padding:20px 0;font-size:14px;color:var(--mute)}
@media(max-width:560px){header nav a:not(:first-child){display:none}}`;

const logo = '<svg width="160" height="32" viewBox="0 0 160 32" aria-hidden="true"><path fill="#ff493d" d="M14 0 28 8v16l-14 8L0 24V8Z"/><path fill="#ff8976" d="M0 8 14 0l14 8-14 8Z"/><path fill="#c42032" d="M0 8l14 8v16L0 24Z"/><path transform="matrix(1 .5714 0 1 0 8)" fill="white" fill-rule="evenodd" d="M2.5 13.5v-11H8a3.75 3.75 0 0 1 0 7.5H5.4v3.5Zm2.9-6H8a1.25 1.25 0 0 0 0-2.5H5.4Z"/><path stroke="#14191f" stroke-width="2.8" fill="none" d="m16.4 21.3 3.3 3.1 6-10"/><text x="36" y="23" textLength="123" lengthAdjust="spacingAndGlyphs" font-family="Inter,Helvetica Neue,Arial,sans-serif" font-weight="750" font-size="21" letter-spacing="-.7" fill="#f3f6fa">Pipeline<tspan fill="#ff5449">Pass</tspan></text></svg>';

function page({ title, desc, url, body, foot }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico?v=3" sizes="48x48">
<link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png?v=3" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=3">
<link rel="stylesheet" href="/assets/fonts/fonts.css">
<style>${css}</style>
</head>
<body>
<header><div class="wrap"><a class="logo" href="/" aria-label="PipelinePass">${logo}</a><nav><a href="/#start">Generator</a><a href="/#fix">Fix an error</a><a href="/tour">Tour</a><a href="/docs">Docs</a><a href="/security">Security</a><a href="https://github.com/D4LL457297/pipelinepass">GitHub</a></nav></div></header>
<main><div class="wrap">
${body}
</div></main>
<footer><div class="wrap">${foot || 'PipelinePass is in beta. Hit an error that isn\'t here? <a href="https://github.com/D4LL457297/pipelinepass/issues">Open an issue on GitHub</a>.'}</div></footer>
</body>
</html>
`;
}

const fixHtml = e => e.fix.map(l => l.startsWith('$ ') ? `<pre>${esc(l.slice(2))}</pre>` : `<p>${esc(l)}</p>`).join('\n');
fs.mkdirSync(path.join(ROOT, 'errors'), { recursive: true });

for (const e of ERRORS) {
  const others = ERRORS.filter(x => x.slug !== e.slug && x.area === e.area).slice(0, 6);
  const body = `<div class="w">${esc(e.area)} · ${esc(e.where)}</div>
<h1>${esc(e.title)}</h1>
<h2>Why it happens</h2>
<p>${esc(e.cause)}</p>
<h2>How to fix it</h2>
${fixHtml(e)}
<div class="ok">${e.handled
    ? '<strong>Pipelines generated by PipelinePass already avoid this.</strong> Pick your CI platform, language and deploy target and get files with this one handled. Your app\'s own build and tests still need to pass: check them before your first push.'
    : '<strong>Setting up a new pipeline?</strong> PipelinePass generates the CI file, Dockerfile and Helm chart plus a readiness check of your project and a checklist of what to configure first.'}
<br><a class="cta" href="/#generator">Generate a pipeline</a></div>
${others.length ? `<h2>Related errors</h2><ul class="list">${others.map(o => `<li><a href="/errors/${o.slug}">${esc(o.title)}</a></li>`).join('')}</ul>` : ''}`;
  fs.writeFileSync(path.join(ROOT, 'errors', e.slug + '.html'), page({
    title: e.title + ' – cause and fix',
    desc: (e.cause.length > 155 ? e.cause.slice(0, 152) + '…' : e.cause),
    url: `${SITE}/errors/${e.slug}`,
    body
  }));
}

const groups = {};
// Index sections, in the order people meet them: CI platforms, then build, deploy, languages and the rest.
const AREAS = ['GitHub Actions', 'GitLab CI', 'Jenkins', 'Bitbucket Pipelines', 'Any CI', 'Git', 'Docker', 'Kubernetes', 'Helm', 'TLS and certificates', 'Trivy', 'Node.js', 'Python', 'Go', 'Java'];
for (const e of ERRORS) {
  if (!AREAS.includes(e.area)) throw new Error(e.slug + ': area "' + e.area + '" is not in AREAS');
  (groups[e.area] = groups[e.area] || []).push(e);
}
fs.writeFileSync(path.join(ROOT, 'errors', 'index.html'), page({
  title: 'CI/CD and Kubernetes errors: causes and fixes – PipelinePass',
  desc: 'Common GitLab CI, GitHub Actions, Jenkins, Bitbucket, Docker, Helm and Kubernetes errors, why they happen and exactly how to fix them.',
  url: `${SITE}/errors/`,
  body: `<h1 style="font-family:'Inter Tight',Inter,sans-serif;font-weight:700;font-size:clamp(30px,4vw,44px);line-height:1.1">CI/CD and Kubernetes errors, explained and fixed</h1>
<p>${ERRORS.length} errors from real pipelines, each with the cause and the exact fix. Jump to: ${AREAS.filter(a => groups[a]).map(a => `<a href="#${a.toLowerCase().replace(/[^a-z0-9]+/g, '-')}">${esc(a)}</a>`).join(' · ')}.</p>\n<p>Or paste a whole log into the <a href="/#fix">error lookup</a> and it finds the failing lines for you.</p>
${AREAS.filter(a => groups[a]).map(a => [a, groups[a]]).map(([w, list]) => `<h2 id="${w.toLowerCase().replace(/[^a-z0-9]+/g, '-')}">${esc(w)} <small style="color:var(--mute);font-weight:400;font-size:15px">${list.length}</small></h2><ul class="list">${list.map(e => `<li><a href="/errors/${e.slug}">${esc(e.title)}</a></li>`).join('')}</ul>`).join('\n')}`
}));

// /security: what the site, the one-line command and the setup helper touch. Keep it in step with
// gen.js install(), tools/up.tpl.sh and worker/index.js: every sentence here is a promise.
const REPO = 'https://github.com/D4LL457297/pipelinepass';
fs.writeFileSync(path.join(ROOT, 'security.html'), page({
  title: 'Security: what PipelinePass touches – PipelinePass',
  desc: 'What the PipelinePass website, the one-line install command and the setup helper do on your computer, your CI and where you deploy, and what they never do.',
  url: `${SITE}/security`,
  foot: 'PipelinePass is in beta. Questions about this page? <a href="https://github.com/D4LL457297/pipelinepass/issues">Open an issue on GitHub</a>.',
  body: `<h1 style="font-family:'Inter Tight',Inter,sans-serif;font-weight:700;font-size:clamp(30px,4vw,44px);line-height:1.1">What PipelinePass touches, and what it never does</h1>
<p>You shouldn't run <code>curl … | bash</code> from a site you don't know without reading what it does. This page says it plainly, and everything here can be checked in the <a href="${REPO}">source on GitHub</a>.</p>

<h2>The website</h2>
<ul class="list plain">
<li>The generator, the error lookup and folder detection all run in your browser. Nothing you type, paste or open is uploaded.</li>
<li>Dropping a project folder reads the file names at its top level (and in <code>cmd/</code> for Go), <code>package.json</code>, <code>requirements.txt</code>, <code>pyproject.toml</code>, <code>pom.xml</code> and <code>.git/config</code> (for your git remote) to pick your stack, then the files PipelinePass would write, if they exist, to show which of yours it would replace. It reads nothing else, and nothing is uploaded.</li>
<li>No cookies set by PipelinePass, no analytics, no trackers. Scripts and fonts are all served from pipelinepass.com, so your browser contacts no one else.</li>
<li>Your choices are remembered in your browser's local storage, on your device only.</li>
</ul>

<h2>The one-line command</h2>
<p><code>curl -fsSL "https://pipelinepass.com/i?…" | bash</code> downloads a script made from the choices in the link. The link is all the server gets, and it records only those tool choices (CI, language, registry, deploy target, environments, add-ons) to count installs. No IP address, app name, domain, branch or code is stored.</p>
<p>The script:</p>
<ul class="list plain">
<li>writes the pipeline files into the folder you run it in, and nothing outside it</li>
<li>adds the files you don't have, and leaves identical ones alone. If any are already there and different, it lists them and asks first: <em>replace</em> (yours are saved to <code>.pipelinepass-backup/</code>, which git ignores), <em>keep yours</em> (its files go to <code>.pipelinepass-new/</code> for you to compare, nothing else changes) or <em>stop</em>. Only <em>r</em> replaces: Enter or any other answer stops. With no terminal to ask (in a script or CI), it stops unless <code>PP_EXISTING=replace</code> or <code>PP_EXISTING=keep</code> is set.</li>
<li>treats a file of yours inside its <code>chart/</code> folder as a conflict too, since Helm would deploy it along with PipelinePass's chart: it's listed, and replacing moves it to the backup. Your other workflows and Helm charts elsewhere are left alone, and it says so.</li>
<li>checks it can write to every folder before it changes anything; if it can't, it names the folder and the fix, and changes nothing</li>
<li>saves the backup and writes <code>undo.sh</code> before it changes the first file, so an install that's interrupted can be undone, or finished by running the same command again (which tells you about the interrupted one)</li>
<li>leaves an undo: <code>bash .pipelinepass-backup/&lt;time&gt;/undo.sh</code> restores the files it replaced and removes the ones it added, including the setup helper's own edits (like adding gunicorn to requirements.txt). A file you changed afterwards is left alone. Undo puts files back; it doesn't undo a commit or push, or settings made in your CI or cloud.</li>
<li>asks before it runs the setup helper (below). Answer no and nothing else happens.</li>
<li>with <code>| bash -s -- --dry-run</code> on the end, writes nothing at all. It lists each file it would add, leave alone or ask to replace (with how many lines change), then runs the setup helper's dry run: every command it would run against your CI and cloud, with the policies it would create, and none of them run.</li>
<li>doesn't use sudo and doesn't install anything</li>
</ul>
<p><strong>Read it before you run it:</strong> on the <a href="/#easy">Quick start</a>, the command starts as a dry run (switch to <em>Run it</em> for the real one), or pick <em>Read the script</em> to see the exact script, a download-read-run version of the command, and its SHA-256 so you can check that what you downloaded is what you read.</p>

<h2>The setup helper, <code>pipelinepass-up.sh</code></h2>
<p>It does the one-time setup your first pipeline needs, using the logins you already have on your computer (<code>gh</code>, <code>glab</code>, <code>kubectl</code>, <code>aws</code>, <code>gcloud</code>, <code>flyctl</code>, <code>ssh</code> and so on). Run <code>./pipelinepass-up.sh --dry-run</code> first to see every change without making any. It is plain bash in your folder: read it before you run it.</p>
<p>Depending on the stack you picked, it may:</p>
<ul class="list plain">
<li><strong>Your project:</strong> create <code>package-lock.json</code> if a Node.js project has none, add <code>gunicorn</code> or <code>uvicorn</code> (whichever your start command uses) to <code>requirements.txt</code>, and for Jenkins set the registry and image lines in the <code>Jenkinsfile</code>.</li>
<li><strong>Your cluster</strong>, after you confirm which one: create your namespaces, a deploy account <code>pipelinepass-deployer</code> that is admin only inside those namespaces (plus a cluster role that can only read and create namespaces), and a pull secret <code>regcred</code>. With HTTPS on, it installs Traefik and cert-manager from their official Helm charts and a Let's Encrypt issuer with the email you give. With autoscaling on, it installs metrics-server if it's missing.</li>
<li><strong>AWS (ECS)</strong>, after you confirm the account and region: create the ECR repository, the log group, the task execution role, the cluster, two security groups, an Application Load Balancer per environment in your default VPC, and the ECS services (with automatic rollback on). With GitHub Actions it creates no user and no key: it adds GitHub's identity provider (<code>token.actions.githubusercontent.com</code>) to the account if it isn't there yet, and a role <code>pipelinepass-&lt;app&gt;-deploy</code> that only your repository's pipeline can use (see below). If an earlier setup made the IAM user <code>pipelinepass-&lt;app&gt;</code>, it deletes that user and its access keys. With GitLab, Jenkins or Bitbucket it creates that IAM user instead and gives it a new access key, deleting its older keys. Either way, the login can only push that app's images and update its services.</li>
<li><strong>Google Cloud (Cloud Run)</strong>, after you confirm the project: turn on the Cloud Run, Artifact Registry and IAM APIs, create the image repository and a service account <code>pipelinepass-&lt;app&gt;</code> with Cloud Run Admin, Artifact Registry Writer on that repository and Service Account User on the runtime account. With GitHub Actions the account gets no key: it creates a workload identity pool <code>pipelinepass</code> with a provider for your repository, so only your repository's pipeline can use the account (see below), and deletes keys an earlier setup made for it. With GitLab, Jenkins or Bitbucket it gives the account a new key instead, deleting its older keys.</li>
<li><strong>Fly.io:</strong> create the app (and its staging app), set the region in <code>fly.toml</code>, and create a token that expires after a year: a deploy token for the one app, or an organization token when there is a staging app too. On GitLab it saves the token encoded as <code>FLY_API_TOKEN_B64</code>, because GitLab can't mask a value with spaces and commas, and removes an unmasked <code>FLY_API_TOKEN</code> an earlier setup saved.</li>
<li><strong>Render:</strong> look up your services by name with the API key you give. It creates nothing on Render.</li>
<li><strong>Your VM:</strong> make a new SSH key for CI only, and add it to the VM user's <code>~/.ssh/authorized_keys</code> using your own SSH login, replacing earlier PipelinePass keys for the same app. It records the VM's host key so CI can pin it, and checks that Docker works there. It doesn't install anything on the VM.</li>
<li><strong>Your CI:</strong> save the registry login and the deploy credentials (the kubeconfig, cloud key, token or SSH key) as CI secrets or variables. On GitHub it makes you the required reviewer for production (with staging on), and for AWS and Google Cloud it lets only your deploy branch use the staging and production environments and deletes the key secrets an earlier setup saved. On GitLab it switches the project's container registry on and creates a read-only deploy token. On Bitbucket it enables Pipelines. On Jenkins it adds two credentials and a Multibranch Pipeline job.</li>
<li><strong>Git:</strong> commit its own files and push, only after you say yes.</li>
</ul>
<p>It never:</p>
<ul class="list plain">
<li>contacts pipelinepass.com. It talks only to your CI platform, your registry and where you deploy (your cluster, AWS, Google Cloud, Fly.io, Render or your VM), plus the npm registry when it creates a missing <code>package-lock.json</code> and, for the add-ons you picked, the Traefik and cert-manager chart repositories and metrics-server's release on GitHub. For Jenkins it downloads the Jenkins CLI from your own Jenkins.</li>
<li>gives CI your own cluster, cloud or SSH login. CI gets only the limited deploy account, user, token or key made for it.</li>
<li>shows a secret on screen or passes it as a command argument. Secrets are typed hidden and handed over through stdin or files in a private temporary folder that is deleted when it exits.</li>
<li>uses sudo or installs anything on your computer.</li>
</ul>

<h2>GitHub to AWS and Google Cloud: no stored keys</h2>
<p>With GitHub Actions, the pipeline logs in to AWS and Google Cloud with OIDC instead of a key. Each job asks GitHub for a short-lived token that says which repository, branch and environment it runs for. AWS or Google Cloud checks it with GitHub and gives back credentials that expire within the hour.</p>
<ul class="list plain">
<li>No key is stored in your GitHub secrets, so there is nothing to leak or rotate. The values the pipeline reads (the role ARN, the provider name, the service account email) are not passwords and are saved as plain variables.</li>
<li>The trust is between GitHub and your cloud account. The token goes straight from GitHub to AWS or Google Cloud: PipelinePass never sees it, and nothing calls pipelinepass.com during a build or deploy.</li>
<li>Only your repository is trusted. AWS accepts tokens for your repository's deploy branch and its staging and production environments, matched exactly, with no wildcards. Google Cloud accepts tokens for your repository on the deploy branch. Pull requests and other repositories get nothing.</li>
<li>Only the jobs that log in can ask for a token (<code>id-token: write</code> on those jobs alone). The test job, which runs on pull requests, can't.</li>
<li>The setup helper limits the staging and production environments to your deploy branch, so a workflow on another branch can't use them either. Private repositories need GitHub Pro or Team for that; without it the helper tells you, and the rest still applies.</li>
<li>To remove the access, delete the role <code>pipelinepass-&lt;app&gt;-deploy</code> in AWS, or the provider <code>gh-&lt;app&gt;</code> in Google Cloud. If you rename the repository, run the helper again.</li>
</ul>

<h2>Good to know</h2>
<ul class="list plain">
<li>Traefik, cert-manager and metrics-server are installed at their latest releases, not pinned versions.</li>
<li>The deploy account's token doesn't expire. To replace it, delete the secret <code>pipelinepass-deployer-token</code> in your app's namespace and run the helper again.</li>
<li>With GitLab, Jenkins or Bitbucket, the AWS access key and the Google Cloud key don't expire (on GitHub there are none), nor does the VM deploy key. Running the helper again replaces them (and the CI secrets) with new ones.</li>
<li>On ECS, each environment gets its own Application Load Balancer, which AWS bills by the hour.</li>
<li>The generated <code>.dockerignore</code> keeps <code>.env</code>, <code>.env.*</code> and the same files in any folder out of your image (the empty template <code>.env.example</code> stays). If you already have a <code>.dockerignore</code>, the one-line command keeps your lines and, after asking, only adds those rules at the end. Every release has to pass a test that builds real images with dummy credentials and searches every layer for them. Projects set up before 0.12.4: <a href="${REPO}/blob/main/KNOWN_ISSUES.md#upgrade-projects-set-up-before-0124">add these lines</a>.</li>
<li>When the setup helper commits, it first lists what the commit holds: PipelinePass's files, a package-lock.json it created, and of requirements.txt only the gunicorn line it added (it asks before adding it). Your other changes, staged or not, stay exactly as they were and out of the commit. If your commit hooks reject the commit, nothing is pushed; if the push fails, it says so and how to push later. If your branch has earlier commits that aren't pushed yet, it says so before pushing them along.</li>
</ul>

<h2>Checked on every change</h2>
<p>Every change to <code>dev</code> and <code>main</code> runs <a href="${REPO}/actions/workflows/verify.yml">verify.yml</a> on GitHub's runners: all ${require('../gen.js').combos().length.toLocaleString('en-US')} stacks are checked, and for each language the generated tests, Dockerfile, Trivy scan and Helm chart run for real, the chart on a throwaway Kubernetes cluster. Each framework (Next.js, NestJS, FastAPI, Django, Gradle, a Go build path and the rest) has its own sample app, and its generated tests and Dockerfile run for real too. The VM-over-SSH deploy runs for real against a container standing in for the VM, and the ECS, Cloud Run and Render deploy scripts run against stand-ins for their APIs. The setup helper also runs against stand-ins for AWS, Google Cloud and GitHub, to check that the OIDC trust it sets up accepts only your repository and that no key is created. A separate check makes sure the script shown on the page is byte for byte the one the command downloads, and the dry run is run to make sure it leaves your folder byte for byte the same and sends no change to GitHub or the cloud. The home page shows, for the stack you pick, which of these checks apply and whether each runs for real, against stand-ins, or is only checked.</p>
<p>PipelinePass itself is released the same way: a release is published, and pipelinepass.com updated, only after every one of these checks passed on that exact commit. If one fails, nothing is released and the site stays on the last verified release, whose results the home page links to.</p>

<h2>Found a security problem?</h2>
<p>Please report it privately through <a href="${REPO}/security/advisories/new">GitHub's vulnerability reporting</a> rather than in a public issue. For anything else, <a href="${REPO}/issues">open an issue</a>.</p>`
}));

// /docs: how it works, what's supported, what undo covers, how it's tested, and what's next.
const K = require('../gen.js');
const fwTable = Object.entries(K.FWS).map(([lang, fws]) => Object.entries(fws).map(([fw, f], i) => {
  const c = K.generate({ lang, fw, app: 'my-app' }).config;
  const how = K.LANGS[lang].hasStart ? 'Starts with <code>' + esc(c.start) + '</code>' + (f.build ? ', after <code>npm run build</code>' : '')
    : lang === 'go' ? (fw === 'custom' ? 'Builds the package at the path you give, such as <code>./cmd/my-app</code>' : 'Builds the main package at the repo root')
    : fw === 'gradle' ? 'Builds with your Gradle wrapper (or Gradle 8.14), runs the jar' : fw === 'spring' ? 'Builds with Maven, runs the jar, sets SERVER_PORT' : 'Builds with Maven, runs the jar (needs Main-Class)';
  return `<tr><td>${i ? '' : esc(K.LANGS[lang].label.replace(/ \(.*\)/, ''))}</td><td>${esc(f.label)}${i ? '' : ' <small>(default)</small>'}</td><td>${how}</td></tr>`;
}).join('')).join('');
fs.writeFileSync(path.join(ROOT, 'docs.html'), page({
  title: 'Docs: how PipelinePass works – PipelinePass',
  desc: 'How the PipelinePass generator and one-line install work, the languages, frameworks, CI providers and deployment targets it supports, what undo covers, and how it is tested.',
  url: `${SITE}/docs`,
  foot: 'PipelinePass is in beta. Something unclear or missing? <a href="https://github.com/D4LL457297/pipelinepass/issues">Open an issue on GitHub</a>.',
  body: `<style>table{width:100%;border-collapse:collapse;font-size:15px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-size:13px}td small{color:var(--mute)}nav.toc a{margin-right:14px}</style>
<h1 style="font-family:'Inter Tight',Inter,sans-serif;font-weight:700;font-size:clamp(30px,4vw,44px);line-height:1.1">How PipelinePass works</h1>
<nav class="toc"><a href="#start">Getting started</a><a href="#supported">What's supported</a><a href="#frameworks">Frameworks</a><a href="#undo">Undo</a><a href="#tested">How it's tested</a><a href="#roadmap">Roadmap</a></nav>

<h2 id="start">Getting started</h2>
<ol class="list plain">
<li>On the <a href="/#start">generator</a>, pick your CI provider, your application (language and framework), where it runs, and how it deploys: build only, straight to production, or staging then production after your approval.</li>
<li>Check your configuration, then the planned changes, before you copy the command. Each assumed value is marked: <strong>Detected</strong> (found in your project), <strong>Default</strong> (PipelinePass's assumption: check it) or <strong>Custom</strong> (set by you). Drop your project folder on the page to see which of your files already exist.</li>
<li>Paste the command in your project folder. <strong>Dry run first</strong> (the default) shows every change and makes none. <strong>Run it</strong> writes the files, asking before it replaces any of yours, then starts the setup helper, which asks before it changes anything in your CI or cloud.</li>
</ol>

<h2 id="supported">What's supported</h2>
<ul class="list plain">
<li><strong>CI providers:</strong> ${Object.values(K.CIS).map(c => esc(c.label)).join(', ')}.</li>
<li><strong>Languages:</strong> ${Object.values(K.LANGS).map(l => esc(l.label.replace(/ \(.*\)/, ''))).join(', ')}, each with the frameworks below.</li>
<li><strong>Deployment targets:</strong> Kubernetes (Helm), AWS ECS (Fargate), Google Cloud Run, Fly.io, Render, or a VM over SSH (Docker Compose).</li>
<li><strong>Deployment strategies:</strong> Build only (test, build and push the image), Production (every push to your branch deploys), or Staging → Production (staging deploys on every push; production waits for your approval and gets the same image).</li>
<li><strong>Optional features:</strong> Trivy image scan, a lint step, Require tests (no tests found fails the pipeline instead of warning), Postgres and Redis for local development, an HTTPS domain (Kubernetes or VM) and autoscaling (Kubernetes).</li>
</ul>

<h2 id="frameworks">Frameworks</h2>
<p>The framework sets how the image is built and how the container starts. You can change the start command in Customize.</p>
<table><thead><tr><th>Language</th><th>Framework</th><th>Build and start</th></tr></thead><tbody>${fwTable}</tbody></table>

<h2 id="undo">What undo covers</h2>
<p>When the install replaces files you already have, it saves them first in <code>.pipelinepass-backup/&lt;time&gt;/</code>. <code>bash .pipelinepass-backup/&lt;time&gt;/undo.sh</code> puts those files back and removes the ones it added (add <code>--dry-run</code> to see what it would do). A file you changed since is kept, not overwritten.</p>
<p><strong>Undo restores files in your project folder only.</strong> It doesn't undo commits or pushes, CI settings and secrets, or cloud resources the setup helper creates (clusters, accounts, roles, services). The helper lists each of those as it makes it; remove them in your CI or cloud. The <a href="/security">security page</a> lists everything it can touch.</p>

<h2 id="tested">How it's tested</h2>
<p>Every change runs <a href="${REPO}/actions/workflows/verify.yml">verify.yml</a>: all ${K.combos().length.toLocaleString('en-US')} combinations are generated and checked (YAML parsed, shell syntax-checked, GitHub workflows linted with actionlint, Dockerfiles with hadolint). For each language, and each framework's sample app, the generated test commands run in the generated CI image and the image is built with the generated Dockerfile, checked to run as a non-root user and to answer on its port. The Helm chart is deployed to a throwaway Kubernetes cluster, the VM deploy runs against a container standing in for the VM, and the cloud deploy scripts and setup helper run against stand-ins for their APIs. The generator shows, for the stack you pick, which of these run for real, against stand-ins, or are only checked. A release is published, and this site updated, only after every check passed on that exact commit; the home page links to its results.</p>

<h2 id="roadmap">Roadmap</h2>
<p><strong>Live now, free beta:</strong> the generator, for the CI providers, languages, frameworks and targets above, and the <a href="/errors/">error library</a>.</p>
<p><strong>Next:</strong> ArgoCD GitOps and OpenShift targets; Terraform environments for AWS, Google Cloud and Azure; every stack deployed to real cloud accounts with the run log attached; team libraries to save and share your own stacks.</p>
<p>Changes in each release are in the <a href="${REPO}/blob/main/CHANGELOG.md">changelog</a>.</p>`
}));

const urls = [`${SITE}/`, `${SITE}/docs`, `${SITE}/security`, `${SITE}/errors/`].concat(ERRORS.map(e => `${SITE}/errors/${e.slug}`));
fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url><loc>${u}</loc></url>`).join('\n')}
</urlset>
`);
fs.writeFileSync(path.join(ROOT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`);
console.log('wrote', ERRORS.length, 'error pages, errors/index.html, docs.html, security.html, sitemap.xml');
