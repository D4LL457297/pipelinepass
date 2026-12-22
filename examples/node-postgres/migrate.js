// The project's own migration command (npm run migrate): the generated test job runs it before the tests.
const pool = require('./db');

pool.query('CREATE TABLE IF NOT EXISTS notes (id serial PRIMARY KEY, body text NOT NULL)')
  .then(() => pool.end())
  .catch((err) => { console.error(err.message); process.exit(1); });
