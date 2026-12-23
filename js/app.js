// @ts-check
// UI layer. Talks only to Library; Library talks to a RepoBackend.
import { REPO, TOKEN_KEY } from './config.js';
import { createLibrary, resolveSourceUrl, MANIFEST_PATH, MAX_BYTES } from './library.js';
import { createPagesBackend, AuthError } from './repo-backend.js';
import { createGitHubBackend, verifyToken } from './github-backend.js';
import { copyGifInline, copyText } from './clipboard.js';
import { convertToGif, needsConversion } from './convert.js';
import { createTagEditor } from './tag-editor.js';

/** @typedef {import('./library.js').GifEntry} GifEntry */

const $ = (/** @type {string} */ sel) => /** @type {HTMLElement} */ (document.querySelector(sel));
const el = (/** @type {string} */ tag, /** @type {Record<string, any>} */ props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
};

const pagesBase = new URL('./', document.baseURI).href;
const rawBase = `https://raw.githubusercontent.com/${REPO.owner}/${REPO.repo}/${REPO.branch}/`;
const pages = createPagesBackend(pagesBase);
const MAX_INPUT_TO_CONVERT = 60 * 1024 * 1024;

// ---------- storage ----------
function readToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function writeToken(/** @type {string} */ t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
}

// ---------- state ----------
let token = readToken();
let library = makeLibrary();
/** @type {string[]} */
let selectedTags = [];
let tagQuery = '';
/** @type {Map<string, { url: string, since: number }>} just-uploaded files not yet on Pages */
const pending = new Map();
let pollTimer = 0;

function makeLibrary() {
  const backend = token ? createGitHubBackend({ ...REPO, token }) : pages;
  return createLibrary({ backend });
}
const isOwner = () => Boolean(token);

// ---------- toast ----------
let toastTimer = 0;
function toast(/** @type {string} */ msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), isError ? 4000 : 1600);
}

function showStatus(/** @type {string} */ msg, /** @type {HTMLElement | null} */ action = null) {
  const s = $('#status');
  s.replaceChildren(msg, ...(action ? [action] : []));
  s.hidden = false;
}
function hideStatus() { $('#status').hidden = true; }

/** Handle errors from Library calls; AuthError points the owner to settings. */
function reportError(/** @type {any} */ e, /** @type {HTMLElement | null} */ target = null) {
  const msg = e?.message || String(e);
  if (e instanceof AuthError) {
    showStatus(msg, el('button', { class: 'btn small', type: 'button', onclick: openSettings }, '打開設定'));
  }
  if (target) setMessage(target, msg, 'error');
  else toast(msg, true);
}

// ---------- media ----------
const urlOf = (/** @type {GifEntry} */ g) => new URL(g.file, pagesBase).href;
const isVideo = (/** @type {GifEntry} */ g) => g.type.startsWith('video/');

const lazy = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const v = /** @type {HTMLVideoElement} */ (e.target);
    if (v.dataset.src) { v.src = v.dataset.src; delete v.dataset.src; v.play().catch(() => {}); }
    lazy.unobserve(v);
  }
}, { rootMargin: '300px' });

/** @param {GifEntry} g @param {boolean} [eager] */
function mediaFor(g, eager = false) {
  const src = pending.get(g.id)?.url || urlOf(g);
  const fallback = rawBase + g.file;
  if (isVideo(g)) {
    const v = /** @type {HTMLVideoElement} */ (el('video', { muted: true, loop: true, playsinline: true, autoplay: true, preload: 'none', 'aria-label': g.tags.join('、') || '動圖' }));
    v.muted = true;
    v.addEventListener('error', () => { if (v.src && v.src !== fallback) v.src = fallback; }, { once: true });
    if (eager) v.src = src; else { v.dataset.src = src; lazy.observe(v); }
    return v;
  }
  const img = /** @type {HTMLImageElement} */ (el('img', { src, alt: g.tags.join('、') || '動圖', loading: eager ? 'eager' : 'lazy', decoding: 'async' }));
  img.addEventListener('error', () => { if (img.src !== fallback) img.src = fallback; }, { once: true });
  return img;
}

