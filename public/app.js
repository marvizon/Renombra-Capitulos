'use strict';

const { t, tp, translateDeleteWarning, formatDecimal, getLang } = window.I18N;
const SUPPORTS_BROWSER_FS = typeof window.showDirectoryPicker === 'function';
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/;

let lastFeedbackKind = null; // null | 'text' | 'insecure'

const state = {
  mode: 'server', // 'server' | 'browser'
  folder: '',
  dirHandle: null,
  browserEntries: new Map(), // key -> { fileHandle, parentDirHandle, relDir, name }
  browserUndoStack: [], // [{ dirHandle, operations: [{ fromRelDir, from, toRelDir, to }], createdDirs }]
  defaultDir: null,
  mediaDir: null,
  exampleDir: null,
  hasNativePicker: false,
  publicHttpsPort: null,
  caddyCertUrl: null,
  files: [],
  subdirCount: 0,
  selectedIds: new Set(), // ready episodes selected to rename/move
  deleteSelectedIds: new Set(), // unmatched files selected to delete
  customTargets: new Map(), // key -> edited filename (stem+ext)
  editingKey: null,
  serverCanUndo: false,
  browseCurrent: '',
  browseParent: null,
};

const els = {
  langSelect: document.getElementById('lang-select'),
  btnThemeToggle: document.getElementById('btn-theme-toggle'),
  btnExample: document.getElementById('btn-example'),
  btnPickNative: document.getElementById('btn-pick-native'),
  pathForm: document.getElementById('path-form'),
  folderInput: document.getElementById('folder-input'),
  btnBrowse: document.getElementById('btn-browse'),
  btnReload: document.getElementById('btn-reload'),
  optFormat: document.getElementById('opt-format'),
  optEpDigits: document.getElementById('opt-ep-digits'),
  optSeasonDigits: document.getElementById('opt-season-digits'),
  optOrganize: document.getElementById('opt-organize'),
  optRecursive: document.getElementById('opt-recursive'),
  feedbackBanner: document.getElementById('feedback-banner'),
  feedbackMessage: document.getElementById('feedback-message'),
  feedbackClose: document.getElementById('feedback-close'),
  summaryText: document.getElementById('summary-text'),
  modeBadge: document.getElementById('mode-badge'),
  summaryDetail: document.getElementById('summary-detail'),
  btnUndo: document.getElementById('btn-undo'),
  btnRename: document.getElementById('btn-rename'),
  checkAll: document.getElementById('check-all'),
  fileRows: document.getElementById('file-rows'),
  deletePanel: document.getElementById('delete-panel'),
  deleteSummaryText: document.getElementById('delete-summary-text'),
  deleteSummaryDetail: document.getElementById('delete-summary-detail'),
  btnDeleteSelected: document.getElementById('btn-delete-selected'),
  checkAllDelete: document.getElementById('check-all-delete'),
  deleteRows: document.getElementById('delete-rows'),
  browseModal: document.getElementById('browse-modal'),
  browseClose: document.getElementById('browse-close'),
  browseCancel: document.getElementById('browse-cancel'),
  browseSelect: document.getElementById('browse-select'),
  browseUp: document.getElementById('browse-up'),
  browseCurrentPath: document.getElementById('browse-current-path'),
  browseList: document.getElementById('browse-list'),
  deleteModal: document.getElementById('delete-modal'),
  deleteModalClose: document.getElementById('delete-modal-close'),
  deleteModalCancel: document.getElementById('delete-modal-cancel'),
  deleteModalConfirm: document.getElementById('delete-modal-confirm'),
  deleteModalDesc: document.getElementById('delete-modal-desc'),
  deleteModalList: document.getElementById('delete-modal-list'),
};

function fileKey(file) {
  return `${file.relDir || ''}::${file.originalName}`;
}

function joinRelPath(relDir, filename) {
  const cleanDir = window.Renamer.normalizeRelDir(relDir || '');
  return cleanDir ? `${cleanDir}/${filename}` : filename;
}

function isValidFilename(name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  if (name === '.' || name === '..') return false;
  if (INVALID_FILENAME_CHARS.test(name)) return false;
  if (name.endsWith(' ') || name.endsWith('.')) return false;
  return true;
}

function getOptions() {
  return {
    format: els.optFormat.value,
    episodeDigits: Number(els.optEpDigits.value),
    seasonDigits: Number(els.optSeasonDigits.value),
    organizeFolders: els.optOrganize.checked,
    recursive: els.optRecursive.checked,
  };
}

function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const formatted = idx === 0 ? String(val) : formatDecimal(val, 1);
  return `${formatted} ${units[idx]}`;
}

function showFeedback(message, type = 'info') {
  lastFeedbackKind = 'text';
  els.feedbackMessage.textContent = message;
  els.feedbackBanner.className = `feedback-banner is-${type}`;
  els.feedbackBanner.hidden = false;
}

function buildHttpsUrl() {
  if (!state.publicHttpsPort) return null;
  const host = window.location.hostname;
  const portPart = state.publicHttpsPort === 443 ? '' : `:${state.publicHttpsPort}`;
  return `https://${host}${portPart}${window.location.pathname}${window.location.search}`;
}

function showInsecureContextHelp() {
  lastFeedbackKind = 'insecure';
  const origin = window.location.origin;
  const httpsUrl = buildHttpsUrl();
  els.feedbackMessage.innerHTML = '';

  const p1 = document.createElement('div');
  if (httpsUrl && state.caddyCertUrl) {
    p1.innerHTML = t('insecureCaddyP1');

    const p2 = document.createElement('div');
    p2.innerHTML = t('insecureCaddyP2');

    const actions = document.createElement('div');
    actions.className = 'feedback-actions';

    const certLink = document.createElement('a');
    certLink.href = state.caddyCertUrl;
    certLink.className = 'btn btn-secondary btn-xs';
    certLink.setAttribute('download', 'caddy-root.crt');
    certLink.textContent = t('insecureDownloadCert');

    const httpsLink = document.createElement('a');
    httpsLink.href = httpsUrl;
    httpsLink.className = 'btn btn-primary btn-xs';
    httpsLink.textContent = t('insecureOpenHttps', { url: httpsUrl });

    const browseServerBtn = document.createElement('button');
    browseServerBtn.type = 'button';
    browseServerBtn.className = 'btn btn-ghost btn-xs';
    browseServerBtn.textContent = t('insecureBrowseMedia');
    browseServerBtn.addEventListener('click', () => {
      openBrowseModal(state.defaultDir || '');
    });

    actions.appendChild(certLink);
    actions.appendChild(httpsLink);
    actions.appendChild(browseServerBtn);

    const alt = document.createElement('div');
    alt.innerHTML = t('insecureCaddyAlt');
    alt.querySelectorAll('code')[1].textContent = origin;

    els.feedbackMessage.appendChild(p1);
    els.feedbackMessage.appendChild(p2);
    els.feedbackMessage.appendChild(actions);
    els.feedbackMessage.appendChild(alt);
  } else {
    p1.innerHTML = t('insecureHttpP1');

    const p2 = document.createElement('div');
    p2.innerHTML = t('insecureHttpP2');
    p2.querySelectorAll('code')[2].textContent = origin;

    const actions = document.createElement('div');
    actions.className = 'feedback-actions';

    const copyOriginBtn = document.createElement('button');
    copyOriginBtn.type = 'button';
    copyOriginBtn.className = 'btn btn-secondary btn-xs';
    copyOriginBtn.textContent = t('insecureCopyOrigin', { origin });
    copyOriginBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(origin);
        copyOriginBtn.textContent = t('insecureCopied');
      } catch {
        window.prompt(t('insecurePromptCopy'), origin);
      }
    });

    const browseServerBtn = document.createElement('button');
    browseServerBtn.type = 'button';
    browseServerBtn.className = 'btn btn-ghost btn-xs';
    browseServerBtn.textContent = t('insecureBrowseServerLong');
    browseServerBtn.addEventListener('click', () => {
      openBrowseModal(state.defaultDir || '');
    });

    actions.appendChild(copyOriginBtn);
    actions.appendChild(browseServerBtn);

    els.feedbackMessage.appendChild(p1);
    els.feedbackMessage.appendChild(p2);
    els.feedbackMessage.appendChild(actions);
  }

  els.feedbackBanner.className = 'feedback-banner is-info';
  els.feedbackBanner.hidden = false;
}

