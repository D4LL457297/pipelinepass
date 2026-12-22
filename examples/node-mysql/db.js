// The connection comes from DATABASE_URL, as set by the CI test job (or where the app runs).
const mysql = require('mysql2/promise');

module.exports = mysql.createPool(process.env.DATABASE_URL);