// ---------- render ----------
function render() {
  renderTagBar();
  renderGrid();
  $('#upload-btn').hidden = !isOwner();
}

function renderTagBar() {
  const bar = $('#tag-bar');
  const tags = library.searchTags(tagQuery);
  // Drop selections whose tag no longer exists.
  const existing = new Set(library.tagCounts().map((t) => t.tag));
  selectedTags = selectedTags.filter((t) => existing.has(t));

  const all = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(selectedTags.length === 0), onclick: () => { selectedTags = []; render(); } }, '全部');
  const chips = tags.map(({ tag, count }) =>
    el('button', {
      type: 'button',
      class: 'chip',
      'aria-pressed': String(selectedTags.includes(tag)),
      onclick: () => toggleTag(tag),
    }, tag, el('span', { class: 'count' }, `(${count})`)),
  );
  bar.replaceChildren(all, ...chips);
  if (tagQuery && !tags.length) bar.append(el('span', { class: 'muted' }, '沒有符合的 tag'));
}

function toggleTag(/** @type {string} */ tag) {
  // Single-select: picking a tag replaces the selection; picking it again goes back to 全部.
  selectedTags = selectedTags.includes(tag) ? [] : [tag];
  render();
}

const PINNED_TAG = 'cat';

function renderGrid() {
  const grid = $('#grid');
  let items = library.filterByTags(selectedTags);
  // In the "全部" view, #cat images come first (each group stays newest first).
  if (!selectedTags.length) {
    const isCat = (g) => g.tags.some((t) => t.toLowerCase() === PINNED_TAG);
    items = [...items.filter(isCat), ...items.filter((g) => !isCat(g))];
  }
  grid.replaceChildren(...items.map(card));
  const empty = $('#empty');
  if (!library.list().length) {
    empty.textContent = isOwner() ? '圖庫還是空的，按右上角「上傳」放第一張吧。' : '圖庫還是空的。';
    empty.hidden = false;
  } else if (!items.length) {
    empty.textContent = '沒有符合這些 tag 的圖。';
    empty.hidden = false;
  } else empty.hidden = true;
}

/** @param {GifEntry} g */
function card(g) {
  const media = el('button', {
    type: 'button',
    class: 'card-media',
    title: '點一下複製',
    onclick: async () => {
      try {
        if (isVideo(g)) {
          // A video can't be pasted as an inline image; the link is the best we can do.
          await copyText(urlOf(g));
          toast('影片無法直接貼成動圖，已複製網址');
          return;
        }
        // Not-yet-published uploads: local copy first; Pages may lag, raw GitHub as backup.
        const sources = [pending.get(g.id)?.url, urlOf(g), rawBase + g.file].filter(Boolean);
        toast('複製中…');
        await copyGifInline(sources);
        toast('已複製，貼到 Teams 後等一下圖就會出現');
      } catch {
        toast('無法寫入剪貼簿，請改用右鍵 →「複製圖片」', true);
      }
    },
  }, mediaFor(g), pending.has(g.id) ? el('span', { class: 'card-badge' }, '發佈中') : null);

  const tags = el('div', { class: 'card-tags' },
    g.tags.map((t) => el('button', { type: 'button', class: 'card-tag', onclick: () => toggleTag(t) }, `#${t}`)));

  const actions = isOwner()
    ? el('div', { class: 'card-actions' }, el('button', { type: 'button', class: 'btn small ghost', onclick: () => openEdit(g.id) }, '編輯'))
    : null;

  return el('figure', { class: 'card' }, media, el('figcaption', { class: 'card-foot' }, tags, actions));
}

// ---------- loading ----------
async function load() {
  try {
    await library.load();
    hideStatus();
  } catch (e) {
    if (e instanceof AuthError) reportError(e);
    else showStatus(`讀取圖庫失敗：${e.message}`, el('button', { class: 'btn small', type: 'button', onclick: load }, '重試'));
  }
  render();
}