function hideFeedback() {
  lastFeedbackKind = null;
  els.feedbackBanner.hidden = true;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || t('errGeneric'));
  }
  return data;
}

function canUndoCurrentMode() {
  return state.mode === 'browser'
    ? state.browserUndoStack.length > 0
    : state.serverCanUndo;
}

function getEffectiveTargetName(file) {
  const key = fileKey(file);
  if (state.customTargets.has(key)) {
    return state.customTargets.get(key);
  }
  return file.newName;
}

function getEffectiveTargetRelDir(file) {
  return file.targetRelDir || '';
}

function getEffectiveTargetRelPath(file) {
  return joinRelPath(getEffectiveTargetRelDir(file), getEffectiveTargetName(file));
}

/**
 * Recomputes effective statuses and destination collisions across all matched files,
 * taking manual inline edits into account.
 */
function computeEffectiveMap() {
  const map = new Map();
  const matched = state.files.filter((f) => f.matched);
  const pathCounts = new Map();

  for (const file of matched) {
    const targetName = getEffectiveTargetName(file);
    const targetRelDir = getEffectiveTargetRelDir(file);
    const targetRelPath = joinRelPath(targetRelDir, targetName);
    const normKey = targetRelPath.toLowerCase();
    pathCounts.set(normKey, (pathCounts.get(normKey) || 0) + 1);
  }

  for (const file of matched) {
    const key = fileKey(file);
    const targetName = getEffectiveTargetName(file);
    const targetRelDir = getEffectiveTargetRelDir(file);
    const originalRelPath = joinRelPath(file.relDir || '', file.originalName);
    const targetRelPath = joinRelPath(targetRelDir, targetName);
    const needsRename = targetName !== file.originalName;
    const needsMove = targetRelDir !== (file.relDir || '');

    let status = 'unchanged';
    let reason = t('reasonUnchanged');

    if (!isValidFilename(targetName)) {
      status = 'conflict';
      reason = t('reasonInvalidName');
    } else if (targetRelPath !== originalRelPath) {
      if ((pathCounts.get(targetRelPath.toLowerCase()) || 0) > 1) {
        status = 'conflict';
        reason = t('reasonConflict', { path: targetRelPath });
      } else {
        status = 'ready';
        reason = '';
      }
    }

    map.set(key, {
      targetName,
      targetRelDir,
      targetRelPath,
      originalRelPath,
      needsRename,
      needsMove,
      status,
      reason,
    });
  }

  return map;
}

function getUnmatchedFiles() {
  return state.files.filter((f) => !f.matched);
}

