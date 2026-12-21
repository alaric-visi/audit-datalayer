/**
 * Standalone production Node server for Audit DataLayer.
 * Serves built static assets from ./dist and handles GET /api/fetch-page & /api/capture-page.
 *
 * Usage:
 *   npm run build
 *   npm start
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

register();

const { handleProxyRequest } = await import('./netlify/lib/page-proxy.ts');
const { handleCaptureRequest } = await import('./netlify/lib/browser-capture.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const PORT = Number(process.env.PORT || 8765);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  const pathname = url.split('?')[0] || '/';

  if (pathname === '/api/fetch-page' || pathname === '/api/capture-page') {
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }
      const host = req.headers.host || `localhost:${PORT}`;
      const webReq = new Request(`http://${host}${url}`, {
        method: req.method || 'GET',
        headers,
      });
      const webRes =
        pathname === '/api/fetch-page'
          ? await handleProxyRequest(webReq)
          : await handleCaptureRequest(webReq, { budgetMs: 24_000 });

      res.statusCode = webRes.status;
      webRes.headers.forEach((val, key) => res.setHeader(key, val));
      res.end(await webRes.text());
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code: 'upstream_error',
            message: err instanceof Error ? err.message : 'Internal server error',
          },
          message: err instanceof Error ? err.message : 'Internal server error',
        }),
      );
    }
    return;
  }

  let filePath = path.join(DIST_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(DIST_DIR)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.statusCode = 404;
    res.end('Not found. Run `npm run build` first.');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, () => {
  console.log(`Audit DataLayer listening on http://localhost:${PORT}`);
});