// ---------- publishing poll ----------
function startPublishPoll() {
  if (pollTimer) return;
  const GIVE_UP_MS = 10 * 60 * 1000;
  const tick = async () => {
    let live = new Set();
    try {
      const r = await pages.readText(MANIFEST_PATH);
      live = new Set(r ? JSON.parse(r.text).gifs.map((/** @type {GifEntry} */ g) => g.id) : []);
    } catch { /* keep polling */ }
    let changed = false;
    for (const [id, p] of pending) {
      if (live.has(id) || Date.now() - p.since > GIVE_UP_MS) {
        pending.delete(id);
        URL.revokeObjectURL(p.url);
        changed = true;
      }
    }
    // Re-render only when a badge goes away, so GIFs don't restart every tick.
    if (changed) render();
    pollTimer = pending.size ? window.setTimeout(tick, 10000) : 0;
  };
  pollTimer = window.setTimeout(tick, 10000);
}

// ---------- dialogs ----------
function setMessage(/** @type {HTMLElement} */ box, /** @type {string} */ text, kind = '', /** @type {HTMLElement[]} */ ...extra) {
  box.className = `message ${kind}`;
  box.replaceChildren(text, ...extra);
  box.hidden = false;
}

for (const btn of document.querySelectorAll('[data-close]')) {
  btn.addEventListener('click', () => /** @type {HTMLDialogElement} */ (btn.closest('dialog')).close());
}

// Settings
function openSettings() {
  const d = /** @type {HTMLDialogElement} */ ($('#settings-dialog'));
  /** @type {HTMLInputElement} */ ($('#token-input')).value = token;
  $('#settings-message').hidden = true;
  if (!converting) $('#convert-message').hidden = true;
  refreshConvertSection();
  d.showModal();
}
$('#settings-btn').addEventListener('click', openSettings);

// Batch conversion of existing videos / animated WebP / AVIF to GIF
let converting = false;
const convertible = () => library.list().filter((g) => needsConversion(g.type));

function refreshConvertSection() {
  const section = $('#convert-section');
  const n = convertible().length;
  // Stay visible after a run so its summary can be read.
  section.hidden = !isOwner() || (!n && !converting && $('#convert-message').hidden);
  $('#convert-info').textContent = n
    ? `圖庫裡有 ${n} 個影片或 WebP / AVIF 動圖，貼到 Teams 不會動。轉成 GIF 後就能貼出動圖，tag 會保留，原始檔會被取代。每個大約幾秒，轉換時請不要關掉這個視窗。`
    : '所有圖都已經是 GIF 了。';
  /** @type {HTMLButtonElement} */ ($('#convert-all')).disabled = converting || !n;
}

$('#convert-all').addEventListener('click', async () => {
  const msg = $('#convert-message');
  const items = convertible();
  converting = true;
  refreshConvertSection();
  let ok = 0;
  /** @type {string[]} */
  const failed = [];
  for (const [i, g] of items.entries()) {
    const label = `(${i + 1}/${items.length}) ${g.tags.join('、') || g.id.slice(0, 8)}`;
    try {
      setMessage(msg, `${label}：下載中…`);
      const res = await fetch(urlOf(g)).catch(() => null);
      const blob = res && res.ok ? await res.blob() : await (await fetch(rawBase + g.file)).blob();
      const bytes = await convertToGif(blob, g.type, (text) => setMessage(msg, `${label}：${text}`));
      setMessage(msg, `${label}：上傳中…`);
      const entry = await library.replaceMedia(g.id, { bytes, type: 'image/gif' });
      pending.set(entry.id, { url: URL.createObjectURL(new Blob([bytes], { type: 'image/gif' })), since: Date.now() });
      ok++;
      render();
    } catch (e) {
      failed.push(`${label}：${e.message}`);
      if (e instanceof AuthError) { reportError(e); break; }
    }
  }
  converting = false;
  startPublishPoll();
  refreshConvertSection();
  const summary = `完成：轉換了 ${ok} 個${failed.length ? `，${failed.length} 個失敗` : ''}。其他電腦約幾分鐘後會看到更新。`;
  setMessage(msg, summary, failed.length ? 'error' : 'ok', ...failed.map((f) => el('div', {}, f)));
});