function buildOriginalDiffFragment(file, eff) {
  const frag = document.createDocumentFragment();

  if (!file.matched || !file.parts) {
    frag.appendChild(document.createTextNode(file.originalName));
    return frag;
  }

  const { rawTitle, rawSep, rawCode, rawSuffix, formattedCode, canonicalTitle } = file.parts;
  const targetTitle = canonicalTitle || file.parts.title;
  const titleChanged = rawTitle.replace(/[\s._\-\[\(]+$/g, '').trim() !== targetTitle;

  if (eff && eff.needsRename) {
    if (titleChanged) {
      const oldTitleSpan = document.createElement('span');
      oldTitleSpan.className = 'diff-code-old';
      oldTitleSpan.textContent = rawTitle;
      frag.appendChild(oldTitleSpan);
      frag.appendChild(document.createTextNode(rawSep));
    } else {
      frag.appendChild(document.createTextNode(rawTitle + rawSep));
    }

    if (rawCode !== formattedCode) {
      const codeSpan = document.createElement('span');
      codeSpan.className = 'diff-code-old';
      codeSpan.textContent = rawCode;
      frag.appendChild(codeSpan);
    } else {
      frag.appendChild(document.createTextNode(rawCode));
    }

    if (rawSuffix) {
      const del = document.createElement('del');
      del.className = 'diff-del';
      del.title = t('diffRemoveTitle');
      del.textContent = rawSuffix;
      frag.appendChild(del);
    }

    if (file.ext) {
      const extSpan = document.createElement('span');
      extSpan.className = 'diff-ext';
      extSpan.textContent = file.ext;
      frag.appendChild(extSpan);
    }
    return frag;
  }

  frag.appendChild(document.createTextNode(file.originalName));
  return frag;
}

function buildTargetDiffFragment(file) {
  const frag = document.createDocumentFragment();
  const key = fileKey(file);
  const target = getEffectiveTargetName(file);

  if (state.customTargets.has(key) || !file.matched || !file.parts) {
    frag.appendChild(document.createTextNode(target));
    return frag;
  }

  const displayTitle = file.parts.canonicalTitle || file.parts.title;
  const { rawCode, formattedCode } = file.parts;
  const rawCleanTitle = file.parts.rawTitle.replace(/[\s._\-\[\(]+$/g, '').trim();

  if (rawCleanTitle !== displayTitle) {
    const titleSpan = document.createElement('span');
    titleSpan.className = 'diff-code-new';
    titleSpan.textContent = displayTitle;
    frag.appendChild(titleSpan);
    frag.appendChild(document.createTextNode(' '));
  } else {
    frag.appendChild(document.createTextNode(`${displayTitle} `));
  }

  const codeSpan = document.createElement('span');
  if (rawCode !== formattedCode) {
    codeSpan.className = 'diff-code-new';
  }
  codeSpan.textContent = formattedCode;
  frag.appendChild(codeSpan);

  if (file.ext) {
    const extSpan = document.createElement('span');
    extSpan.className = 'diff-ext';
    extSpan.textContent = file.ext;
    frag.appendChild(extSpan);
  }

  return frag;
}

function renderStatusBadge(eff) {
  const span = document.createElement('span');
  if (eff.status === 'ready') {
    span.className = 'status-pill status-ready';
    if (eff.needsRename && eff.needsMove) {
      span.textContent = t('statusRenameMove');
    } else if (eff.needsMove) {
      span.textContent = t('statusMove');
    } else {
      span.textContent = t('statusRename');
    }
    return span;
  }

  span.className = `status-pill status-${eff.status}`;
  const labels = {
    unchanged: t('statusUnchanged'),
    conflict: t('statusConflict'),
  };
  span.textContent = labels[eff.status] || eff.status;
  return span;
}

function createFolderIconSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z');
  svg.appendChild(p);
  return svg;
}

function updateSummaryAndActions(effMap) {
  const effectiveMap = effMap || computeEffectiveMap();
  const matchedFiles = state.files.filter((f) => f.matched);
  const unmatchedFiles = getUnmatchedFiles();

  const readyFiles = matchedFiles.filter((f) => effectiveMap.get(fileKey(f)).status === 'ready');
  const selectedReady = readyFiles.filter((f) => state.selectedIds.has(fileKey(f)));
  const selectedCount = selectedReady.length;
  const unchangedCount = matchedFiles.filter((f) => effectiveMap.get(fileKey(f)).status === 'unchanged').length;
  const conflictCount = matchedFiles.filter((f) => effectiveMap.get(fileKey(f)).status === 'conflict').length;
  const seriesSet = new Set(matchedFiles.map((f) => f.seriesKey).filter(Boolean));
  const organize = els.optOrganize.checked;

  if (!state.folder) {
    els.summaryText.textContent = t('summaryInitial');
    els.summaryDetail.textContent = '';
    els.modeBadge.hidden = true;
  } else {
    els.modeBadge.textContent =
      state.mode === 'browser' ? t('modeBrowser') : t('modeServer');
    els.modeBadge.hidden = false;

    if (state.files.length === 0) {
      els.summaryText.textContent = t('emptyDirNoDirect');
      els.summaryDetail.textContent = state.folder;
    } else if (matchedFiles.length === 0) {
      els.summaryText.textContent = t('noPatternFound');
      els.summaryDetail.textContent = tp('unmatchedBelow', unmatchedFiles.length);
    } else {
      const actionPhrase = organize ? t('actionRenameOrganize') : t('actionRename');
      const epWord = tp('selectedEp', selectedCount);
      els.summaryText.textContent = t('summarySelected', {
        count: selectedCount,
        epWord,
        action: actionPhrase,
      });

      const details = [];
      if (seriesSet.size > 0) {
        details.push(tp('series', seriesSet.size));
      }
      details.push(tp('episode', matchedFiles.length));
      if (unchangedCount > 0) details.push(t('unchangedCount', { count: unchangedCount }));
      if (conflictCount > 0) details.push(t('conflictCount', { count: conflictCount }));
      if (unmatchedFiles.length > 0) details.push(t('unmatchedCount', { count: unmatchedFiles.length }));
      els.summaryDetail.textContent = details.join(', ');
    }
  }

  const verb = organize ? t('renameAndOrganize') : t('renameOnly');
  els.btnRename.disabled = selectedCount === 0;
  els.btnRename.textContent =
    selectedCount > 0
      ? t('renameCount', { verb, count: selectedCount, fileWord: tp('file', selectedCount) })
      : verb;

  els.btnUndo.disabled = !canUndoCurrentMode();

  els.checkAll.disabled = readyFiles.length === 0;
  els.checkAll.checked = readyFiles.length > 0 && selectedCount === readyFiles.length;
  els.checkAll.indeterminate = selectedCount > 0 && selectedCount < readyFiles.length;

  // Delete proposal summary
  const selectedDelete = unmatchedFiles.filter((f) => state.deleteSelectedIds.has(fileKey(f)));
  const selectedDeleteBytes = selectedDelete.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  const largeUnchecked = unmatchedFiles.filter((f) => !f.deleteSuggested).length;

  els.deletePanel.hidden = unmatchedFiles.length === 0;
  if (unmatchedFiles.length > 0) {
    els.deleteSummaryText.textContent = tp('deletePanelCount', unmatchedFiles.length);

    const dDetails = [t('deleteSelectedCount', { count: selectedDelete.length, size: formatBytes(selectedDeleteBytes) })];
    if (largeUnchecked > 0) {
      dDetails.push(tp('largeVideoUnchecked', largeUnchecked));
    }
    els.deleteSummaryDetail.textContent = dDetails.join(' · ');

    els.btnDeleteSelected.disabled = selectedDelete.length === 0;
    els.btnDeleteSelected.textContent =
      selectedDelete.length > 0
        ? t('deleteBtnCount', { count: selectedDelete.length, fileWord: tp('file', selectedDelete.length) })
        : t('deleteBtn');

    els.checkAllDelete.disabled = unmatchedFiles.length === 0;
    els.checkAllDelete.checked = unmatchedFiles.length > 0 && selectedDelete.length === unmatchedFiles.length;
    els.checkAllDelete.indeterminate =
      selectedDelete.length > 0 && selectedDelete.length < unmatchedFiles.length;
  }
}

function renderDeleteTable() {
  els.deleteRows.innerHTML = '';
  const unmatchedFiles = getUnmatchedFiles();
  if (unmatchedFiles.length === 0) return;

  for (const file of unmatchedFiles) {
    const key = fileKey(file);
    const isChecked = state.deleteSelectedIds.has(key);

    const tr = document.createElement('tr');
    tr.className = isChecked ? 'row-delete-checked' : 'row-muted';

    const tdCheck = document.createElement('td');
    tdCheck.className = 'col-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isChecked;
    cb.setAttribute('aria-label', t('markDeleteAria', { name: file.originalName }));
    cb.addEventListener('change', () => {
      if (cb.checked) state.deleteSelectedIds.add(key);
      else state.deleteSelectedIds.delete(key);
      tr.className = cb.checked ? 'row-delete-checked' : 'row-muted';
      updateSummaryAndActions();
    });
    tdCheck.appendChild(cb);
    tr.appendChild(tdCheck);

    const tdOrig = document.createElement('td');
    tdOrig.className = 'col-orig';
    const box = document.createElement('div');
    box.className = 'file-cell';

    const nameEl = document.createElement('div');
    nameEl.className = 'filename-mono';
    nameEl.textContent = file.originalName;
    box.appendChild(nameEl);

    const metaEl = document.createElement('div');
    metaEl.className = 'file-meta';
    if (file.relDir) {
      const dirTag = document.createElement('span');
      dirTag.className = 'rel-dir-tag';
      dirTag.textContent = file.relDir;
      metaEl.appendChild(dirTag);
    }
    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = formatBytes(file.size);
    metaEl.appendChild(sizeSpan);
    box.appendChild(metaEl);

    tdOrig.appendChild(box);
    tr.appendChild(tdOrig);

    const tdReason = document.createElement('td');
    tdReason.className = 'col-new';
    const reasonEl = document.createElement('div');
    reasonEl.className = `delete-reason${file.deleteSuggested ? '' : ' is-warning'}`;
    reasonEl.textContent = translateDeleteWarning(file.deleteWarning);
    tdReason.appendChild(reasonEl);
    tr.appendChild(tdReason);

    const tdStatus = document.createElement('td');
    tdStatus.className = 'col-status';
    const pill = document.createElement('span');
    pill.className = `status-pill ${file.deleteSuggested ? 'status-delete' : 'status-review'}`;
    pill.textContent = file.deleteSuggested ? t('statusDelete') : t('statusReview');
    tdStatus.appendChild(pill);
    tr.appendChild(tdStatus);

    els.deleteRows.appendChild(tr);
  }
}

function renderEpisodeRow(file, effMap) {
  const key = fileKey(file);
  const eff = effMap.get(key);
  const isSelectable = eff.status === 'ready';
  const isChecked = isSelectable && state.selectedIds.has(key);

  const tr = document.createElement('tr');
  tr.className = eff.status === 'ready' ? 'row-ready' : 'row-muted';

  // Checkbox cell
  const tdCheck = document.createElement('td');
  tdCheck.className = 'col-check';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = isChecked;
  cb.disabled = !isSelectable;
  cb.setAttribute('aria-label', t('selectFileAria', { name: file.originalName }));
  cb.addEventListener('change', () => {
    if (cb.checked) state.selectedIds.add(key);
    else state.selectedIds.delete(key);
    updateSummaryAndActions();
  });
  tdCheck.appendChild(cb);
  tr.appendChild(tdCheck);

  // Original filename cell
  const tdOrig = document.createElement('td');
  tdOrig.className = 'col-orig';
  const origBox = document.createElement('div');
  origBox.className = 'file-cell';

  const origNameEl = document.createElement('div');
  origNameEl.className = 'filename-mono';
  origNameEl.appendChild(buildOriginalDiffFragment(file, eff));
  origBox.appendChild(origNameEl);

  const metaEl = document.createElement('div');
  metaEl.className = 'file-meta';
  if (file.relDir) {
    const dirTag = document.createElement('span');
    dirTag.className = 'rel-dir-tag';
    dirTag.textContent = file.relDir;
    metaEl.appendChild(dirTag);
  }
  const sizeSpan = document.createElement('span');
  sizeSpan.textContent = formatBytes(file.size);
  metaEl.appendChild(sizeSpan);
  origBox.appendChild(metaEl);

  tdOrig.appendChild(origBox);
  tr.appendChild(tdOrig);

  // Destination folder + filename cell
  const tdNew = document.createElement('td');
  tdNew.className = 'col-new';

  if (state.editingKey === key) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'target-edit-input';
    input.value = getEffectiveTargetName(file);
    input.setAttribute('aria-label', t('editTargetAria', { name: file.originalName }));

    const commitEdit = () => {
      const val = input.value.trim();
      state.editingKey = null;
      if (!val || val === file.newName) {
        state.customTargets.delete(key);
      } else {
        state.customTargets.set(key, val);
        state.selectedIds.add(key);
      }
      renderTable();
    };

    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        commitEdit();
      } else if (ev.key === 'Escape') {
        state.editingKey = null;
        renderTable();
      }
    });
    input.addEventListener('blur', commitEdit);

    tdNew.appendChild(input);
    requestAnimationFrame(() => {
      input.focus();
      const dotIdx = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dotIdx > 0 ? dotIdx : input.value.length);
    });
  } else {
    const targetCell = document.createElement('div');
    targetCell.className = 'target-cell';

    if (els.optOrganize.checked && eff.targetRelDir) {
      const folderTag = document.createElement('div');
      folderTag.className = `dest-folder-tag${eff.needsMove ? ' is-moving' : ''}`;
      folderTag.appendChild(createFolderIconSvg());
      const folderTxt = document.createElement('span');
      folderTxt.textContent = `${eff.targetRelDir}/`;
      folderTag.appendChild(folderTxt);
      targetCell.appendChild(folderTag);
    }

    const targetWrap = document.createElement('div');
    targetWrap.className = 'target-row';

    const targetNameEl = document.createElement('div');
    targetNameEl.className = 'filename-mono';
    targetNameEl.appendChild(buildTargetDiffFragment(file));
    targetWrap.appendChild(targetNameEl);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-inline-edit';
    editBtn.textContent = t('edit');
    editBtn.addEventListener('click', () => {
      state.editingKey = key;
      renderTable();
    });
    targetWrap.appendChild(editBtn);

    targetCell.appendChild(targetWrap);

    if (eff.reason && eff.status === 'conflict') {
      const note = document.createElement('div');
      note.className = 'reason-note';
      note.textContent = eff.reason;
      targetCell.appendChild(note);
    }

    tdNew.appendChild(targetCell);
  }
  tr.appendChild(tdNew);

  // Status cell
  const tdStatus = document.createElement('td');
  tdStatus.className = 'col-status';
  tdStatus.appendChild(renderStatusBadge(eff));
  tr.appendChild(tdStatus);

  return tr;
}

