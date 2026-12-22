// The warnings beside the install command are shown in both flows, Quick start and Customize, in both run
// modes (dry run and real install), next to the command itself, and are the same component in both.
// A browser test: serves the built site, then checks what a visitor actually sees.
//   python3 tools/build.py && node tools/test-warnings.mjs     (needs Playwright and Chromium)
import http from 'http'; import fs from 'fs'; import path from 'path'; import { createRequire } from 'module';
const require = createRequire(path.join(process.cwd(), 'x.js'));
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(0);
const url = 'http://127.0.0.1:' + server.address().port + '/';
const LINK = 'https://github.com/D4LL457297/pipelinepass/blob/v0.12.4/KNOWN_ISSUES.md#upgrade-projects-set-up-before-0124';
let failed = 0;
const check = (ok, what) => { console.log((ok ? 'PASS: ' : 'FAIL: ') + what); if (!ok) failed++; };

const browser = await chromium.launch();
try {
  for (const [mode, label, cmd] of [['easy', 'Quick start', '#r-one'], ['pro', 'Customize', '#c-one']]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await page.click(`.mswitch button[data-mode="${mode}"]`);
    for (const run of ['dry', 'real']) {
      // The run-mode switch in the visible flow (the other flow's is hidden)
      const st = page.locator('.st').filter({ has: page.locator(cmd) });
      await st.locator(`button[data-run="${run}"]`).click();
      const where = `${label}, ${run === 'dry' ? 'dry run' : 'installation'}`;
      check(await page.locator(cmd).isVisible() && (await page.locator(cmd).textContent()).includes('pipelinepass.com/i'), `${where}: the command is shown`);
      const sec = st.locator('.secw'), kiw = st.locator('.kiw'), link = sec.locator('a');
      check(await sec.count() === 1 && await sec.isVisible(), `${where}: the environment-file security warning is visible beside the command`);
      check(await sec.count() === 1 && /Already using PipelinePass\?/.test(await sec.textContent()) && /before v0\.12\.4/.test(await sec.textContent()), `${where}: it speaks to projects generated before v0.12.4`);
      check(await link.count() === 1 && await link.isVisible() && await link.getAttribute('href') === LINK, `${where}: the link to the upgrade instructions is visible`);
      check(await kiw.count() === 1 && await kiw.isVisible(), `${where}: the known-issues warning is visible beside the command`);
      check(await st.locator('.assure').isVisible(), `${where}: the existing-files claims are shown with the warnings, not without them`);
    }
    check(errors.length === 0, `${label}: no page errors ${errors.join(' ')}`);
    await page.close();
  }
  // One component: the markup is identical in both flows
  const page = await browser.newPage(); await page.goto(url);
  const html = await page.$$eval('[data-component="install-warnings"]', els => els.map(e => e.outerHTML));
  check(html.length === 2 && html[0] === html[1], 'both flows show the same warnings component');
  await page.close();
} finally { await browser.close(); server.close(); }
if (failed) { console.log(failed + ' failed'); process.exit(1); }
