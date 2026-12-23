// Needs MongoDB: fails without the temporary MongoDB. Uses a database of its own and drops it, as test runners do.
const test = require('node:test');
const assert = require('node:assert');
const client = require('../db');

test('notes are stored in MongoDB', async () => {
  try {
    const db = client.db('test_notes');
    await db.collection('notes').createIndex({ text: 1 });
    await db.collection('notes').insertOne({ text: 'tea' });
    assert.strictEqual(await db.collection('notes').countDocuments({ text: 'tea' }), 1);
    await db.dropDatabase();
  } finally {
    await client.close();  // or a failed test keeps the process waiting
  }
});