function renderTable() {
  els.fileRows.innerHTML = '';
  const effMap = computeEffectiveMap();

  if (!state.folder) {
    els.fileRows.innerHTML = `
      <tr class="empty-row">
        <td colspan="4">
          <div class="empty-state">
            <p>${t('emptyTitle')}</p>
            <p class="empty-hint">${t('emptyHintHtml')}</p>
          </div>
        </td>
      </tr>`;
    renderDeleteTable();
    updateSummaryAndActions(effMap);
    return;
  }

  if (state.files.length === 0) {
    const tr = document.createElement('tr');
    tr.className = 'empty-row';
    const td = document.createElement('td');
    td.colSpan = 4;

    const empty = document.createElement('div');
    empty.className = 'empty-state';

    const p1 = document.createElement('p');
    p1.textContent = t('emptyNoFiles');
    empty.appendChild(p1);

    if (state.subdirCount > 0 && !els.optRecursive.checked) {
      const p2 = document.createElement('p');
      p2.className = 'empty-hint';
      p2.textContent = tp('emptySubdirs', state.subdirCount);
      empty.appendChild(p2);

      const actionWrap = document.createElement('div');
      actionWrap.className = 'empty-action';
      const scanSubBtn = document.createElement('button');
      scanSubBtn.type = 'button';
      scanSubBtn.className = 'btn btn-primary';
      scanSubBtn.textContent = tp('searchSubdir', state.subdirCount);
      scanSubBtn.addEventListener('click', () => {
        els.optRecursive.checked = true;
        rescanCurrent();
      });
      actionWrap.appendChild(scanSubBtn);
      empty.appendChild(actionWrap);
    } else {
      const p2 = document.createElement('p');
      p2.className = 'empty-hint';
      p2.textContent = t('emptyTryAnother');
      empty.appendChild(p2);
    }

    td.appendChild(empty);
    tr.appendChild(td);
    els.fileRows.appendChild(tr);

    renderDeleteTable();
    updateSummaryAndActions(effMap);
    return;
  }

  const matchedFiles = state.files.filter((f) => f.matched);

  if (matchedFiles.length === 0) {
    els.fileRows.innerHTML = `
      <tr class="empty-row">
        <td colspan="4">
          <div class="empty-state">
            <p>${t('emptyNoEpisodes')}</p>
            <p class="empty-hint">${t('emptyNoEpisodesHint')}</p>
          </div>
        </td>
      </tr>`;
    renderDeleteTable();
    updateSummaryAndActions(effMap);
    return;
  }

  if (els.optOrganize.checked) {
    // Group episodes visually by common normalized series name, sorted by series then season/episode
    const groups = new Map();
    for (const file of matchedFiles) {
      const gKey = file.seriesKey || file.originalName.toLowerCase();
      if (!groups.has(gKey)) {
        groups.set(gKey, {
          seriesTitle: file.seriesTitle || file.seriesFolder,
          seriesFolder: file.seriesFolder,
          files: [],
          seasons: new Set(),
        });
      }
      const g = groups.get(gKey);
      g.files.push(file);
      if (file.parts && Number.isInteger(file.parts.season)) {
        g.seasons.add(file.parts.season);
      }
    }

    const sortedGroups = Array.from(groups.values()).sort((a, b) =>
      a.seriesTitle.localeCompare(b.seriesTitle, getLang(), { numeric: true, sensitivity: 'base' })
    );

    for (const group of sortedGroups) {
      group.files.sort((a, b) => {
        const sA = a.parts ? a.parts.season : 0;
        const sB = b.parts ? b.parts.season : 0;
        if (sA !== sB) return sA - sB;
        const eA = a.parts ? a.parts.episode : 0;
        const eB = b.parts ? b.parts.episode : 0;
        if (eA !== eB) return eA - eB;
        return a.originalName.localeCompare(b.originalName, getLang(), { numeric: true, sensitivity: 'base' });
      });

      const seasonList = Array.from(group.seasons)
        .sort((a, b) => a - b)
        .map((n) => t('seasonLabel', { n }))
        .join(', ');

      const gr = document.createElement('tr');
      gr.className = 'group-row';
      const gtd = document.createElement('td');
      gtd.colSpan = 4;
      const inner = document.createElement('div');
      inner.className = 'group-header-inner';

      const nameWrap = document.createElement('span');
      nameWrap.className = 'group-folder-name';
      nameWrap.appendChild(createFolderIconSvg());
      const titleSpan = document.createElement('span');
      titleSpan.textContent = group.seriesFolder || group.seriesTitle;
      nameWrap.appendChild(titleSpan);
      inner.appendChild(nameWrap);

      const metaSpan = document.createElement('span');
      metaSpan.className = 'group-meta';
      metaSpan.textContent = `${tp('episode', group.files.length)} · ${seasonList}`;
      inner.appendChild(metaSpan);

      gtd.appendChild(inner);
      gr.appendChild(gtd);
      els.fileRows.appendChild(gr);

      for (const file of group.files) {
        els.fileRows.appendChild(renderEpisodeRow(file, effMap));
      }
    }
  } else {
    for (const file of matchedFiles) {
      els.fileRows.appendChild(renderEpisodeRow(file, effMap));
    }
  }

  renderDeleteTable();
  updateSummaryAndActions(effMap);
}

