import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

test('the server source listens on PORT', () => {
  assert.match(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'), /process\.env\.PORT/);
});
