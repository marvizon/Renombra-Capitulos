(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Renamer = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_OPTIONS = {
    episodeDigits: 2,
    seasonDigits: 1,
    format: 'X', // 'X' -> 1X09, 'x' -> 1x09, 'SE' -> S01E09
    organizeFolders: true, // Group episodes into "<Serie>/Temporada <N>/"
    rootFolderName: '', // Basename of the selected root folder (to avoid Serie/Serie/)
  };

  const VIDEO_EXTENSIONS = new Set([
    '.avi', '.mkv', '.mp4', '.mov', '.wmv', '.flv', '.webm', '.m4v',
    '.mpg', '.mpeg', '.ts', '.m2ts', '.vob', '.ogv', '.iso', '.divx',
  ]);

  const SAMPLE_OR_EXTRA_REGEX = /(?:^|[\s._\-\[\(])(sample|muestra|trailer|teaser|promo|preview)(?=$|[\s._\-\]\).])/i;
  const LARGE_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB

  /**
   * Pure JS equivalent of path.extname(filename) for plain filenames.
   * Dotfiles without another dot (e.g. ".gitignore") return "".
   */
  function getExtname(filename) {
    const lastDot = filename.lastIndexOf('.');
    if (lastDot <= 0) return '';
    return filename.slice(lastDot);
  }

  /**
   * Splits a filename into stem and extension, preserving exact extension casing.
   */
  function splitFilename(filename) {
    const ext = getExtname(filename);
    const stem = ext ? filename.slice(0, -ext.length) : filename;
    return { stem, ext };
  }

  /**
   * Normalizes relative directory paths to POSIX forward slashes without leading/trailing slashes.
   */
  function normalizeRelDir(relDir) {
    if (!relDir || typeof relDir !== 'string') return '';
    return relDir
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/{2,}/g, '/');
  }

  /**
   * Joins a relative directory and filename using POSIX forward slashes.
   */
  function joinRelPath(relDir, filename) {
    const cleanDir = normalizeRelDir(relDir);
    return cleanDir ? `${cleanDir}/${filename}` : filename;
  }

  /**
   * Cleans up the extracted series title before the season/episode code.
   * If the title has no spaces but uses dots or underscores as word separators
   * (e.g. "Mi.Serie.Favorita"), converts them to spaces.
   */
  function cleanTitle(rawTitle) {
    let title = rawTitle.replace(/[\s._\-\[\(]+$/g, '').trim();
    if (!title.includes(' ') && /[._]/.test(title)) {
      title = title.replace(/[._]+/g, ' ').trim();
    }
    return title.replace(/\s{2,}/g, ' ');
  }

  /**
   * Produces a comparison key so titles differing only by case or spacing group together.
   */
  function normalizeSeriesKey(title) {
    return String(title || '')
      .replace(/[._]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  /**
   * Sanitizes a title so it is a valid folder name on Windows, macOS, and Linux.
   */
  function sanitizeFolderName(title) {
    const cleaned = String(title || '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/[\s.]+$/g, '')
      .trim();
    return cleaned || 'Sin titulo';
  }

  /**
   * Scores casing style for choosing the canonical display name within a series group.
   * Mixed case ("Furia", "La Casa de Papel") > ALL CAPS ("CSI") > all lowercase ("furia").
   */
  function casingScore(text) {
    const letters = String(text || '').replace(/[^a-zA-Z\u00C0-\u024F]/g, '');
    if (!letters) return 0;
    const hasUpper = letters !== letters.toLowerCase();
    const hasLower = letters !== letters.toUpperCase();
    if (hasUpper && hasLower) return 2;
    if (hasUpper) return 1;
    return 0;
  }

  /**
   * Formats season and episode numbers according to user options.
   */
  function formatEpisodeCode(seasonNum, episodeNum, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const epDigits = Math.max(1, Math.min(4, Number(opts.episodeDigits) || 2));
    const seDigits = Math.max(1, Math.min(3, Number(opts.seasonDigits) || 1));

    const epStr = String(episodeNum).padStart(epDigits, '0');

    if (opts.format === 'SE') {
      const sStr = String(seasonNum).padStart(Math.max(2, seDigits), '0');
      return `S${sStr}E${epStr}`;
    }

    const sep = opts.format === 'x' ? 'x' : 'X';
    const sStr = String(seasonNum).padStart(seDigits, '0');
    return `${sStr}${sep}${epStr}`;
  }

  /**
   * Returns the normalized folder name for a given season number.
   */
  function getSeasonFolderName(seasonNum) {
    return `Temporada ${seasonNum}`;
  }

  /**
   * Analyzes whether an unmatched file should be pre-checked for deletion.
   * Large video files without sample/trailer keywords remain unchecked by default
   * so full movies are not accidentally deleted without manual review.
   */
  function classifyUnmatchedForDelete(filename, size) {
    const ext = getExtname(filename).toLowerCase();
    const isVideo = VIDEO_EXTENSIONS.has(ext);
    const isSampleOrExtra = SAMPLE_OR_EXTRA_REGEX.test(filename);
    const isLargeVideo = isVideo && Number(size) >= LARGE_VIDEO_BYTES && !isSampleOrExtra;

    if (isLargeVideo) {
      return {
        deleteSuggested: false,
        deleteWarning: 'Vídeo grande sin numeración — revisa antes de borrar.',
      };
    }

    if (isSampleOrExtra) {
      return {
        deleteSuggested: true,
        deleteWarning: 'Muestra o extra sin numeración de episodio.',
      };
    }

    return {
      deleteSuggested: true,
      deleteWarning: 'Sin numeración de episodio.',
    };
  }

  /**
   * Analyzes a single filename and proposes a cleaned filename keeping the original extension.
   * Example:
   *   "Nocturno 1X9 HDTV XviD Castellano.avi"  -> "Nocturno 1X09.avi"
   *   "Nocturno 1X10 HDTV XviD Castellano.avi" -> "Nocturno 1X10.avi"
   */
  function computeRename(filename, options = {}) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const { stem, ext } = splitFilename(filename);

    // Pattern 1: "<Title> <Season>X<Episode><optional trailing text>"
    // Restricts season to 1-2 digits and episode to 1-3 digits so resolutions like 1920x1080 do not match.
    const nxmRegex = /^(.+?)([\s._\-\[\(]+)(\d{1,2})\s*([xX])\s*(\d{1,3})(?=$|[^0-9])(.*)$/;
    // Pattern 2: "<Title> S<Season>E<Episode><optional trailing text>"
    const seRegex = /^(.+?)([\s._\-\[\(]+)[sS](\d{1,2})[\s._-]*[eE](\d{1,3})(?=$|[^0-9])(.*)$/;

    let match = stem.match(nxmRegex);
    let patternType = 'nxm';
    let rawTitle, rawSep, seasonStr, episodeStr, rawSuffix, rawCode;

    if (match) {
      rawTitle = match[1];
      rawSep = match[2];
      seasonStr = match[3];
      episodeStr = match[5];
      rawCode = `${match[3]}${match[4]}${match[5]}`;
      rawSuffix = match[6] || '';
    } else {
      match = stem.match(seRegex);
      if (match) {
        patternType = 'se';
        rawTitle = match[1];
        rawSep = match[2];
        seasonStr = match[3];
        episodeStr = match[4];
        const codeStart = rawTitle.length + rawSep.length;
        const suffixLen = (match[5] || '').length;
        rawCode = stem.slice(codeStart, stem.length - suffixLen);
        rawSuffix = match[5] || '';
      }
    }

    if (!match) {
      return {
        originalName: filename,
        newName: filename,
        stem,
        ext,
        matched: false,
        status: 'unmatched',
        reason: 'No se encontró un patrón de temporada y episodio (ej. 1X9 o S01E09).',
        parts: null,
      };
    }

    const title = cleanTitle(rawTitle);
    if (!title) {
      return {
        originalName: filename,
        newName: filename,
        stem,
        ext,
        matched: false,
        status: 'unmatched',
        reason: 'No se encontró un nombre antes del número de episodio.',
        parts: null,
      };
    }

    const seasonNum = parseInt(seasonStr, 10);
    const episodeNum = parseInt(episodeStr, 10);
    const formattedCode = formatEpisodeCode(seasonNum, episodeNum, opts);
    const newStem = `${title} ${formattedCode}`;
    const newName = `${newStem}${ext}`;

    const unchanged = newName === filename;

    return {
      originalName: filename,
      newName,
      stem,
      ext,
      matched: true,
      status: unchanged ? 'unchanged' : 'ready',
      reason: unchanged ? 'El archivo ya tiene el formato correcto.' : '',
      parts: {
        patternType,
        rawTitle,
        rawSep,
        rawCode,
        rawSuffix,
        title,
        season: seasonNum,
        episode: episodeNum,
        formattedCode,
      },
    };
  }

  /**
   * Resolves a canonical display title for each series key across all matched entries.
   */
  function resolveCanonicalTitles(items) {
    const groups = new Map();

    for (const item of items) {
      if (!item.matched || !item.parts) continue;
      const key = normalizeSeriesKey(item.parts.title);
      if (!groups.has(key)) {
        groups.set(key, new Map());
      }
      const counts = groups.get(key);
      counts.set(item.parts.title, (counts.get(item.parts.title) || 0) + 1);
    }

    const canonical = new Map();
    for (const [key, counts] of groups.entries()) {
      let bestTitle = '';
      let bestCount = -1;
      let bestScore = -1;

      for (const [candidate, count] of counts.entries()) {
        const score = casingScore(candidate);
        if (count > bestCount || (count === bestCount && score > bestScore)) {
          bestTitle = candidate;
          bestCount = count;
          bestScore = score;
        }
      }
      canonical.set(key, bestTitle);
    }

    return canonical;
  }

  /**
   * Evaluates a full directory listing:
   * - Normalizes series title casing across files sharing the same common name.
   * - Plans destination folders ("<Serie>/Temporada <N>/") when organizeFolders is enabled.
   * - Avoids nesting "<Serie>/<Serie>/" when the selected root folder already matches the series.
   * - Flags destination path collisions (case-insensitive on Windows/macOS).
   * - Annotates unmatched files with delete proposal metadata.
   */
  function planBatch(entries, options = {}, caseInsensitive = true) {
    const opts = { ...DEFAULT_OPTIONS, ...options };
    const norm = (value) => (caseInsensitive ? value.toLowerCase() : value);
    const rootName = String(opts.rootFolderName || '').trim();
    const rootSeriesKey = normalizeSeriesKey(rootName);

    const plans = entries.map((entry) => {
      const obj = typeof entry === 'object' ? entry : { name: entry };
      const name = obj.name;
      const relDir = normalizeRelDir(obj.relDir || '');
      const base = computeRename(name, opts);
      return {
        ...obj,
        relDir,
        targetRelDir: relDir,
        ...base,
      };
    });

    const canonicalTitles = resolveCanonicalTitles(plans);

    for (const item of plans) {
      if (!item.matched || !item.parts) {
        const delInfo = classifyUnmatchedForDelete(item.originalName, item.size);
        item.seriesKey = '';
        item.seriesTitle = '';
        item.seriesFolder = '';
        item.seasonFolder = '';
        item.targetRelDir = item.relDir;
        item.targetRelPath = joinRelPath(item.relDir, item.originalName);
        item.originalRelPath = item.targetRelPath;
        item.needsRename = false;
        item.needsMove = false;
        item.deleteSuggested = delInfo.deleteSuggested;
        item.deleteWarning = delInfo.deleteWarning;
        continue;
      }

      const seriesKey = normalizeSeriesKey(item.parts.title);
      const canonicalTitle = canonicalTitles.get(seriesKey) || item.parts.title;
      const seriesFolder = sanitizeFolderName(canonicalTitle);
      const seasonFolder = getSeasonFolderName(item.parts.season);

      item.seriesKey = seriesKey;
      item.seriesTitle = canonicalTitle;
      item.seriesFolder = seriesFolder;
      item.seasonFolder = seasonFolder;
      item.parts.canonicalTitle = canonicalTitle;

      // Apply the shared canonical title to both folder and normalized filename
      const newStem = `${canonicalTitle} ${item.parts.formattedCode}`;
      item.newName = `${newStem}${item.ext}`;

      if (opts.organizeFolders) {
        const rootSeasonMatch = rootName.match(/^temporada\s+(\d+)$/i);
        const alreadyInSeriesRoot = Boolean(rootSeriesKey && rootSeriesKey === seriesKey);
        const alreadyInSameSeasonRoot = Boolean(
          rootSeasonMatch && parseInt(rootSeasonMatch[1], 10) === item.parts.season
        );

        if (alreadyInSameSeasonRoot) {
          item.targetRelDir = '';
        } else if (alreadyInSeriesRoot) {
          item.targetRelDir = seasonFolder;
        } else {
          item.targetRelDir = `${seriesFolder}/${seasonFolder}`;
        }
      } else {
        item.targetRelDir = item.relDir;
      }

      item.originalRelPath = joinRelPath(item.relDir, item.originalName);
      item.targetRelPath = joinRelPath(item.targetRelDir, item.newName);
      item.needsRename = item.newName !== item.originalName;
      item.needsMove = item.targetRelDir !== item.relDir;
      item.deleteSuggested = false;
      item.deleteWarning = '';

      if (item.targetRelPath === item.originalRelPath) {
        item.status = 'unchanged';
        item.reason = 'El archivo ya tiene el nombre y la carpeta correctos.';
      } else {
        item.status = 'ready';
        item.reason = '';
      }
    }

    // Detect collisions across full relative destination paths
    const targetCounts = new Map();
    for (const item of plans) {
      const finalKey = norm(item.targetRelPath);
      targetCounts.set(finalKey, (targetCounts.get(finalKey) || 0) + 1);
    }

    for (const item of plans) {
      if (item.status === 'ready') {
        const targetKey = norm(item.targetRelPath);
        if ((targetCounts.get(targetKey) || 0) > 1) {
          item.status = 'conflict';
          item.reason = `Conflicto: otro archivo también quedaría en "${item.targetRelPath}".`;
        }
      }
    }

    return plans;
  }

  return {
    DEFAULT_OPTIONS,
    getExtname,
    splitFilename,
    normalizeRelDir,
    joinRelPath,
    cleanTitle,
    normalizeSeriesKey,
    sanitizeFolderName,
    getSeasonFolderName,
    formatEpisodeCode,
    classifyUnmatchedForDelete,
    computeRename,
    resolveCanonicalTitles,
    planBatch,
  };
});
