'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeRename, planBatch, sanitizeFolderName } = require('../lib/renamer');

test('renames user example files accurately', () => {
  const r1 = computeRename('Nocturno 1X9 HDTV XviD Castellano.avi');
  assert.equal(r1.matched, true);
  assert.equal(r1.status, 'ready');
  assert.equal(r1.newName, 'Nocturno 1X09.avi');
  assert.equal(r1.ext, '.avi');
  assert.equal(r1.parts.rawSuffix, ' HDTV XviD Castellano');

  const r2 = computeRename('Nocturno 1X10 HDTV XviD Castellano.avi');
  assert.equal(r2.matched, true);
  assert.equal(r2.status, 'ready');
  assert.equal(r2.newName, 'Nocturno 1X10.avi');
  assert.equal(r2.ext, '.avi');
});

test('preserves arbitrary original extensions and casing', () => {
  assert.equal(computeRename('Nocturno 1X9 HDTV.mkv').newName, 'Nocturno 1X09.mkv');
  assert.equal(computeRename('Nocturno 1X9 HDTV.MP4').newName, 'Nocturno 1X09.MP4');
  assert.equal(computeRename('Nocturno 1X9 HDTV.srt').newName, 'Nocturno 1X09.srt');
  assert.equal(computeRename('Nocturno 1X9 HDTV').newName, 'Nocturno 1X09');
});

test('handles lowercase x, multi-word titles, dashes, brackets, and dot-separated names', () => {
  assert.equal(computeRename('Juego de Tronos - 2x3 [1080p Dual].mkv').newName, 'Juego de Tronos 2X03.mkv');
  assert.equal(computeRename('Mi.Serie.Favorita.1x4.HDTV.avi').newName, 'Mi Serie Favorita 1X04.avi');
  assert.equal(computeRename('Dr. House 1x05 DVDRip.avi').newName, 'Dr. House 1X05.avi');
  assert.equal(computeRename('24 1X7 HDTV.mp4').newName, '24 1X07.mp4');
  assert.equal(computeRename('Nocturno [1X9] Castellano.avi').newName, 'Nocturno 1X09.avi');
});

test('supports S01E09 input format and customizable output format', () => {
  assert.equal(computeRename('Nocturno S01E9 HDTV.mkv').newName, 'Nocturno 1X09.mkv');
  assert.equal(
    computeRename('Nocturno 1X9 HDTV.avi', { format: 'SE', seasonDigits: 2, episodeDigits: 2 }).newName,
    'Nocturno S01E09.avi'
  );
  assert.equal(
    computeRename('Nocturno 1X9 HDTV.avi', { format: 'x', episodeDigits: 2 }).newName,
    'Nocturno 1x09.avi'
  );
});

test('ignores video resolutions like 1920x1080 and unmatched files', () => {
  const res = computeRename('Pelicula 1920x1080 BluRay.mkv');
  assert.equal(res.matched, false);
  assert.equal(res.status, 'unmatched');

  const res2 = computeRename('notas.txt');
  assert.equal(res2.matched, false);
  assert.equal(res2.status, 'unmatched');
});

test('marks already-clean files as unchanged when flat mode is used', () => {
  const batch = planBatch([{ name: 'Nocturno 1X09.avi' }], { organizeFolders: false }, true);
  assert.equal(batch[0].matched, true);
  assert.equal(batch[0].status, 'unchanged');
  assert.equal(batch[0].newName, 'Nocturno 1X09.avi');
  assert.equal(batch[0].targetRelDir, '');
});

test('groups files with common name into canonical Serie/Temporada N folders', () => {
  const batch = planBatch(
    [
      { name: 'furia 1x1 HDTV.avi', relDir: '' },
      { name: 'Furia 1X02.avi', relDir: '' },
      { name: 'Furia 1X3 BluRay.avi', relDir: '' },
      { name: 'FURIA.2x1.HDTV.mkv', relDir: '' },
      { name: 'Nocturno 1X9 HDTV.avi', relDir: '' },
    ],
    { organizeFolders: true, rootFolderName: 'Descargas' },
    true
  );

  const byOrig = new Map(batch.map((f) => [f.originalName, f]));
  assert.equal(byOrig.get('furia 1x1 HDTV.avi').targetRelPath, 'Furia/Temporada 1/Furia 1X01.avi');
  assert.equal(byOrig.get('Furia 1X02.avi').targetRelPath, 'Furia/Temporada 1/Furia 1X02.avi');
  assert.equal(byOrig.get('Furia 1X02.avi').needsRename, false);
  assert.equal(byOrig.get('Furia 1X02.avi').needsMove, true);
  assert.equal(byOrig.get('Furia 1X3 BluRay.avi').targetRelPath, 'Furia/Temporada 1/Furia 1X03.avi');
  assert.equal(byOrig.get('FURIA.2x1.HDTV.mkv').targetRelPath, 'Furia/Temporada 2/Furia 2X01.mkv');
  // Single-season series still goes inside Serie/Temporada 1/
  assert.equal(byOrig.get('Nocturno 1X9 HDTV.avi').targetRelPath, 'Nocturno/Temporada 1/Nocturno 1X09.avi');
});

