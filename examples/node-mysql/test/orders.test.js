// Needs the table the migration creates: fails without the temporary MySQL or without the migration.
const test = require('node:test');
const assert = require('node:assert');
const pool = require('../db');

test('orders are stored in MySQL', async () => {
  await pool.query("INSERT INTO orders (item) VALUES ('tea')");
  const [rows] = await pool.query("SELECT item FROM orders WHERE item = 'tea'");
  assert.ok(rows.length >= 1);
  await pool.end();
});
