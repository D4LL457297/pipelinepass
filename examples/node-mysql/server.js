const http = require('http');
const pool = require('./db');

http.createServer(async (req, res) => {
  if (req.url === '/orders') {
    const [rows] = await pool.query('SELECT item FROM orders ORDER BY id');
    res.end(JSON.stringify(rows.map((r) => r.item)));
    return;
  }
  res.end('ok\n');
}).listen(Number(process.env.PORT) || 3000, '0.0.0.0');
