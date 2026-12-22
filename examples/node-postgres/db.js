// The connection comes from DATABASE_URL, as set by the CI test job (or where the app runs).
const { Pool } = require('pg');

module.exports = new Pool({ connectionString: process.env.DATABASE_URL });