// ---------- Browser-direct File System Access API mode ----------

async function ensureReadWritePermission(dirHandle) {
  if (typeof dirHandle.queryPermission === 'function') {
    let perm = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    }
    if (perm !== 'granted') {
      throw new Error(t('errWritePermission'));
    }
  }
}

async function getBrowserDirIfExists(rootHandle, relDir) {
  const clean = window.Renamer.normalizeRelDir(relDir || '');
  if (!clean) return rootHandle;
  let cur = rootHandle;
  for (const seg of clean.split('/')) {
    try {
      cur = await cur.getDirectoryHandle(seg, { create: false });
    } catch {
      return null;
    }
  }
  return cur;
}

async function ensureBrowserDir(rootHandle, relDir, createdDirsSet) {
  const clean = window.Renamer.normalizeRelDir(relDir || '');
  if (!clean) return rootHandle;
  let cur = rootHandle;
  let currentRel = '';

  for (const seg of clean.split('/')) {
    currentRel = currentRel ? `${currentRel}/${seg}` : seg;
    try {
      cur = await cur.getDirectoryHandle(seg, { create: false });
    } catch (err) {
      if (err && err.name === 'NotFoundError') {
        cur = await cur.getDirectoryHandle(seg, { create: true });
        if (createdDirsSet) createdDirsSet.add(currentRel);
      } else {
        throw err;
      }
    }
  }
  return cur;
}

async function removeEmptyBrowserDirs(rootHandle, relDirs) {
  const sorted = Array.from(
    new Set(Array.from(relDirs || []).map((d) => window.Renamer.normalizeRelDir(d)).filter(Boolean))
  ).sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length);

  for (const relDir of sorted) {
    const parts = relDir.split('/');
    const folderName = parts.pop();
    const parentRel = parts.join('/');
    const parentHandle = await getBrowserDirIfExists(rootHandle, parentRel);
    if (!parentHandle) continue;

    try {
      const targetHandle = await parentHandle.getDirectoryHandle(folderName, { create: false });
      let hasAny = false;
      for await (const _entry of targetHandle.entries()) {
        hasAny = true;
        break;
      }
      if (!hasAny) {
        await parentHandle.removeEntry(folderName, { recursive: false });
      }
    } catch {
      // Ignore if not empty or already deleted
    }
  }
}

async function scanBrowserDirectory(dirHandle, { silentFeedback = false } = {}) {
  if (!dirHandle) return;
  if (!silentFeedback) hideFeedback();
  els.btnReload.disabled = true;

  try {
    const options = getOptions();
    const recursive = Boolean(options.recursive);
    const collectedFiles = [];
    const entryMap = new Map();
    let rootSubdirCount = 0;

    async function walk(currentHandle, relDir) {
      const subdirs = [];

      for await (const [name, handle] of currentHandle.entries()) {
        if (handle.kind === 'file') {
          let size = 0;
          let mtimeMs = 0;
          try {
            const fileObj = await handle.getFile();
            size = fileObj.size;
            mtimeMs = fileObj.lastModified;
          } catch {
            // Ignore transient read issues
          }
          collectedFiles.push({ name, relDir, size, mtimeMs });
          entryMap.set(`${relDir}::${name}`, {
            fileHandle: handle,
            parentDirHandle: currentHandle,
            relDir,
            name,
          });
        } else if (handle.kind === 'directory') {
          subdirs.push({ name, handle });
        }
      }

      if (relDir === '') {
        rootSubdirCount = subdirs.length;
      }

      if (recursive) {
        subdirs.sort((a, b) =>
          a.name.localeCompare(b.name, getLang(), { numeric: true, sensitivity: 'base' })
        );
        for (const sub of subdirs) {
          const nextRel = relDir ? `${relDir}/${sub.name}` : sub.name;
          await walk(sub.handle, nextRel);
        }
      }
    }

    await walk(dirHandle, '');

    collectedFiles.sort((a, b) => {
      const dirCmp = a.relDir.localeCompare(b.relDir, getLang(), { numeric: true, sensitivity: 'base' });
      if (dirCmp !== 0) return dirCmp;
      return a.name.localeCompare(b.name, getLang(), { numeric: true, sensitivity: 'base' });
    });

    const allPlanned = window.Renamer.planBatch(
      collectedFiles,
      {
        ...options,
        rootFolderName: dirHandle.name,
      },
      true
    );

    state.mode = 'browser';
    state.dirHandle = dirHandle;
    state.browserEntries = entryMap;
    state.folder = dirHandle.name;
    state.files = allPlanned;
    state.subdirCount = rootSubdirCount;
    state.customTargets.clear();
    state.editingKey = null;
    state.selectedIds = new Set(
      allPlanned.filter((f) => f.status === 'ready').map((f) => fileKey(f))
    );
    state.deleteSelectedIds = new Set(
      allPlanned.filter((f) => !f.matched && f.deleteSuggested).map((f) => fileKey(f))
    );

    els.folderInput.value = dirHandle.name;
    renderTable();
  } catch (err) {
    showFeedback(err.message || t('errReadFolder'), 'error');
  } finally {
    els.btnReload.disabled = false;
  }
}

async function copyAndVerifyBrowserFile(srcFile, dstParentHandle, dstName) {
  const dstHandle = await dstParentHandle.getFileHandle(dstName, { create: true });
  const writable = await dstHandle.createWritable();
  await srcFile.stream().pipeTo(writable);
  const written = await dstHandle.getFile();
  if (written.size !== srcFile.size) {
    try {
      await dstParentHandle.removeEntry(dstName);
    } catch {
      // Ignore cleanup error
    }
    throw new Error(t('errCopyMismatch'));
  }
  return dstHandle;
}

async function moveOneBrowserFile(
  srcParentHandle,
  dstParentHandle,
  fileHandle,
  fromRelPath,
  toRelPath,
  from,
  to,
  onProgress
) {
  const isSamePathCaseOnly =
    fromRelPath.toLowerCase() === toRelPath.toLowerCase() && fromRelPath !== toRelPath;
  const isSameDir =
    window.Renamer.normalizeRelDir(fromRelPath.split('/').slice(0, -1).join('/')) ===
    window.Renamer.normalizeRelDir(toRelPath.split('/').slice(0, -1).join('/'));

  // Fast path: FileSystemFileHandle.move() (instant, no copying, no leading-dot temp files)
  if (typeof fileHandle.move === 'function') {
    try {
      if (isSamePathCaseOnly) {
        const tmpName = `renombra_tmp_${Date.now()}_${Math.random().toString(16).slice(2, 6)}_${from}`;
        await fileHandle.move(tmpName);
        await fileHandle.move(dstParentHandle, to);
      } else if (isSameDir) {
        await fileHandle.move(to);
      } else {
        await fileHandle.move(dstParentHandle, to);
      }
      return;
    } catch (err) {
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        throw err;
      }
      // Fall through to verified stream copy + remove
    }
  }

  // Fallback path: stream copy + size verify + remove original
  if (onProgress) onProgress();
  const srcFile = await fileHandle.getFile();

  if (isSamePathCaseOnly) {
    const tmpName = `renombra_tmp_${Date.now()}_${Math.random().toString(16).slice(2, 6)}_${from}`;
    const tmpHandle = await copyAndVerifyBrowserFile(srcFile, srcParentHandle, tmpName);
    await srcParentHandle.removeEntry(from);
    const tmpFile = await tmpHandle.getFile();
    await copyAndVerifyBrowserFile(tmpFile, dstParentHandle, to);
    await srcParentHandle.removeEntry(tmpName);
    return;
  }

  await copyAndVerifyBrowserFile(srcFile, dstParentHandle, to);
  await srcParentHandle.removeEntry(from);
}