$('#token-save').addEventListener('click', async () => {
  const input = /** @type {HTMLInputElement} */ ($('#token-input'));
  const value = input.value.trim();
  const msg = $('#settings-message');
  if (!value) { setMessage(msg, '請先貼上 token', 'error'); return; }
  const btn = /** @type {HTMLButtonElement} */ ($('#token-save'));
  btn.disabled = true;
  setMessage(msg, '驗證中…');
  const r = await verifyToken({ ...REPO, token: value });
  btn.disabled = false;
  if ('message' in r) { setMessage(msg, `驗證失敗：${r.message}`, 'error'); return; }
  token = value;
  writeToken(token);
  library = makeLibrary();
  setMessage(msg, `驗證成功${r.login ? `（${r.login}）` : ''}，這個瀏覽器已經可以管理圖庫。寫入權限會在第一次上傳時確認。`, 'ok');
  await load();
});

$('#token-clear').addEventListener('click', async () => {
  token = '';
  writeToken('');
  /** @type {HTMLInputElement} */ ($('#token-input')).value = '';
  library = makeLibrary();
  setMessage($('#settings-message'), '已清除 token，這個瀏覽器現在只能瀏覽和複製。', 'ok');
  await load();
});

// Upload
const uploadDialog = /** @type {HTMLDialogElement} */ ($('#upload-dialog'));
/** @type {{ bytes: Uint8Array, type: string, name: string, source?: string, previewUrl: string } | null} */
let candidate = null;
const allTags = () => library.tagCounts().map((t) => t.tag);
const uploadTags = createTagEditor($('#upload-tags'), allTags);

function setUploadMode(/** @type {string} */ mode) {
  for (const tab of uploadDialog.querySelectorAll('.tab')) tab.setAttribute('aria-selected', String(/** @type {HTMLElement} */ (tab).dataset.mode === mode));
  for (const p of uploadDialog.querySelectorAll('[data-panel]')) /** @type {HTMLElement} */ (p).hidden = /** @type {HTMLElement} */ (p).dataset.panel !== mode;
}
for (const tab of uploadDialog.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => setUploadMode(/** @type {HTMLElement} */ (tab).dataset.mode || 'file'));
}

/** Clears the picked file so the next one can be chosen; keeps mode and tags. */
function clearCandidate() {
  if (candidate) URL.revokeObjectURL(candidate.previewUrl);
  candidate = null;
  /** @type {HTMLInputElement} */ ($('#file-input')).value = '';
  /** @type {HTMLInputElement} */ ($('#url-input')).value = '';
  $('#upload-preview').hidden = true;
  /** @type {HTMLButtonElement} */ ($('#upload-submit')).disabled = true;
}

function resetUpload() {
  clearCandidate();
  setUploadMode('file');
  $('#upload-message').hidden = true;
  $('#upload-tags-wrap').hidden = true;
  uploadTags.set([]);
}

$('#upload-btn').addEventListener('click', () => { resetUpload(); uploadDialog.showModal(); });
uploadDialog.addEventListener('close', () => { if (candidate) { URL.revokeObjectURL(candidate.previewUrl); candidate = null; } });

let pickSeq = 0;

/** Hides the preview and disables upload, so a rejected pick can't upload an earlier one. */
function dropCandidate() {
  if (candidate) URL.revokeObjectURL(candidate.previewUrl);
  candidate = null;
  $('#upload-preview').hidden = true;
  $('#upload-tags-wrap').hidden = true;
  /** @type {HTMLButtonElement} */ ($('#upload-submit')).disabled = true;
}

/**
 * Takes a picked/downloaded file; videos and animated WebP/AVIF are converted
 * to GIF first, because Teams only pastes GIFs as moving images.
 * @param {Blob} blob @param {string} name @param {string} [source]
 */
