'use strict';

const http = require('http');
const https = require('https');
const fsSync = require('fs');
const fs = require('fs/promises');
const path = require('path');
const { URL } = require('url');
const {
  scanDirectory,
  executeRenames,
  deleteFiles,
  removeEmptyRelDirs,
  listSubdirectories,
  pickNativeFolder,
} = require('./lib/fsOps');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_EXAMPLE_DIR = path.join(__dirname, 'Ejemplo');

function getConfiguredMediaDir() {
  const raw = (process.env.MEDIA_DIR || '').trim();
  return raw ? path.resolve(raw) : null;
}

async function resolveExistingDir(dirPath) {
  if (!dirPath) return null;
  try {
    const st = await fs.stat(dirPath);
    if (st.isDirectory()) return dirPath;
  } catch {
    // Directory does not exist
  }
  return null;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 5 * 1024 * 1024) {
      throw new Error('La solicitud supera el límite permitido.');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function createRequestHandler() {
  const undoStack = [];

  return async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/info' && req.method === 'GET') {
        const mediaDir = await resolveExistingDir(getConfiguredMediaDir());
        const exampleDir = await resolveExistingDir(DEFAULT_EXAMPLE_DIR);
        const defaultDir = mediaDir || exampleDir;
        const publicHttpsPortRaw = Number(process.env.PUBLIC_HTTPS_PORT);
        const publicHttpsPort =
          Number.isInteger(publicHttpsPortRaw) && publicHttpsPortRaw > 0 && publicHttpsPortRaw <= 65535
            ? publicHttpsPortRaw
            : null;
        const caddyCertUrl = (process.env.CADDY_CERT_URL || '').trim() || null;

        return sendJson(res, 200, {
          workspaceDir: __dirname,
          mediaDir,
          exampleDir,
          defaultDir,
          hasNativePicker: process.platform === 'win32',
          platform: process.platform,
          publicHttpsPort,
          caddyCertUrl,
          canUndo: undoStack.length > 0,
          undoCount: undoStack.length,
        });
      }

      if (pathname === '/api/pick-folder' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const fallbackDir = getConfiguredMediaDir() || DEFAULT_EXAMPLE_DIR;
        const selected = await pickNativeFolder(body.initialDir || fallbackDir);
        return sendJson(res, 200, { folder: selected });
      }

      if (pathname === '/api/browse' && req.method === 'GET') {
        const dir = parsedUrl.searchParams.get('dir') || '';
        const defaultRoot = await resolveExistingDir(getConfiguredMediaDir());
        const listing = await listSubdirectories(dir || defaultRoot || '');
        return sendJson(res, 200, listing);
      }

      if (pathname === '/api/scan' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.folder || typeof body.folder !== 'string') {
          return sendJson(res, 400, { error: 'Debes indicar la ruta de una carpeta.' });
        }
        const result = await scanDirectory(body.folder, body.options || {});
        return sendJson(res, 200, {
          ...result,
          canUndo: undoStack.length > 0,
        });
      }

      if (pathname === '/api/rename' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.folder || !Array.isArray(body.operations)) {
          return sendJson(res, 400, { error: 'Datos de renombrado incompletos.' });
        }

        const result = await executeRenames(body.folder, body.operations);
        if (result.renamed.length > 0) {
          undoStack.push({
            id: Date.now().toString(36),
            folder: path.resolve(body.folder),
            operations: result.renamed,
            createdDirs: result.createdDirs || [],
            timestamp: new Date().toISOString(),
          });
          if (undoStack.length > 30) undoStack.shift();
        }

        return sendJson(res, 200, {
          ...result,
          canUndo: undoStack.length > 0,
          undoCount: undoStack.length,
        });
      }

      if (pathname === '/api/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.folder || !Array.isArray(body.files)) {
          return sendJson(res, 400, { error: 'Datos de borrado incompletos.' });
        }
        const result = await deleteFiles(body.folder, body.files);
        return sendJson(res, 200, {
          ...result,
          canUndo: undoStack.length > 0,
          undoCount: undoStack.length,
        });
      }

      if (pathname === '/api/undo' && req.method === 'POST') {
        if (undoStack.length === 0) {
          return sendJson(res, 400, { error: 'No hay cambios recientes para deshacer.' });
        }

        const lastBatch = undoStack.pop();
        const reverseOps = lastBatch.operations
          .slice()
          .reverse()
          .map((op) => ({
            relDir: op.toRelDir !== undefined ? op.toRelDir : op.relDir,
            fromRelDir: op.toRelDir !== undefined ? op.toRelDir : op.relDir,
            toRelDir: op.fromRelDir !== undefined ? op.fromRelDir : op.relDir,
            from: op.to,
            to: op.from,
          }));

        const result = await executeRenames(lastBatch.folder, reverseOps);
        if (Array.isArray(lastBatch.createdDirs) && lastBatch.createdDirs.length > 0) {
          await removeEmptyRelDirs(lastBatch.folder, lastBatch.createdDirs);
        }
        return sendJson(res, 200, {
          folder: lastBatch.folder,
          restored: result.renamed,
          errors: result.errors,
          canUndo: undoStack.length > 0,
          undoCount: undoStack.length,
        });
      }

      // Serve shared renaming engine to the browser
      if (pathname === '/renamer.js' && req.method === 'GET') {
        const data = await fs.readFile(path.join(__dirname, 'lib', 'renamer.js'));
        res.writeHead(200, {
          'Content-Type': MIME_TYPES['.js'],
          'Cache-Control': 'no-store',
        });
        return res.end(data);
      }

      // Static file serving
      if (req.method === 'GET') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const fullPath = path.resolve(PUBLIC_DIR, relPath);
        if (!fullPath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          return res.end('Acceso denegado');
        }

        try {
          const data = await fs.readFile(fullPath);
          const ext = path.extname(fullPath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store',
          });
          return res.end(data);
        } catch {
          res.writeHead(404);
          return res.end('No encontrado');
        }
      }

      sendJson(res, 404, { error: 'Ruta no encontrada.' });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'Error interno del servidor.' });
    }
  };
}

function createServer() {
  return http.createServer(createRequestHandler());
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3456;
  const HOST = process.env.HOST || '127.0.0.1';
  const handler = createRequestHandler();
  const servers = [];

  const httpServer = http.createServer(handler);
  httpServer.listen(PORT, HOST, () => {
    const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
    console.log(`Renombra HTTP disponible en http://${displayHost}:${PORT} (escuchando en ${HOST}:${PORT})`);
  });
  servers.push(httpServer);

  const sslCertPath = (process.env.SSL_CERT_PATH || '').trim();
  const sslKeyPath = (process.env.SSL_KEY_PATH || '').trim();
  if (sslCertPath && sslKeyPath) {
    const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;
    const httpsServer = https.createServer(
      {
        cert: fsSync.readFileSync(sslCertPath),
        key: fsSync.readFileSync(sslKeyPath),
      },
      handler
    );
    httpsServer.listen(HTTPS_PORT, HOST, () => {
      const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
      console.log(`Renombra HTTPS disponible en https://${displayHost}:${HTTPS_PORT} (escuchando en ${HOST}:${HTTPS_PORT})`);
    });
    servers.push(httpsServer);
  }

  const shutdown = (signal) => {
    console.log(`Recibida señal ${signal}, cerrando servidor...`);
    let remaining = servers.length;
    for (const srv of servers) {
      srv.close(() => {
        remaining--;
        if (remaining === 0) process.exit(0);
      });
    }
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { createServer };