async function executeBrowserRenames(operations) {
  await ensureReadWritePermission(state.dirHandle);

  const renamed = [];
  const errors = [];
  const createdDirsSet = new Set();
  const touchedSourceDirs = new Set();

  let doneIndex = 0;
  const totalCount = operations.length;

  for (const op of operations) {
    const fromRelDir = window.Renamer.normalizeRelDir(op.fromRelDir || '');
    const toRelDir = window.Renamer.normalizeRelDir(op.toRelDir || '');
    const fromRelPath = joinRelPath(fromRelDir, op.from);
    const toRelPath = joinRelPath(toRelDir, op.to);

    if (!isValidFilename(op.from) || !isValidFilename(op.to)) {
      errors.push({ ...op, error: t('reasonInvalidName') });
      continue;
    }
    if (fromRelPath === toRelPath) continue;

    const entry = state.browserEntries.get(`${fromRelDir}::${op.from}`);
    if (!entry) {
      errors.push({ ...op, error: t('errFileNotFound', { path: fromRelPath }) });
      continue;
    }

    doneIndex++;
    els.btnRename.textContent = t('organizingProgress', { current: doneIndex, total: totalCount });

    try {
      const dstParentHandle = await ensureBrowserDir(state.dirHandle, toRelDir, createdDirsSet);

      // Check existing untouched destination file (unless same path with different casing)
      if (fromRelPath.toLowerCase() !== toRelPath.toLowerCase()) {
        let alreadyExists = false;
        try {
          await dstParentHandle.getFileHandle(op.to, { create: false });
          alreadyExists = true;
        } catch {
          alreadyExists = false;
        }
        if (alreadyExists) {
          errors.push({ ...op, error: t('errDestExists', { path: toRelPath }) });
          continue;
        }
      }

      await moveOneBrowserFile(
        entry.parentDirHandle,
        dstParentHandle,
        entry.fileHandle,
        fromRelPath,
        toRelPath,
        op.from,
        op.to,
        () => {
          els.btnRename.textContent = t('copyingProgress', { current: doneIndex, total: totalCount });
        }
      );

      renamed.push({
        fromRelDir,
        toRelDir,
        from: op.from,
        to: op.to,
      });

      if (fromRelDir && fromRelDir !== toRelDir) {
        touchedSourceDirs.add(fromRelDir);
      }
    } catch (err) {
      errors.push({ ...op, error: err.message || t('errRenameFile') });
    }
  }

  // Safely clean up any emptied non-root source folders
  const dirsToCheck = new Set();
  for (const dir of touchedSourceDirs) {
    let cur = dir;
    while (cur) {
      dirsToCheck.add(cur);
      const lastSlash = cur.lastIndexOf('/');
      cur = lastSlash > 0 ? cur.slice(0, lastSlash) : '';
    }
  }
  await removeEmptyBrowserDirs(state.dirHandle, dirsToCheck);

  if (renamed.length > 0) {
    state.browserUndoStack.push({
      dirHandle: state.dirHandle,
      operations: renamed,
      createdDirs: Array.from(createdDirsSet),
    });
    if (state.browserUndoStack.length > 20) state.browserUndoStack.shift();
  }

  return { renamed, errors };
}

async function executeBrowserDeletes(items) {
  await ensureReadWritePermission(state.dirHandle);
  const deleted = [];
  const errors = [];

  for (const item of items) {
    const relDir = window.Renamer.normalizeRelDir(item.relDir || '');
    const entry = state.browserEntries.get(`${relDir}::${item.name}`);
    if (!entry) {
      errors.push({ ...item, error: t('errFileNotFound', { path: joinRelPath(relDir, item.name) }) });
      continue;
    }
    try {
      await entry.parentDirHandle.removeEntry(item.name);
      deleted.push({ relDir, name: item.name });
    } catch (err) {
      errors.push({ ...item, error: err.message || t('errDeleteFile', { name: item.name }) });
    }
  }

  return { deleted, errors };
}

async function handleBrowserUndo() {
  const lastBatch = state.browserUndoStack.pop();
  if (!lastBatch) return;

  await ensureReadWritePermission(lastBatch.dirHandle);
  let restored = 0;
  const errors = [];

  for (const op of lastBatch.operations.slice().reverse()) {
    const srcRelDir = window.Renamer.normalizeRelDir(op.toRelDir || '');
    const dstRelDir = window.Renamer.normalizeRelDir(op.fromRelDir || '');
    const srcRelPath = joinRelPath(srcRelDir, op.to);
    const dstRelPath = joinRelPath(dstRelDir, op.from);

    try {
      const srcParent = await getBrowserDirIfExists(lastBatch.dirHandle, srcRelDir);
      if (!srcParent) {
        throw new Error(t('errFolderNotFound', { path: srcRelDir }));
      }
      const dstParent = await ensureBrowserDir(lastBatch.dirHandle, dstRelDir);
      const currentHandle = await srcParent.getFileHandle(op.to);

      await moveOneBrowserFile(
        srcParent,
        dstParent,
        currentHandle,
        srcRelPath,
        dstRelPath,
        op.to,
        op.from
      );
      restored++;
    } catch (err) {
      errors.push({ ...op, error: err.message || t('errRestoreFile') });
    }
  }

  if (Array.isArray(lastBatch.createdDirs) && lastBatch.createdDirs.length > 0) {
    await removeEmptyBrowserDirs(lastBatch.dirHandle, lastBatch.createdDirs);
  }

  await scanBrowserDirectory(lastBatch.dirHandle, { silentFeedback: true });

  if (errors.length > 0) {
    showFeedback(
      t('feedbackUndoPartial', { restored, errors: errors.length, error: errors[0].error }),
      'error'
    );
  } else {
    showFeedback(tp('feedbackUndoDone', restored), 'info');
  }
}

// ---------- Server / Container mode ----------

async function scanFolder(folderPath, { silentFeedback = false } = {}) {
  if (!folderPath || !folderPath.trim()) {
    showFeedback(t('errEnterPath'), 'error');
    return;
  }

  if (!silentFeedback) hideFeedback();
  els.btnReload.disabled = true;

  try {
    const data = await apiJson('/api/scan', {
      method: 'POST',
      body: JSON.stringify({
        folder: folderPath.trim(),
        options: getOptions(),
      }),
    });

    state.mode = 'server';
    state.dirHandle = null;
    state.browserEntries.clear();
    state.folder = data.folder;
    state.files = data.files;
    state.subdirCount = (data.summary && data.summary.subdirCount) || 0;
    state.serverCanUndo = Boolean(data.canUndo);
    state.customTargets.clear();
    state.editingKey = null;
    state.selectedIds = new Set(
      data.files.filter((f) => f.status === 'ready').map((f) => fileKey(f))
    );
    state.deleteSelectedIds = new Set(
      data.files.filter((f) => !f.matched && f.deleteSuggested).map((f) => fileKey(f))
    );

    els.folderInput.value = data.folder;
    renderTable();
  } catch (err) {
    showFeedback(err.message, 'error');
  } finally {
    els.btnReload.disabled = false;
  }
}

