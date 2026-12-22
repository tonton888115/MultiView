const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'docs');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

http
  .createServer((req, res) => {
    let p;
    try {
      p = decodeURIComponent(req.url.split('?')[0]);
    } catch {
      res.writeHead(400);
      res.end('bad request');
      return;
    }
    if (p === '/') p = '/index.html';
    const file = path.join(root, p);
    // docs/ の外(../ など)は読ませない。
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  })
  // 同じネットワークの他の端末から読めないよう、この PC からだけ受け付ける。
  .listen(5051, '127.0.0.1', () => console.log('serving docs/ on http://localhost:5051'));
