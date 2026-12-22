// The project's own migration command (npm run db:migrate): the generated test job runs it before the tests.
const pool = require('./db');

pool.query('CREATE TABLE IF NOT EXISTS orders (id INT AUTO_INCREMENT PRIMARY KEY, item VARCHAR(100) NOT NULL)')
  .then(() => pool.end())
  .catch((err) => { console.error(err.message); process.exit(1); });