function rescanCurrent({ silentFeedback = true } = {}) {
  if (state.mode === 'browser' && state.dirHandle) {
    return scanBrowserDirectory(state.dirHandle, { silentFeedback });
  }
  if (state.folder) {
    return scanFolder(state.folder, { silentFeedback });
  }
  return Promise.resolve();
}

async function handlePickFolder() {
  hideFeedback();

  // Local Windows Node server mode: native OS dialog
  if (state.hasNativePicker) {
    const startDir = (state.mode === 'server' ? state.folder : '') || state.defaultDir || '';
    els.btnPickNative.disabled = true;
    try {
      const data = await apiJson('/api/pick-folder', {
        method: 'POST',
        body: JSON.stringify({ initialDir: startDir }),
      });
      if (data.folder) {
        await scanFolder(data.folder);
      }
    } catch {
      await openBrowseModal(startDir);
    } finally {
      els.btnPickNative.disabled = false;
    }
    return;
  }

  // Docker / Linux server mode: use browser's File System Access API
  if (SUPPORTS_BROWSER_FS) {
    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await scanBrowserDirectory(dirHandle);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (err && (err.name === 'SecurityError' || err.name === 'NotAllowedError')) {
        const certHint = state.caddyCertUrl ? t('errBrowserBlockedCert') : '';
        showFeedback(t('errBrowserBlocked') + certHint, 'error');
        return;
      }
      showFeedback(
        err.message || t('errOpenBrowserPicker'),
        'error'
      );
    }
    return;
  }

  if (!window.isSecureContext) {
    showInsecureContextHelp();
    return;
  }

  showFeedback(t('infoUnsupportedFs'), 'info');
}

async function handleRename() {
  const effMap = computeEffectiveMap();
  const operations = [];

  for (const file of state.files) {
    if (!file.matched) continue;
    const key = fileKey(file);
    const eff = effMap.get(key);
    if (eff && eff.status === 'ready' && state.selectedIds.has(key)) {
      operations.push({
        relDir: file.relDir || '',
        fromRelDir: file.relDir || '',
        toRelDir: eff.targetRelDir,
        from: file.originalName,
        to: eff.targetName,
      });
    }
  }

  if (operations.length === 0) return;

  els.btnRename.disabled = true;

  try {
    if (state.mode === 'browser') {
      const result = await executeBrowserRenames(operations);
      const okCount = result.renamed.length;
      const errCount = result.errors.length;

      await scanBrowserDirectory(state.dirHandle, { silentFeedback: true });

      if (errCount > 0) {
        showFeedback(
          t('feedbackRenamePartial', { ok: okCount, errors: errCount, error: result.errors[0].error }),
          'error'
        );
      } else if (okCount > 0) {
        const suffix = els.optOrganize.checked
          ? t('feedbackRenameSuffixOrganized')
          : t('feedbackRenameSuffixFlat');
        showFeedback(tp('feedbackRenameDone', okCount, { suffix }), 'success');
      }
      return;
    }

    const result = await apiJson('/api/rename', {
      method: 'POST',
      body: JSON.stringify({
        folder: state.folder,
        operations,
      }),
    });

    state.serverCanUndo = Boolean(result.canUndo);
    const okCount = result.renamed.length;
    const errCount = result.errors.length;

    await scanFolder(state.folder, { silentFeedback: true });

    if (errCount > 0) {
      showFeedback(
        t('feedbackRenamePartial', { ok: okCount, errors: errCount, error: result.errors[0].error }),
        'error'
      );
    } else if (okCount > 0) {
      const suffix = els.optOrganize.checked
        ? t('feedbackRenameSuffixOrganized')
        : t('feedbackRenameSuffixFlat');
      showFeedback(tp('feedbackRenameDone', okCount, { suffix }), 'success');
    }
  } catch (err) {
    showFeedback(err.message, 'error');
    updateSummaryAndActions();
  }
}

async function handleUndo() {
  els.btnUndo.disabled = true;
  try {
    if (state.mode === 'browser') {
      await handleBrowserUndo();
      return;
    }

    const result = await apiJson('/api/undo', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    state.serverCanUndo = Boolean(result.canUndo);
    const restoredCount = result.restored.length;
    await scanFolder(result.folder || state.folder, { silentFeedback: true });
    showFeedback(tp('feedbackUndoDone', restoredCount), 'info');
  } catch (err) {
    showFeedback(err.message, 'error');
    updateSummaryAndActions();
  }
}

// ---------- Delete confirmation modal ----------

function getSelectedDeleteItems() {
  return getUnmatchedFiles().filter((f) => state.deleteSelectedIds.has(fileKey(f)));
}

function openDeleteModal() {
  const items = getSelectedDeleteItems();
  if (items.length === 0) return;

  const totalBytes = items.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  els.deleteModalDesc.textContent = tp('deleteModalDesc', items.length, {
    size: formatBytes(totalBytes),
  });

  els.deleteModalList.innerHTML = '';
  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'delete-modal-item';

    const pathSpan = document.createElement('span');
    pathSpan.textContent = joinRelPath(item.relDir || '', item.originalName);
    const sizeSpan = document.createElement('span');
    sizeSpan.className = 'delete-modal-size';
    sizeSpan.textContent = formatBytes(item.size);

    li.appendChild(pathSpan);
    li.appendChild(sizeSpan);
    els.deleteModalList.appendChild(li);
  }

  els.deleteModal.hidden = false;
  els.deleteModalConfirm.focus();
}

function closeDeleteModal() {
  els.deleteModal.hidden = true;
}

async function confirmDeleteSelected() {
  const items = getSelectedDeleteItems().map((f) => ({
    relDir: f.relDir || '',
    name: f.originalName,
  }));
  if (items.length === 0) {
    closeDeleteModal();
    return;
  }

  els.deleteModalConfirm.disabled = true;
  els.btnDeleteSelected.disabled = true;

  try {
    let result;
    if (state.mode === 'browser') {
      result = await executeBrowserDeletes(items);
    } else {
      result = await apiJson('/api/delete', {
        method: 'POST',
        body: JSON.stringify({
          folder: state.folder,
          files: items,
        }),
      });
    }

    closeDeleteModal();
    await rescanCurrent({ silentFeedback: true });

    const okCount = result.deleted.length;
    const errCount = result.errors.length;
    if (errCount > 0) {
      showFeedback(
        t('feedbackDeletePartial', { ok: okCount, errors: errCount, error: result.errors[0].error }),
        'error'
      );
    } else if (okCount > 0) {
      showFeedback(tp('feedbackDeleteDone', okCount), 'success');
    }
  } catch (err) {
    closeDeleteModal();
    showFeedback(err.message || t('errDeleteBatch'), 'error');
    updateSummaryAndActions();
  } finally {
    els.deleteModalConfirm.disabled = false;
  }
}

// ---------- Integrated folder browser modal (for server / Docker volumes) ----------

