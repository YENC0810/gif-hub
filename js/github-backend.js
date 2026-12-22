// @ts-check
// RepoBackend over the GitHub Contents API, used when the owner has a token.
import { ConflictError, AuthError } from './repo-backend.js';

const API = 'https://api.github.com';

/** @param {Uint8Array} bytes */
function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

/** @param {string} b64 */
function fromBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * @param {{ owner: string, repo: string, branch: string, token: string }} cfg
 */
export function createGitHubBackend({ owner, repo, branch, token }) {
  const contentsUrl = (path) => `${API}/repos/${owner}/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;

  /** @param {string} url @param {RequestInit} [init] */
  async function call(url, init = {}) {
    let res;
    try {
      res = await fetch(url, {
        ...init,
        cache: 'no-store',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(init.headers || {}),
        },
      });
    } catch {
      throw new Error('連不上 GitHub，請檢查網路');
    }
    if (res.status === 401) throw new AuthError();
    if (res.status === 403) {
      const body = await res.json().catch(() => ({}));
      if (/rate limit/i.test(body.message || '')) throw new Error('GitHub API 次數用完了，請稍後再試');
      throw new AuthError('token 沒有寫入這個 repo 的權限，或已過期，請到設定頁更新 token');
    }
    return res;
  }

  /** @param {Response} res */
  async function errorFrom(res) {
    const body = await res.json().catch(() => ({}));
    return new Error(`GitHub 錯誤（${res.status}）：${body.message || res.statusText}`);
  }

  /** @param {string} path @param {string} [ref] branch or commit sha */
  async function getMeta(path, ref = branch) {
    // The object media type works for files up to 100MB (the default JSON one
    // fails above 1MB); content is then empty and encoding is "none".
    const res = await call(`${contentsUrl(path)}?ref=${encodeURIComponent(ref)}`, {
      headers: { Accept: 'application/vnd.github.object+json' },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await errorFrom(res);
    return res.json();
  }

  /** @type {import('./repo-backend.js').RepoBackend} */
  const backend = {
    canWrite: true,

    async readText(path) {
      const meta = await getMeta(path);
      if (!meta) return null;
      let bytes;
      if (meta.encoding === 'base64' && meta.content) {
        bytes = fromBase64(meta.content);
      } else {
        // Files over 1MB come without inline content; fetch the blob.
        const res = await call(`${API}/repos/${owner}/${repo}/git/blobs/${meta.sha}`);
        if (!res.ok) throw await errorFrom(res);
        bytes = fromBase64((await res.json()).content);
      }
      return { text: new TextDecoder().decode(bytes), sha: meta.sha };
    },

    async getSha(path) {
      const meta = await getMeta(path);
      return meta ? meta.sha : null;
    },

    async commit(changes, { message, expect }) {
      const repoUrl = `${API}/repos/${owner}/${repo}`;
      /** @param {string} path @param {RequestInit} [init] */
      const json = async (path, init) => {
        const res = await call(`${repoUrl}${path}`, init && { ...init, headers: { 'Content-Type': 'application/json' } });
        if (!res.ok) throw await errorFrom(res);
        return res.json();
      };
      const post = (/** @type {string} */ path, /** @type {object} */ body) => json(path, { method: 'POST', body: JSON.stringify(body) });

      // 1. Pin the branch head and check the lock file against that exact commit.
      const head = (await json(`/git/ref/heads/${encodeURIComponent(branch)}`)).object.sha;
      const current = await getMeta(expect.path, head);
      if ((current?.sha ?? null) !== expect.sha) throw new ConflictError(expect.path);

      // 2. Blobs for new contents, then one tree and one commit on top of head.
      const baseTree = (await json(`/git/commits/${head}`)).tree.sha;
      const tree = [];
      for (const { path, bytes } of changes) {
        const sha = bytes ? (await post('/git/blobs', { content: toBase64(bytes), encoding: 'base64' })).sha : null;
        tree.push({ path, mode: '100644', type: 'blob', sha });
      }
      const newTree = (await post('/git/trees', { base_tree: baseTree, tree })).sha;
      const commit = (await post('/git/commits', { message, tree: newTree, parents: [head] })).sha;

      // 3. Move the branch only if nobody else moved it meanwhile (no force).
      const res = await call(`${repoUrl}/git/refs/heads/${encodeURIComponent(branch)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: commit, force: false }),
      });
      if (res.status === 422 || res.status === 409) throw new ConflictError(expect.path);
      if (!res.ok) throw await errorFrom(res);
    },
  };
  return backend;
}

/**
 * Checks that the token can write this repo's contents. Creating a git blob
 * needs Contents write access but adds no commit (an unreferenced blob is
 * garbage-collected), so it is a harmless write probe.
 * @param {{ owner: string, repo: string, token: string }} cfg
 * @returns {Promise<{ ok: true, login: string } | { ok: false, message: string }>}
 */
export async function verifyToken({ owner, repo, token }) {
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' };
  try {
    const user = await fetch(`${API}/user`, { headers, cache: 'no-store' });
    if (user.status === 401) return { ok: false, message: 'token 無效或已過期' };
    const login = user.ok ? (await user.json()).login : '';
    const r = await fetch(`${API}/repos/${owner}/${repo}/git/blobs`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '', encoding: 'utf-8' }),
      cache: 'no-store',
    });
    if (r.status === 401) return { ok: false, message: 'token 無效或已過期' };
    if (r.status === 403 || r.status === 404) return { ok: false, message: `這個 token 沒有 ${owner}/${repo} 的 Contents 寫入權限` };
    if (!r.ok) return { ok: false, message: `GitHub 回應 ${r.status}` };
    return { ok: true, login };
  } catch {
    return { ok: false, message: '連不上 GitHub，請檢查網路' };
  }
}
