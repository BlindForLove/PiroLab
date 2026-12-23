// Servidor local mínimo: solo accesible desde este ordenador.
const http = require('http'), fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const PORT = 8420, DIR = path.join(__dirname, 'app'), URL_ = `http://localhost:${PORT}/`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function openBrowser() {
  if (process.argv.includes('--no-open')) return;
  // El puerto USB desde la web solo funciona en Chrome y Edge
  const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const exe = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe']
    .flatMap(e => bases.map(b => path.join(b, e))).find(f => fs.existsSync(f));
  if (exe) spawn(exe, [`--app=${URL_}`], { detached: true, stdio: 'ignore' }).unref();
  else console.log(`Abre ${URL_} en Chrome o Edge`);
}

http.createServer((q, r) => {
  const name = q.url.split('?')[0].slice(1) || 'index.html', type = TYPES[path.extname(name)];
  if (!type || !fs.readdirSync(DIR).includes(name)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  fs.createReadStream(path.join(DIR, name)).pipe(r);
}).on('error', e => {
  if (e.code !== 'EADDRINUSE') throw e;
  openBrowser(); // ya estaba en marcha
}).listen(PORT, 'localhost', () => { console.log(`En marcha en ${URL_}  (cierra esta ventana para apagarlo)`); openBrowser(); });
