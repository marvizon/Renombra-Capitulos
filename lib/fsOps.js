'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { planBatch, normalizeRelDir, joinRelPath } = require('./renamer');

const INVALID_WIN_CHARS = /[<>:"/\\|?*\x00-\x1f]/;
const IS_CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

function isValidFilename(name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  if (name === '.' || name === '..') return false;
  if (INVALID_WIN_CHARS.test(name)) return false;
  if (name.endsWith(' ') || name.endsWith('.')) return false;
  return true;
}

function parseSafeRelSegments(relDir) {
  const clean = normalizeRelDir(relDir || '');
  if (!clean) return { ok: true, clean: '', segments: [] };
  const segments = clean.split('/');
  for (const seg of segments) {
    if (!isValidFilename(seg)) {
      return { ok: false, clean, segments: [] };
    }
  }
  return { ok: true, clean, segments };
}

function resolveRelPath(baseDir, relDir) {
  const parsed = parseSafeRelSegments(relDir);
  if (!parsed.ok) return null;
  const fullPath = path.resolve(baseDir, ...parsed.segments);
  if (!isInsideBase(baseDir, fullPath)) return null;
  return { clean: parsed.clean, segments: parsed.segments, fullPath };
}

function isInsideBase(baseDir, targetPath) {
  const rel = path.relative(baseDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a relative directory segment by segment and records any newly created
 * relative directories so undo can clean them up safely if they become empty.
 */
async function ensureRelDir(baseDir, relDir, createdDirsSet) {
  const parsed = parseSafeRelSegments(relDir);
  if (!parsed.ok) {
    throw new Error(`Nombre de carpeta destino no válido: "${relDir}".`);
  }

  let currentAbs = baseDir;
  let currentRel = '';

  for (const seg of parsed.segments) {
    currentAbs = path.join(currentAbs, seg);
    currentRel = currentRel ? `${currentRel}/${seg}` : seg;
    if (!isInsideBase(baseDir, currentAbs)) {
      throw new Error('Ruta de destino fuera de la carpeta seleccionada.');
    }
    const exists = await pathExists(currentAbs);
    if (!exists) {
      await fs.mkdir(currentAbs);
      if (createdDirsSet) createdDirsSet.add(currentRel);
    } else {
      const st = await fs.stat(currentAbs);
      if (!st.isDirectory()) {
        throw new Error(`Ya existe un archivo con el nombre de la carpeta "${currentRel}".`);
      }
    }
  }

  return currentAbs;
}

/**
 * Safely removes empty directories (never deletes non-empty directories or baseDir).
 */
async function removeEmptyRelDirs(baseDir, relDirs) {
  const removed = [];
  const sorted = Array.from(new Set(Array.from(relDirs || []).map(normalizeRelDir).filter(Boolean)))
    .sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length);

  for (const relDir of sorted) {
    const resolved = resolveRelPath(baseDir, relDir);
    if (!resolved || !resolved.clean) continue;
    try {
      await fs.rmdir(resolved.fullPath);
      removed.push(resolved.clean);
    } catch {
      // Directory is not empty or already removed — safely leave untouched
    }
  }

  return removed;
}

async function scanDirectory(rootDir, options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const stat = await fs.stat(resolvedRoot);
  if (!stat.isDirectory()) {
    throw new Error('La ruta indicada no es una carpeta válida.');
  }

  const recursive = Boolean(options.recursive);
  const collectedFiles = [];
  let rootSubdirCount = 0;

  async function walk(currentDir, relDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const subdirs = [];

    for (const entry of entries) {
      if (entry.isFile()) {
        const fullPath = path.join(currentDir, entry.name);
        let size = 0;
        let mtimeMs = 0;
        try {
          const st = await fs.stat(fullPath);
          size = st.size;
          mtimeMs = st.mtimeMs;
        } catch {
          // Ignore transient stat issues
        }
        collectedFiles.push({
          name: entry.name,
          relDir,
          size,
          mtimeMs,
        });
      } else if (entry.isDirectory()) {
        subdirs.push(entry.name);
      }
    }

    if (relDir === '') {
      rootSubdirCount = subdirs.length;
    }

    if (recursive) {
      subdirs.sort((a, b) =>
        a.localeCompare(b, 'es', { numeric: true, sensitivity: 'base' })
      );
      for (const sub of subdirs) {
        const nextRel = relDir ? `${relDir}/${sub}` : sub;
        await walk(path.join(currentDir, sub), nextRel);
      }
    }
  }

  await walk(resolvedRoot, '');

  collectedFiles.sort((a, b) => {
    const dirCmp = a.relDir.localeCompare(b.relDir, 'es', { numeric: true, sensitivity: 'base' });
    if (dirCmp !== 0) return dirCmp;
    return a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' });
  });

  // Plan across the ENTIRE batch so series titles normalize globally and
  // cross-folder destination collisions are detected.
  const allPlanned = planBatch(
    collectedFiles,
    {
      ...options,
      rootFolderName: path.basename(resolvedRoot),
    },
    IS_CASE_INSENSITIVE
  );

  const seriesKeys = new Set(allPlanned.filter((f) => f.seriesKey).map((f) => f.seriesKey));

  const summary = {
    total: allPlanned.length,
    ready: allPlanned.filter((f) => f.status === 'ready').length,
    unchanged: allPlanned.filter((f) => f.status === 'unchanged').length,
    unmatched: allPlanned.filter((f) => f.status === 'unmatched').length,
    conflict: allPlanned.filter((f) => f.status === 'conflict').length,
    deleteSuggested: allPlanned.filter((f) => f.status === 'unmatched' && f.deleteSuggested).length,
    seriesCount: seriesKeys.size,
    subdirCount: rootSubdirCount,
  };

  return {
    folder: resolvedRoot,
    files: allPlanned,
    summary,
  };
}

/**
 * Safely executes a batch of renames and/or cross-folder moves inside baseDir.
 * Uses direct single-step fs.rename whenever the destination is unoccupied,
 * and falls back to non-dot temp staging only for case-only or chained/swapped renames.
 */
async function executeRenames(baseDir, operations) {
  const resolvedBase = path.resolve(baseDir);
  const st = await fs.stat(resolvedBase);
  if (!st.isDirectory()) {
    throw new Error('La carpeta seleccionada no existe o no es válida.');
  }

  if (!Array.isArray(operations) || operations.length === 0) {
    return { renamed: [], errors: [], createdDirs: [], removedEmptyDirs: [] };
  }

  const norm = (s) => (IS_CASE_INSENSITIVE ? s.toLowerCase() : s);
  const errors = [];
  const validOps = [];
  const targetClaims = new Map();
  const movingSources = new Set();

  for (const rawOp of operations) {
    const fromRelInput = rawOp.fromRelDir !== undefined ? rawOp.fromRelDir : rawOp.relDir;
    const toRelInput = rawOp.toRelDir !== undefined ? rawOp.toRelDir : fromRelInput;
    const from = rawOp.from;
    const to = rawOp.to;

    if (!isValidFilename(from) || !isValidFilename(to)) {
      errors.push({
        fromRelDir: normalizeRelDir(fromRelInput || ''),
        toRelDir: normalizeRelDir(toRelInput || ''),
        from,
        to,
        error: 'Nombre de archivo no válido.',
      });
      continue;
    }

    const fromDir = resolveRelPath(resolvedBase, fromRelInput || '');
    const toDir = resolveRelPath(resolvedBase, toRelInput || '');
    if (!fromDir || !toDir) {
      errors.push({
        fromRelDir: normalizeRelDir(fromRelInput || ''),
        toRelDir: normalizeRelDir(toRelInput || ''),
        from,
        to,
        error: 'Ruta fuera de la carpeta seleccionada o nombre de carpeta no válido.',
      });
      continue;
    }

    const fromRelPath = joinRelPath(fromDir.clean, from);
    const toRelPath = joinRelPath(toDir.clean, to);
    if (fromRelPath === toRelPath) continue;

    const srcAbs = path.join(fromDir.fullPath, from);
    const dstAbs = path.join(toDir.fullPath, to);

    if (!(await pathExists(srcAbs))) {
      errors.push({
        relDir: fromDir.clean,
        fromRelDir: fromDir.clean,
        toRelDir: toDir.clean,
        from,
        to,
        error: `No se encontró el archivo original "${fromRelPath}".`,
      });
      continue;
    }

    const targetKey = norm(toRelPath);
    if (targetClaims.has(targetKey)) {
      errors.push({
        relDir: fromDir.clean,
        fromRelDir: fromDir.clean,
        toRelDir: toDir.clean,
        from,
        to,
        error: `Conflicto: otro archivo también intenta ubicarse en "${toRelPath}".`,
      });
      continue;
    }

    targetClaims.set(targetKey, true);
    movingSources.add(norm(fromRelPath));
    validOps.push({
      relDir: fromDir.clean,
      fromRelDir: fromDir.clean,
      toRelDir: toDir.clean,
      from,
      to,
      fromRelPath,
      toRelPath,
      srcAbs,
      dstAbs,
    });
  }

  // Filter out ops targeting an existing untouched file
  const executableOps = [];
  for (const op of validOps) {
    const targetKey = norm(op.toRelPath);
    const sourceKey = norm(op.fromRelPath);
    const targetExists = await pathExists(op.dstAbs);
    const isSameFile = targetKey === sourceKey;
    const targetIsMovingAway = movingSources.has(targetKey);

    if (targetExists && !isSameFile && !targetIsMovingAway) {
      errors.push({
        relDir: op.fromRelDir,
        fromRelDir: op.fromRelDir,
        toRelDir: op.toRelDir,
        from: op.from,
        to: op.to,
        error: `Ya existe un archivo en "${op.toRelPath}".`,
      });
      continue;
    }
    executableOps.push(op);
  }

  if (executableOps.length === 0) {
    return { renamed: [], errors, createdDirs: [], removedEmptyDirs: [] };
  }

  const createdDirsSet = new Set();
  const touchedSourceDirs = new Set();
  const renamed = [];

  // Ensure every needed destination directory exists before renaming
  const readyOps = [];
  for (const op of executableOps) {
    try {
      await ensureRelDir(resolvedBase, op.toRelDir, createdDirsSet);
      readyOps.push(op);
    } catch (err) {
      errors.push({
        relDir: op.fromRelDir,
        fromRelDir: op.fromRelDir,
        toRelDir: op.toRelDir,
        from: op.from,
        to: op.to,
        error: err.message,
      });
    }
  }

  // Split direct single-step renames vs two-phase staged renames.
  // Never prefix temp names with "." because SMB/Samba marks dot-files as Hidden.
  const directOps = [];
  const stagedOps = [];

  for (const op of readyOps) {
    const targetKey = norm(op.toRelPath);
    const sourceKey = norm(op.fromRelPath);
    const isSameFile = targetKey === sourceKey;
    const targetOccupied = movingSources.has(targetKey) && !isSameFile;
    if (isSameFile || targetOccupied) {
      stagedOps.push(op);
    } else {
      directOps.push(op);
    }
  }

  // 1. Direct single-step renames/moves (no temp file)
  for (const op of directOps) {
    try {
      await fs.rename(op.srcAbs, op.dstAbs);
      renamed.push({
        relDir: op.fromRelDir,
        fromRelDir: op.fromRelDir,
        toRelDir: op.toRelDir,
        from: op.from,
        to: op.to,
      });
      if (op.fromRelDir && op.fromRelDir !== op.toRelDir) {
        touchedSourceDirs.add(op.fromRelDir);
      }
    } catch (err) {
      errors.push({
        relDir: op.fromRelDir,
        fromRelDir: op.fromRelDir,
        toRelDir: op.toRelDir,
        from: op.from,
        to: op.to,
        error: `No se pudo renombrar o mover: ${err.message}`,
      });
    }
  }

  // 2. Two-phase staged renames only for case-only or chained/swapped paths
  if (stagedOps.length > 0) {
    const staged = [];
    const batchTag = crypto.randomBytes(4).toString('hex');

    for (let i = 0; i < stagedOps.length; i++) {
      const op = stagedOps[i];
      const tmpName = `renombra_tmp_${batchTag}_${i}_${op.from}`;
      const tmpPath = path.join(path.dirname(op.srcAbs), tmpName);
      try {
        await fs.rename(op.srcAbs, tmpPath);
        staged.push({ op, tmpPath });
      } catch (err) {
        errors.push({
          relDir: op.fromRelDir,
          fromRelDir: op.fromRelDir,
          toRelDir: op.toRelDir,
          from: op.from,
          to: op.to,
          error: `No se pudo renombrar: ${err.message}`,
        });
      }
    }

    for (const item of staged) {
      const { op, tmpPath } = item;
      try {
        await fs.rename(tmpPath, op.dstAbs);
        renamed.push({
          relDir: op.fromRelDir,
          fromRelDir: op.fromRelDir,
          toRelDir: op.toRelDir,
          from: op.from,
          to: op.to,
        });
        if (op.fromRelDir && op.fromRelDir !== op.toRelDir) {
          touchedSourceDirs.add(op.fromRelDir);
        }
      } catch (err) {
        try {
          await fs.rename(tmpPath, op.srcAbs);
        } catch {
          // Best-effort rollback
        }
        errors.push({
          relDir: op.fromRelDir,
          fromRelDir: op.fromRelDir,
          toRelDir: op.toRelDir,
          from: op.from,
          to: op.to,
          error: `Error al finalizar el renombrado: ${err.message}`,
        });
      }
    }
  }

  // Safely clean up any emptied non-root source directories (and empty parents up to baseDir)
  const dirsToCheck = new Set();
  for (const dir of touchedSourceDirs) {
    let cur = dir;
    while (cur) {
      dirsToCheck.add(cur);
      const lastSlash = cur.lastIndexOf('/');
      cur = lastSlash > 0 ? cur.slice(0, lastSlash) : '';
    }
  }
  const removedEmptyDirs = await removeEmptyRelDirs(resolvedBase, dirsToCheck);

  return {
    renamed,
    errors,
    createdDirs: Array.from(createdDirsSet),
    removedEmptyDirs,
  };
}

/**
 * Permanently deletes specified regular files inside baseDir.
 * Refuses directories, symlinks, invalid names, or paths outside baseDir.
 */
async function deleteFiles(baseDir, items) {
  const resolvedBase = path.resolve(baseDir);
  const st = await fs.stat(resolvedBase);
  if (!st.isDirectory()) {
    throw new Error('La carpeta seleccionada no existe o no es válida.');
  }

  if (!Array.isArray(items) || items.length === 0) {
    return { deleted: [], errors: [] };
  }

  const deleted = [];
  const errors = [];

  for (const item of items) {
    const relDirInput = item.relDir || '';
    const name = item.name;
    const relPath = joinRelPath(relDirInput, name || '');

    if (!isValidFilename(name)) {
      errors.push({ relDir: normalizeRelDir(relDirInput), name, error: 'Nombre de archivo no válido.' });
      continue;
    }

    const dirInfo = resolveRelPath(resolvedBase, relDirInput);
    if (!dirInfo) {
      errors.push({ relDir: normalizeRelDir(relDirInput), name, error: 'Ruta fuera de la carpeta seleccionada.' });
      continue;
    }

    const fullPath = path.join(dirInfo.fullPath, name);
    if (!isInsideBase(resolvedBase, fullPath)) {
      errors.push({ relDir: dirInfo.clean, name, error: 'Ruta fuera de la carpeta seleccionada.' });
      continue;
    }

    try {
      const lst = await fs.lstat(fullPath);
      if (!lst.isFile()) {
        errors.push({ relDir: dirInfo.clean, name, error: `"${relPath}" no es un archivo regular.` });
        continue;
      }
      await fs.unlink(fullPath);
      deleted.push({ relDir: dirInfo.clean, name });
    } catch (err) {
      errors.push({ relDir: dirInfo.clean, name, error: `No se pudo borrar "${relPath}": ${err.message}` });
    }
  }

  return { deleted, errors };
}

async function listSubdirectories(dirPath) {
  if (!dirPath) {
    if (process.platform === 'win32') {
      const drives = [];
      for (let code = 65; code <= 90; code++) {
        const drive = `${String.fromCharCode(code)}:\\`;
        try {
          await fs.access(drive);
          drives.push({ name: drive, path: drive });
        } catch {
          // Drive not present
        }
      }
      return { current: '', parent: null, folders: drives };
    }
    dirPath = '/';
  }

  const resolved = path.resolve(dirPath);
  const entries = await fs.readdir(resolved, { withFileTypes: true });
  const folders = entries
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, path: path.join(resolved, e.name) }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' })
    );

  const parentDir = path.dirname(resolved);
  const parent = parentDir === resolved ? (process.platform === 'win32' ? '' : null) : parentDir;

  return { current: resolved, parent, folders };
}

function pickNativeFolder(initialDir) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      return reject(new Error('El selector nativo solo está disponible en Windows.'));
    }

    const safeInitial = (initialDir || '').replace(/'/g, "''");
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.StartPosition = "CenterScreen"',
      '$owner.Opacity = 0',
      '$owner.ShowInTaskbar = $false',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = "Selecciona la carpeta con los archivos a renombrar"',
      '$dialog.ShowNewFolderButton = $false',
      safeInitial ? `if (Test-Path -LiteralPath '${safeInitial}') { $dialog.SelectedPath = '${safeInitial}' }` : '',
      '$result = $dialog.ShowDialog($owner)',
      '$owner.Dispose()',
      'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $dialog.SelectedPath }',
    ]
      .filter(Boolean)
      .join('; ');

    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', psScript],
      { encoding: 'utf8', windowsHide: true, timeout: 120000 },
      (err, stdout) => {
        if (err) {
          return reject(new Error('No se pudo abrir el selector de carpetas del sistema.'));
        }
        const selected = (stdout || '').trim();
        resolve(selected || null);
      }
    );
  });
}

module.exports = {
  scanDirectory,
  executeRenames,
  deleteFiles,
  removeEmptyRelDirs,
  listSubdirectories,
  pickNativeFolder,
};
