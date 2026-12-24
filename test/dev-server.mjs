// Runs the whole museum on this computer: http://localhost:8080
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startApi, CURATOR_KEY } from './server.mjs';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const ROOT = join(import.meta.dirname, '..', 'docs');

export async function startSite({ sitePort = 8080, apiPort = 8787, persist } = {}) {
  const api = startApi({ port: apiPort, origins: `http://localhost:${sitePort}`, persist });
  await api.ready;
  const site = createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
    const file = normalize(join(ROOT, path.endsWith('/') ? `${path}index.html` : path));
    try {
      if (!file.startsWith(ROOT + sep)) throw new Error('outside');
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch {
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end(await readFile(join(ROOT, '404.html')));
    }
  });
  await new Promise((resolve, reject) => site.once('error', reject).listen(sitePort, 'localhost', resolve));
  return { api, stop: async () => { site.closeAllConnections(); site.close(); await api.dispose(); } };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startSite({ persist: '.data' });
  console.log(`Museum:  http://localhost:8080\nDesk:    http://localhost:8080/desk.html  (key: ${CURATOR_KEY})`);
}
