// Temporary localhost server for authenticating the owner during setup.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const files = new Set(['index.html','style.css','config.js','app.js','manifest.json','sw.js','icons/icon-180.png','icons/icon-192.png','icons/icon-512.png']);
http.createServer((req,res)=>{
  const name = decodeURIComponent(new URL(req.url,'http://localhost').pathname).replace(/^\//,'') || 'index.html';
  if(!files.has(name)){ res.writeHead(404).end(); return; }
  const type=({'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.png':'image/png'})[path.extname(name)]||'application/octet-stream';
  res.setHeader('Content-Type',type);
  res.setHeader('Cache-Control','no-store');
  fs.createReadStream(path.join(root,name)).on('error',()=>res.writeHead(404).end()).pipe(res);
}).listen(8765,'127.0.0.1',()=>console.log('Setup server: http://127.0.0.1:8765/'));