test('avoids Serie/Serie nesting when opened directly inside the series folder', () => {
  const batch = planBatch(
    [
      { name: 'Furia 1X01.avi', relDir: '' },
      { name: 'Furia 2X01.avi', relDir: '' },
      { name: 'Nocturno 1X01.avi', relDir: '' },
    ],
    { organizeFolders: true, rootFolderName: 'Furia' },
    true
  );

  const byOrig = new Map(batch.map((f) => [f.originalName, f]));
  assert.equal(byOrig.get('Furia 1X01.avi').targetRelPath, 'Temporada 1/Furia 1X01.avi');
  assert.equal(byOrig.get('Furia 2X01.avi').targetRelPath, 'Temporada 2/Furia 2X01.avi');
  assert.equal(byOrig.get('Nocturno 1X01.avi').targetRelPath, 'Nocturno/Temporada 1/Nocturno 1X01.avi');
});

test('keeps episodes in place when opened directly inside their own Temporada N folder', () => {
  const batch = planBatch(
    [{ name: 'Furia 1X01.avi', relDir: '' }],
    { organizeFolders: true, rootFolderName: 'Temporada 1' },
    true
  );
  assert.equal(batch[0].targetRelDir, '');
  assert.equal(batch[0].status, 'unchanged');
});

test('recognizes already-organized Furia/Temporada N structure as unchanged', () => {
  const batch = planBatch(
    [
      { name: 'Furia 1X01.avi', relDir: 'Furia/Temporada 1' },
      { name: 'Furia 2X01.avi', relDir: 'Furia/Temporada 2' },
    ],
    { organizeFolders: true, rootFolderName: 'Ejemplo' },
    true
  );
  assert.equal(batch[0].status, 'unchanged');
  assert.equal(batch[1].status, 'unchanged');
});

test('detects cross-folder collisions in batch planning', () => {
  const batch = planBatch(
    [
      { name: 'Nocturno 1X9 HDTV.avi', relDir: 'dirA' },
      { name: 'Nocturno 1X09 BluRay.avi', relDir: 'dirB' },
    ],
    { organizeFolders: true, rootFolderName: 'Descargas' },
    true
  );
  assert.equal(batch[0].status, 'conflict');
  assert.equal(batch[1].status, 'conflict');
});

test('classifies unmatched files for deletion safely', () => {
  const batch = planBatch(
    [
      { name: 'sample.avi', size: 25 * 1024 * 1024 },
      { name: 'info.nfo', size: 1200 },
      { name: 'leeme.txt', size: 400 },
      { name: 'Furia trailer.mp4', size: 150 * 1024 * 1024 },
      { name: 'Pelicula 2026 1080p.mkv', size: 1800 * 1024 * 1024 },
    ],
    { organizeFolders: true },
    true
  );

  const byName = new Map(batch.map((f) => [f.originalName, f]));
  assert.equal(byName.get('sample.avi').deleteSuggested, true);
  assert.equal(byName.get('info.nfo').deleteSuggested, true);
  assert.equal(byName.get('leeme.txt').deleteSuggested, true);
  assert.equal(byName.get('Furia trailer.mp4').deleteSuggested, true);
  assert.equal(byName.get('Pelicula 2026 1080p.mkv').deleteSuggested, false);
});

test('allows case-only rename without false collision', () => {
  const batch = planBatch([{ name: 'Nocturno 1x09.avi' }], { organizeFolders: false }, true);
  assert.equal(batch[0].status, 'ready');
  assert.equal(batch[0].newName, 'Nocturno 1X09.avi');
});

test('sanitizes invalid Windows folder characters', () => {
  assert.equal(sanitizeFolderName('Serie: Parte? ... '), 'Serie Parte');
});
