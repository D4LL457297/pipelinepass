import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

test('the app module has a controller', () => {
  assert.match(fs.readFileSync(new URL('../src/app.module.ts', import.meta.url), 'utf8'), /@Controller/);
});