async function setCandidate(blob, name, source) {
  const msg = $('#upload-message');
  const seq = ++pickSeq;
  let type = blob.type || guessType(name);
  dropCandidate();
  if (!/^(image|video)\//.test(type)) { setMessage(msg, `不支援這個格式（${type || '未知'}），只接受圖片或影片`, 'error'); return; }
  const convert = needsConversion(type);
  // Videos shrink a lot when converted, so allow bigger inputs for them.
  const inputLimit = convert ? MAX_INPUT_TO_CONVERT : MAX_BYTES;
  if (blob.size > inputLimit) {
    setMessage(msg, `檔案太大（${(blob.size / 1024 / 1024).toFixed(1)}MB），上限是 ${inputLimit / 1024 / 1024}MB`, 'error');
    return;
  }
  let bytes;
  if (convert) {
    setMessage(msg, '轉換成 GIF 中…');
    try {
      bytes = await convertToGif(blob, type, (text) => { if (seq === pickSeq) setMessage(msg, text); });
    } catch (e) {
      if (seq === pickSeq) setMessage(msg, `轉換失敗：${e.message}`, 'error');
      return;
    }
    type = 'image/gif';
    name = name.replace(/\.[a-z0-9]+$/i, '') + '.gif';
  } else {
    bytes = new Uint8Array(await blob.arrayBuffer());
  }
  if (seq !== pickSeq) return; // another file was picked meanwhile
  const previewUrl = URL.createObjectURL(new Blob([bytes], { type }));
  candidate = { bytes, type, name, source, previewUrl };
  const preview = $('#upload-preview');
  preview.replaceChildren(el('img', { src: previewUrl, alt: '預覽' }));
  preview.hidden = false;
  if (convert) setMessage(msg, `已轉成 GIF（${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB），確認預覽沒問題就可以上傳。`, 'ok');
  else msg.hidden = true;
  $('#upload-tags-wrap').hidden = false;
  /** @type {HTMLButtonElement} */ ($('#upload-submit')).disabled = false;
  uploadTags.focus();
}

function guessType(/** @type {string} */ name) {
  const ext = (/\.([a-z0-9]+)(?:$|\?)/i.exec(name)?.[1] || '').toLowerCase();
  return ({ gif: 'image/gif', webp: 'image/webp', png: 'image/png', apng: 'image/apng', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' })[ext] || '';
}

const fileInput = /** @type {HTMLInputElement} */ ($('#file-input'));
fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) setCandidate(f, f.name); });

const drop = $('#drop-zone');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer?.files?.[0];
  if (f) { setCandidate(f, f.name); return; }
  const url = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
  if (url) { setUploadMode('url'); /** @type {HTMLInputElement} */ ($('#url-input')).value = url; fetchFromUrl(); }
});

uploadDialog.addEventListener('paste', (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  if (target.matches('input')) return;
  const f = [...(e.clipboardData?.files || [])][0];
  if (f) { e.preventDefault(); setCandidate(f, f.name || 'pasted'); }
});

