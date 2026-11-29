/* Localhost: npm install && npm start  ->  http://localhost:3000 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const api = require('./api/index.js');

const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
const port = process.env.PORT || 3000;

http.createServer((req, res) => {
  if (req.url.startsWith('/api')) return api(req, res);
  const p = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(PUB, p === '/' ? 'index.html' : p);
  if (!f.startsWith(PUB) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.statusCode = 404; return res.end('Not found'); }
  res.setHeader('Content-Type', TYPES[path.extname(f)] || 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(port, () => console.log(`ISP CRM running on http://localhost:${port}`));
