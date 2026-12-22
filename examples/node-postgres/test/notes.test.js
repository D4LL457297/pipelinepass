// Needs the table the migration creates: fails without the temporary database or without the migration.
const test = require('node:test');
const assert = require('node:assert');
const pool = require('../db');

test('notes are stored in PostgreSQL', async () => {
  await pool.query("INSERT INTO notes (body) VALUES ('hello')");
  const { rows } = await pool.query("SELECT body FROM notes WHERE body = 'hello'");
  assert.ok(rows.length >= 1);
  await pool.end();
});