async function loadBrowseDir(dir) {
  els.browseList.innerHTML = `<div class="browse-empty">${t('browseLoading')}</div>`;
  try {
    const data = await apiJson(`/api/browse?dir=${encodeURIComponent(dir || '')}`);
    state.browseCurrent = data.current;
    state.browseParent = data.parent;
    els.browseCurrentPath.textContent = data.current || t('browseDrives');
    els.browseUp.disabled = data.parent === null;
    els.browseSelect.disabled = !data.current;

    els.browseList.innerHTML = '';
    if (data.folders.length === 0) {
      els.browseList.innerHTML = `<div class="browse-empty">${t('browseEmpty')}</div>`;
      return;
    }

    for (const folder of data.folders) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'browse-item';
      btn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
        <span></span>`;
      btn.querySelector('span').textContent = folder.name;
      btn.addEventListener('click', () => loadBrowseDir(folder.path));
      els.browseList.appendChild(btn);
    }
  } catch (err) {
    els.browseList.innerHTML = `<div class="browse-empty">${err.message}</div>`;
  }
}

async function openBrowseModal(startDir) {
  els.browseModal.hidden = false;
  await loadBrowseDir(startDir || '');
}

function closeBrowseModal() {
  els.browseModal.hidden = true;
}

// ---------- Event bindings ----------

els.btnPickNative.addEventListener('click', handlePickFolder);
els.btnExample.addEventListener('click', () => {
  if (state.defaultDir) scanFolder(state.defaultDir);
});
els.pathForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (state.mode === 'browser' && state.dirHandle && els.folderInput.value.trim() === state.dirHandle.name) {
    scanBrowserDirectory(state.dirHandle);
  } else {
    scanFolder(els.folderInput.value);
  }
});
els.btnBrowse.addEventListener('click', () => {
  const startDir = (state.mode === 'server' ? state.folder : '') || state.defaultDir || '';
  openBrowseModal(startDir);
});
els.browseClose.addEventListener('click', closeBrowseModal);
els.browseCancel.addEventListener('click', closeBrowseModal);
els.browseModal.addEventListener('click', (ev) => {
  if (ev.target === els.browseModal) closeBrowseModal();
});
els.browseUp.addEventListener('click', () => {
  if (state.browseParent !== null) loadBrowseDir(state.browseParent);
});
els.browseSelect.addEventListener('click', async () => {
  if (!state.browseCurrent) return;
  closeBrowseModal();
  await scanFolder(state.browseCurrent);
});

els.deleteModalClose.addEventListener('click', closeDeleteModal);
els.deleteModalCancel.addEventListener('click', closeDeleteModal);
els.deleteModalConfirm.addEventListener('click', confirmDeleteSelected);
els.deleteModal.addEventListener('click', (ev) => {
  if (ev.target === els.deleteModal) closeDeleteModal();
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (!els.deleteModal.hidden) closeDeleteModal();
    if (!els.browseModal.hidden) closeBrowseModal();
  }
});

for (const optEl of [els.optFormat, els.optEpDigits, els.optSeasonDigits, els.optOrganize, els.optRecursive]) {
  optEl.addEventListener('change', () => {
    rescanCurrent({ silentFeedback: true });
  });
}

els.checkAll.addEventListener('change', () => {
  const effMap = computeEffectiveMap();
  const readyFiles = state.files.filter((f) => f.matched && effMap.get(fileKey(f)).status === 'ready');
  if (els.checkAll.checked) {
    for (const f of readyFiles) state.selectedIds.add(fileKey(f));
  } else {
    state.selectedIds.clear();
  }
  renderTable();
});

els.checkAllDelete.addEventListener('change', () => {
  const unmatchedFiles = getUnmatchedFiles();
  if (els.checkAllDelete.checked) {
    for (const f of unmatchedFiles) state.deleteSelectedIds.add(fileKey(f));
  } else {
    state.deleteSelectedIds.clear();
  }
  renderDeleteTable();
  updateSummaryAndActions();
});

els.btnRename.addEventListener('click', handleRename);
els.btnUndo.addEventListener('click', handleUndo);
els.btnDeleteSelected.addEventListener('click', openDeleteModal);
els.feedbackClose.addEventListener('click', hideFeedback);

// ---------- Theme ----------

const THEME_STORAGE_KEY = 'renombra-theme';

function readSavedTheme() {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    return val === 'dark' || val === 'light' ? val : null;
  } catch {
    return null;
  }
}

function updateThemeButtonLabel() {
  if (!els.btnThemeToggle) return;
  const isDark = document.documentElement.dataset.theme === 'dark';
  const label = isDark ? t('themeToLight') : t('themeToDark');
  els.btnThemeToggle.setAttribute('aria-pressed', String(isDark));
  els.btnThemeToggle.setAttribute('aria-label', label);
  els.btnThemeToggle.setAttribute('title', label);
}

function updateFolderControlLabels() {
  if (state.mediaDir) {
    els.folderInput.placeholder = t('folderPlaceholderServer', { dir: state.mediaDir });
    els.btnExample.textContent = t('openDir', { dir: state.mediaDir });
    els.btnExample.hidden = false;
  } else if (state.exampleDir) {
    els.folderInput.placeholder = t('folderPlaceholderDefault');
    els.btnExample.textContent = t('openExample');
    els.btnExample.hidden = false;
  } else {
    els.folderInput.placeholder = t('folderPlaceholderDefault');
  }
}

function applyTheme(theme, { persist = false } = {}) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = normalized;
  updateThemeButtonLabel();
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage errors (e.g. restricted privacy modes)
    }
  }
}

(function initTheme() {
  const saved = readSavedTheme();
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const initial = saved || (mq && mq.matches ? 'dark' : 'light');
  applyTheme(initial);

  if (els.btnThemeToggle) {
    els.btnThemeToggle.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next, { persist: true });
    });
  }

  if (mq && typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', (ev) => {
      if (!readSavedTheme()) {
        applyTheme(ev.matches ? 'dark' : 'light');
      }
    });
  }
})();

// ---------- Language ----------

function applyLanguageUI(lang, { persist = false } = {}) {
  window.I18N.setLang(lang, { persist });
  if (els.langSelect) {
    els.langSelect.value = getLang();
  }
  window.I18N.applyStaticTranslations();
  updateThemeButtonLabel();
  updateFolderControlLabels();

  if (lastFeedbackKind === 'insecure' && !els.feedbackBanner.hidden) {
    showInsecureContextHelp();
  }

  if (!els.deleteModal.hidden) {
    const items = getSelectedDeleteItems();
    const totalBytes = items.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    els.deleteModalDesc.textContent = tp('deleteModalDesc', items.length, {
      size: formatBytes(totalBytes),
    });
  }

  if (!els.browseModal.hidden && !state.browseCurrent) {
    els.browseCurrentPath.textContent = t('browseDrives');
  }

  renderTable();
}

(function initLanguage() {
  if (els.langSelect) {
    els.langSelect.value = getLang();
    els.langSelect.addEventListener('change', () => {
      applyLanguageUI(els.langSelect.value, { persist: true });
    });
  }
  window.I18N.applyStaticTranslations();
  updateThemeButtonLabel();
})();

// ---------- Initial load ----------

(async function init() {
  try {
    const info = await apiJson('/api/info');
    state.mediaDir = info.mediaDir || null;
    state.exampleDir = info.exampleDir || null;
    state.defaultDir = info.defaultDir || info.exampleDir || null;
    state.hasNativePicker = Boolean(info.hasNativePicker);
    state.publicHttpsPort = info.publicHttpsPort || null;
    state.caddyCertUrl = info.caddyCertUrl || null;
    state.serverCanUndo = Boolean(info.canUndo);

    updateFolderControlLabels();

    if (state.defaultDir) {
      await scanFolder(state.defaultDir, { silentFeedback: true });
    } else {
      updateSummaryAndActions();
    }

    if (!window.isSecureContext && !state.hasNativePicker && state.publicHttpsPort) {
      showInsecureContextHelp();
    }
  } catch (err) {
    showFeedback(t('errConnectServer'), 'error');
  }
})();
