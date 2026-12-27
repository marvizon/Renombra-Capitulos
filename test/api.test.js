'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');

async function startTestServer() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function listFilesRecursive(root, rel = '') {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(root, nextRel)));
    } else {
      results.push(nextRel);
    }
  }
  return results.sort();
}

test('scans folder read-only and proposes exact expected names and folders', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renombra-scan-'));
  const { server, baseUrl } = await startTestServer();
  try {
    await fs.writeFile(path.join(tmpDir, 'Nocturno 1X9 HDTV XviD Castellano.avi'), 'a');
    await fs.writeFile(path.join(tmpDir, 'Nocturno 1X10 HDTV XviD Castellano.avi'), 'b');

    const infoRes = await fetch(`${baseUrl}/api/info`);
    const info = await infoRes.json();
    assert.equal(infoRes.status, 200);
    assert.ok(info.workspaceDir);
    assert.equal('publicHttpsPort' in info, true);
    assert.equal('caddyCertUrl' in info, true);

    const { status, data } = await postJson(`${baseUrl}/api/scan`, {
      folder: tmpDir,
      options: { organizeFolders: true },
    });
    assert.equal(status, 200);
    assert.equal(data.files.length, 2);

    const byOrig = new Map(data.files.map((f) => [f.originalName, f]));
    assert.equal(
      byOrig.get('Nocturno 1X9 HDTV XviD Castellano.avi').targetRelPath,
      'Nocturno/Temporada 1/Nocturno 1X09.avi'
    );
    assert.equal(
      byOrig.get('Nocturno 1X10 HDTV XviD Castellano.avi').targetRelPath,
      'Nocturno/Temporada 1/Nocturno 1X10.avi'
    );
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('groups series and seasons, cleans empty source folders, and supports full undo', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renombra-group-'));
  const { server, baseUrl } = await startTestServer();

  try {
    await fs.mkdir(path.join(tmpDir, 'Furia.HDTV'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'Furia.HDTV', 'furia 1x9 HDTV.avi'), 'ep1');
    await fs.writeFile(path.join(tmpDir, 'Furia 2X01.avi'), 'ep2');
    await fs.writeFile(path.join(tmpDir, 'Nocturno 1X9 HDTV.avi'), 'n1');
    await fs.writeFile(path.join(tmpDir, 'Nocturno 1X9 HDTV.srt'), 'n1s');
    await fs.writeFile(path.join(tmpDir, 'leeme.txt'), 'junk');

    // 1. Scan recursively with organizeFolders
    const scanRes = await postJson(`${baseUrl}/api/scan`, {
      folder: tmpDir,
      options: { recursive: true, organizeFolders: true },
    });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.data.summary.ready, 4);
    assert.equal(scanRes.data.summary.unmatched, 1);
    assert.equal(scanRes.data.summary.seriesCount, 2);

    const ops = scanRes.data.files
      .filter((f) => f.status === 'ready')
      .map((f) => ({
        fromRelDir: f.relDir,
        toRelDir: f.targetRelDir,
        from: f.originalName,
        to: f.newName,
      }));

    // 2. Execute rename + organize
    const renameRes = await postJson(`${baseUrl}/api/rename`, {
      folder: tmpDir,
      operations: ops,
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.data.renamed.length, 4);
    assert.equal(renameRes.data.errors.length, 0);
    assert.equal(renameRes.data.canUndo, true);

    assert.deepEqual(await listFilesRecursive(tmpDir), [
      'Furia/Temporada 1/Furia 1X09.avi',
      'Furia/Temporada 2/Furia 2X01.avi',
      'Nocturno/Temporada 1/Nocturno 1X09.avi',
      'Nocturno/Temporada 1/Nocturno 1X09.srt',
      'leeme.txt',
    ]);

    // Emptied source directory Furia.HDTV should have been cleaned up
    await assert.rejects(() => fs.access(path.join(tmpDir, 'Furia.HDTV')));

    // 3. Undo moves files back and removes newly created empty folders
    const undoRes = await postJson(`${baseUrl}/api/undo`, {});
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.data.restored.length, 4);
    assert.equal(undoRes.data.errors.length, 0);

    assert.deepEqual(await listFilesRecursive(tmpDir), [
      'Furia 2X01.avi',
      'Furia.HDTV/furia 1x9 HDTV.avi',
      'Nocturno 1X9 HDTV.avi',
      'Nocturno 1X9 HDTV.srt',
      'leeme.txt',
    ]);
    await assert.rejects(() => fs.access(path.join(tmpDir, 'Furia')));
    await assert.rejects(() => fs.access(path.join(tmpDir, 'Nocturno')));
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('deletes only validated regular unmatched files and rejects traversal or directories', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renombra-del-'));
  const { server, baseUrl } = await startTestServer();

  try {
    await fs.mkdir(path.join(tmpDir, 'sub'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'sample.avi'), 'sample');
    await fs.writeFile(path.join(tmpDir, 'sub', 'info.nfo'), 'nfo');
    await fs.writeFile(path.join(tmpDir, 'keep.txt'), 'keep');

    const delRes = await postJson(`${baseUrl}/api/delete`, {
      folder: tmpDir,
      files: [
        { relDir: '', name: 'sample.avi' },
        { relDir: 'sub', name: 'info.nfo' },
        { relDir: '', name: 'sub' }, // directory — must be refused
        { relDir: '..', name: 'escape.txt' }, // traversal — must be refused
      ],
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted.length, 2);
    assert.equal(delRes.data.errors.length, 2);

    assert.deepEqual(await listFilesRecursive(tmpDir), ['keep.txt']);
    const subStat = await fs.stat(path.join(tmpDir, 'sub'));
    assert.equal(subStat.isDirectory(), true);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('recognizes real Ejemplo/Furia structure as unchanged when scanning recursively', async () => {
  const ejemploDir = path.join(__dirname, '..', 'Ejemplo');
  const { server, baseUrl } = await startTestServer();
  try {
    const scanRes = await postJson(`${baseUrl}/api/scan`, {
      folder: ejemploDir,
      options: { recursive: true, organizeFolders: true },
    });
    assert.equal(scanRes.status, 200);
    assert.ok(scanRes.data.files.length >= 16);
    assert.equal(scanRes.data.summary.ready, 0);
    assert.equal(scanRes.data.summary.conflict, 0);
    assert.equal(scanRes.data.summary.unmatched, 0);
    assert.equal(scanRes.data.summary.unchanged, scanRes.data.files.length);
  } finally {
    server.close();
  }
});

test('handles case-only renames without hidden dot temp files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'renombra-case-'));
  const { server, baseUrl } = await startTestServer();

  try {
    await fs.writeFile(path.join(tmpDir, 'Nocturno 1x09.avi'), 'content');
    const renameRes = await postJson(`${baseUrl}/api/rename`, {
      folder: tmpDir,
      operations: [{ relDir: '', from: 'Nocturno 1x09.avi', to: 'Nocturno 1X09.avi' }],
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.data.renamed.length, 1);
    assert.equal(renameRes.data.errors.length, 0);

    const files = await fs.readdir(tmpDir);
    assert.deepEqual(files, ['Nocturno 1X09.avi']);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('serves static web assets and health endpoint cleanly', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Renombra'));

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);

    const renamerRes = await fetch(`${baseUrl}/renamer.js`);
    assert.equal(renamerRes.status, 200);
    const renamerCode = await renamerRes.text();
    assert.ok(renamerCode.includes('computeRename'));
  } finally {
    server.close();
  }
});
