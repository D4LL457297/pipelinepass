// Run from the repository with Playwright available. Intercept every request,
// including navigation, so this test never contacts a live installer.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const require = createRequire(resolve('test.cjs'));
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const root = new URL('../', import.meta.url);
const origin = 'http://localhost';
try {
  for (const width of [1440, 1280, 1024, 768, 390, 340, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/i') errors.push('Unexpected installer request');
      if (url.origin !== origin) return route.abort();
      const file = url.pathname === '/' ? 'index.html' : url.pathname === '/tour' ? 'tour.html' : url.pathname.slice(1);
      if (!/^(index\.html|tour\.html|gen\.js|errors\.js|favicon\.svg|assets\/[\w./-]+)$/.test(file)) return route.abort();
      return route.fulfill({ path: fileURLToPath(new URL(file, root)) });
    });
    page.setDefaultTimeout(8000);
    await page.goto(origin);
    await page.locator('#cta-tour').click();
    await page.waitForURL(origin + '/tour');
    const next = page.locator('#controls .primary');
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const step = () => page.locator('[aria-current="step"]').getAttribute('aria-label');
    for (let count = 0; count < 18; count++) {
      const current = await step();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, current);
      assert.doesNotMatch(await page.locator('main').innerText(), /HTTP 500|Health check failed/);
      if (current.startsWith('Step 10,')) break;
      if (current.startsWith('Step 5,')) await click('Kubernetes');
      if (current.startsWith('Step 8,')) await page.getByText('Deployment successful · HTTP 200').waitFor();
      await next.click();
    }
    assert.match(await step(), /^Step 10,/);
    // the last step's two actions and Back never run into the progress bar
    assert.equal(await page.evaluate(() => { const p = document.querySelector('.progress').getBoundingClientRect();
      return [...document.querySelectorAll('#controls > *')].every(e => { const c = e.getBoundingClientRect(); return c.right <= p.left || c.left >= p.right || c.bottom <= p.top || c.top >= p.bottom; }); }), true, 'buttons clear of the progress bar at ' + width + 'px');
    assert.match(await page.locator('#stage').innerText(), /Kubernetes/);
    await page.keyboard.press('ArrowLeft');
    await click('What if something goes wrong?');
    await click('Skip exercise');
    await click('What if something goes wrong?');
    await page.getByText('HTTP 500 · GET /books/').waitFor();
    await click('Simulate migration & retry');
    await click('Return to tour');
    await click('See summary');
    assert.equal(await page.locator('#controls a.secondary').getAttribute('href'), '/#start', 'Open generator sits beside it');
    await next.click();
    await page.waitForURL(origin + '/#check');
    await page.locator('#cta-tour').click();
    await page.getByRole('button', { name: 'Start tour' }).waitFor();
    await page.keyboard.press('Escape');
    await page.waitForURL(origin + '/#cta-tour');
    assert.deepEqual(errors, []);
    console.log('PASS: tutorial at ' + width + 'px');
    await page.close();
  }
} finally {
  await browser.close();
}