async function fetchFromUrl() {
  const input = /** @type {HTMLInputElement} */ ($('#url-input'));
  const msg = $('#upload-message');
  let url;
  try { url = resolveSourceUrl(input.value); } catch (e) { setMessage(msg, e.message, 'error'); return; }
  const btn = /** @type {HTMLButtonElement} */ ($('#url-fetch'));
  btn.disabled = true;
  setMessage(msg, '下載中…');
  try {
    let res;
    try {
      // Ask for GIF first: CDNs such as Giphy may otherwise negotiate WebP.
      res = await fetch(url, { mode: 'cors', credentials: 'omit', headers: { Accept: 'image/gif,image/*;q=0.8,video/*;q=0.7,*/*;q=0.5' } });
    } catch {
      setMessage(msg, '這個網站不允許直接抓取，請先下載檔案，再用「本機檔案」上傳。', 'error');
      return;
    }
    if (!res.ok) { setMessage(msg, `下載失敗（${res.status}），請確認網址是圖片本身。`, 'error'); return; }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    const blob = await res.blob();
    const typed = type && type !== blob.type ? new Blob([blob], { type }) : blob;
    if (/^text\//.test(typed.type)) { setMessage(msg, '這個網址是網頁不是圖片。請在圖上按右鍵 →「複製圖片網址」再貼一次。', 'error'); return; }
    await setCandidate(typed, new URL(url).pathname, url);
  } finally {
    btn.disabled = false;
  }
}
$('#url-fetch').addEventListener('click', fetchFromUrl);
$('#url-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fetchFromUrl(); } });

$('#upload-submit').addEventListener('click', async () => {
  if (!candidate) return;
  const btn = /** @type {HTMLButtonElement} */ ($('#upload-submit'));
  const msg = $('#upload-message');
  btn.disabled = true;
  setMessage(msg, '上傳中…');
  const c = candidate;
  try {
    const { status, entry } = await library.addGif({ bytes: c.bytes, type: c.type, name: c.name, tags: uploadTags.get(), source: c.source });
    if (status === 'duplicate') {
      const tags = uploadTags.get();
      const addBtn = el('button', {
        type: 'button',
        class: 'btn small',
        onclick: async () => {
          addBtn.setAttribute('disabled', '');
          try {
            await library.addTags(entry.id, tags);
            render();
            clearCandidate();
            setMessage(msg, '已把 tag 加到既有那張。可以接著選下一張。', 'ok');
          } catch (e) { reportError(e, msg); }
        },
      }, '把這些 tag 加到既有那張');
      setMessage(msg, `這張已經有了（目前的 tag：${entry.tags.join('、') || '無'}）。`, '', ...(tags.length ? [el('br'), addBtn] : []));
      btn.disabled = false;
      return;
    }
    pending.set(entry.id, { url: URL.createObjectURL(new Blob([c.bytes], { type: c.type })), since: Date.now() });
    render();
    startPublishPoll();
    // Stay open for the next one; tags are kept since batches often share them.
    clearCandidate();
    setMessage(msg, '已上傳！可以接著選下一張（tag 會保留，不需要的可以按 × 移除）。其他電腦約 1 到 2 分鐘後看得到。', 'ok');
  } catch (e) {
    btn.disabled = false;
    reportError(e, msg);
  }
});

// Edit
const editDialog = /** @type {HTMLDialogElement} */ ($('#edit-dialog'));
const editTags = createTagEditor($('#edit-tags'), allTags);
let editingId = '';

function openEdit(/** @type {string} */ id) {
  const g = library.get(id);
  if (!g) return;
  editingId = id;
  $('#edit-preview').replaceChildren(mediaFor(g, true));
  editTags.set(g.tags);
  $('#edit-message').hidden = true;
  editDialog.showModal();
}

$('#edit-save').addEventListener('click', async () => {
  const btn = /** @type {HTMLButtonElement} */ ($('#edit-save'));
  btn.disabled = true;
  try {
    await library.updateTags(editingId, editTags.get());
    editDialog.close();
    render();
    toast('已儲存');
  } catch (e) {
    reportError(e, $('#edit-message'));
  } finally {
    btn.disabled = false;
  }
});

$('#edit-delete').addEventListener('click', async () => {
  if (!confirm('確定要刪除這張嗎？')) return;
  const btn = /** @type {HTMLButtonElement} */ ($('#edit-delete'));
  btn.disabled = true;
  try {
    await library.deleteGif(editingId);
    editDialog.close();
    render();
    toast('已刪除');
  } catch (e) {
    reportError(e, $('#edit-message'));
    render(); // the list entry may already be gone even if the file delete failed
  } finally {
    btn.disabled = false;
  }
});

// Tag search
$('#tag-search').addEventListener('input', (e) => {
  tagQuery = /** @type {HTMLInputElement} */ (e.target).value;
  renderTagBar();
});

load();
