// @ts-check
// Library: the data layer for GIF Library. All reads and writes go through an
// injected RepoBackend, so the same code runs against GitHub, Pages or memory.
import { ConflictError } from './repo-backend.js';

/**
 * @typedef {object} GifEntry
 * @property {string} id       content hash (SHA-256 hex)
 * @property {string} file     repo-relative path
 * @property {string} type     MIME type
 * @property {string[]} tags
 * @property {string} addedAt  ISO 8601
 * @property {string} [source] original URL when uploaded from a URL
 *
 * @typedef {{ version: 1, gifs: GifEntry[] }} Manifest
 */

export const MANIFEST_PATH = 'data/gifs.json';
export const GIF_DIR = 'gifs';
export const MAX_BYTES = 15 * 1024 * 1024;
const MAX_RETRIES = 5;

const EXT_BY_TYPE = {
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/png': 'png',
  'image/apng': 'png',
  'image/avif': 'avif',
  'image/jpeg': 'jpg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

export class SourceUrlError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'SourceUrlError';
  }
}

/** @param {string[]} tags */
export function normalizeTags(tags) {
  const out = [];
  for (const raw of tags) {
    const t = String(raw).trim().replace(/^#+/, '').trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** @param {Uint8Array} bytes */
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** @param {string} type @param {string} [name] */
function extensionFor(type, name) {
  if (EXT_BY_TYPE[type]) return EXT_BY_TYPE[type];
  const m = /\.([a-z0-9]{2,5})$/i.exec(name || '');
  if (m) return m[1].toLowerCase();
  return type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
}

/**
 * Turns whatever the user pasted into a URL the browser can download directly.
 * @param {string} input
 */
export function resolveSourceUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    throw new SourceUrlError('這不是有效的網址');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SourceUrlError('只支援 http 或 https 網址');
  const host = url.hostname.replace(/^www\./, '');

  if (host === 'giphy.com') {
    const m = /^\/(?:gifs|embed|stickers)\/(?:[^/]*-)?([A-Za-z0-9]+)\/?$/.exec(url.pathname);
    if (!m) throw new SourceUrlError('看不懂這個 Giphy 網址，請改貼圖片本身的網址');
    return `https://i.giphy.com/${m[1]}.gif`;
  }
  if (host === 'tenor.com') {
    throw new SourceUrlError('Tenor 的分享網址無法直接抓取。請在 Tenor 的圖上按右鍵 → 複製圖片網址，貼上 media.tenor.com/...gif 開頭的網址');
  }
  return url.href;
}

/**
 * @param {object} opts
 * @param {import('./repo-backend.js').RepoBackend} opts.backend
 * @param {() => string} [opts.now]
 */
export function createLibrary({ backend, now = () => new Date().toISOString() }) {
  /** @type {Manifest} */
  let manifest = { version: 1, gifs: [] };

  async function readManifest() {
    const r = await backend.readText(MANIFEST_PATH);
    if (!r) return { manifest: /** @type {Manifest} */ ({ version: 1, gifs: [] }), sha: null };
    const parsed = JSON.parse(r.text);
    return { manifest: /** @type {Manifest} */ ({ version: 1, gifs: Array.isArray(parsed.gifs) ? parsed.gifs : [] }), sha: r.sha };
  }

  /**
   * Read the latest manifest, apply `change`, write it back; on a version
   * conflict re-read and re-apply. `change` returns the commit message, or
   * null to skip writing.
   * @template T
   * @param {(m: Manifest) => { message: string | null, result: T }} change
   * @returns {Promise<T>}
   */
  async function mutate(change) {
    for (let attempt = 0; ; attempt++) {
      const { manifest: fresh, sha } = await readManifest();
      const { message, result } = change(fresh);
      if (message === null) {
        manifest = fresh;
        return result;
      }
      const bytes = new TextEncoder().encode(JSON.stringify(fresh, null, 2) + '\n');
      try {
        await backend.writeFile(MANIFEST_PATH, bytes, { message, sha });
        manifest = fresh;
        return result;
      } catch (e) {
        if (!(e instanceof ConflictError) || attempt >= MAX_RETRIES) throw e;
      }
    }
  }

  /** @param {Manifest} m @param {string} id */
  const find = (m, id) => m.gifs.find((g) => g.id === id);

  const short = (id) => id.slice(0, 8);

  return {
    async load() {
      manifest = (await readManifest()).manifest;
      return manifest;
    },

    /** Newest first. */
    list() {
      return [...manifest.gifs].sort((a, b) => (a.addedAt < b.addedAt ? 1 : a.addedAt > b.addedAt ? -1 : 0));
    },

    /** Entries having any of the tags (OR); no tags selected = all. @param {string[]} tags */
    filterByTags(tags) {
      const all = this.list();
      if (!tags.length) return all;
      return all.filter((g) => g.tags.some((t) => tags.includes(t)));
    },

    /** @returns {{ tag: string, count: number }[]} by count desc, then name */
    tagCounts() {
      const counts = new Map();
      for (const g of manifest.gifs) for (const t of g.tags) counts.set(t, (counts.get(t) || 0) + 1);
      return [...counts]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hant'));
    },

    /** @param {string} query */
    searchTags(query) {
      const q = query.trim().toLowerCase();
      const all = this.tagCounts();
      return q ? all.filter((t) => t.tag.toLowerCase().includes(q)) : all;
    },

    /** @param {string} id */
    get(id) {
      return find(manifest, id) || null;
    },

    /**
     * @param {{ bytes: Uint8Array, type: string, name?: string, tags: string[], source?: string }} input
     * @returns {Promise<{ status: 'added' | 'duplicate', entry: GifEntry }>}
     */
    async addGif({ bytes, type, name, tags, source }) {
      if (bytes.byteLength > MAX_BYTES) {
        throw new Error(`檔案太大（${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB），上限是 15MB`);
      }
      if (!/^(image|video)\//.test(type || '')) throw new Error(`不支援這個格式（${type || '未知'}），只接受圖片或影片`);

      const id = await sha256Hex(bytes);
      const file = `${GIF_DIR}/${id}.${extensionFor(type, name)}`;

      // File first, then manifest: a failure in between leaves only an orphan
      // file, which the next upload of the same content adopts. A duplicate's
      // file already exists, so it is never rewritten; mutate() reports it.
      if ((await backend.getSha(file)) === null) {
        try {
          await backend.writeFile(file, bytes, { message: `Add file ${short(id)}`, sha: null });
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e; // created meanwhile: fine
        }
      }

      const cleanTags = normalizeTags(tags);
      /** @type {(m: Manifest) => { message: string | null, result: { status: 'added' | 'duplicate', entry: GifEntry } }} */
      const change = (m) => {
        const dup = find(m, id);
        if (dup) return { message: null, result: { status: 'duplicate', entry: dup } };
        /** @type {GifEntry} */
        const entry = { id, file, type, tags: cleanTags, addedAt: now() };
        if (source) entry.source = source;
        m.gifs.push(entry);
        const tagNote = cleanTags.length ? ` [${cleanTags.join(', ')}]` : '';
        return { message: `Add gif ${short(id)}${tagNote}`, result: { status: 'added', entry } };
      };
      return mutate(change);
    },

    /** @param {string} id @param {string[]} tags */
    async updateTags(id, tags) {
      const clean = normalizeTags(tags);
      return mutate((m) => {
        const e = find(m, id);
        if (!e) throw new Error('找不到這張圖，可能已經被刪除');
        e.tags = clean;
        return { message: `Update tags of ${short(id)}: [${clean.join(', ')}]`, result: e };
      });
    },

    /** @param {string} id @param {string[]} tags */
    async addTags(id, tags) {
      return mutate((m) => {
        const e = find(m, id);
        if (!e) throw new Error('找不到這張圖，可能已經被刪除');
        const merged = normalizeTags([...e.tags, ...tags]);
        if (merged.length === e.tags.length) return { message: null, result: e };
        e.tags = merged;
        return { message: `Update tags of ${short(id)}: [${merged.join(', ')}]`, result: e };
      });
    },

    /** Manifest first, then file: a failure in between leaves only an orphan file. @param {string} id */
    async deleteGif(id) {
      const removed = await mutate((m) => {
        const e = find(m, id);
        if (!e) throw new Error('找不到這張圖，可能已經被刪除');
        m.gifs = m.gifs.filter((g) => g.id !== id);
        return { message: `Delete gif ${short(id)} from list`, result: e };
      });
      const sha = await backend.getSha(removed.file);
      if (sha) await backend.deleteFile(removed.file, { message: `Delete file ${short(id)}`, sha });
      return removed;
    },
  };
}
