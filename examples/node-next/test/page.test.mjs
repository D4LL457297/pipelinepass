import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

test('the home page exists', () => {
  assert.match(fs.readFileSync(new URL('../app/page.js', import.meta.url), 'utf8'), /ok/);
});
