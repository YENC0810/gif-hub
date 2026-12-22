// @ts-check
// The RepoBackend contract that Library talks to. Implementations:
// GitHub Contents API (owner, with token), Pages (read-only, visitors),
// and in-memory (tests).

/**
 * @typedef {object} RepoBackend
 * @property {boolean} canWrite
 * @property {(path: string) => Promise<{ text: string, sha: string | null } | null>} readText
 * @property {(path: string) => Promise<string | null>} getSha
 * @property {(changes: FileChange[], opts: { message: string, expect: { path: string, sha: string | null } }) => Promise<void>} commit
 *   Applies all changes as ONE commit. `expect` is an optimistic lock: if the
 *   file at expect.path no longer has expect.sha (null = must not exist), it
 *   throws ConflictError and changes nothing.
 *
 * @typedef {{ path: string, bytes: Uint8Array | null }} FileChange  bytes null = delete
 */

export class ConflictError extends Error {
  /** @param {string} path */
  constructor(path) {
    super(`檔案已經被其他地方修改：${path}`);
    this.name = 'ConflictError';
    this.path = path;
  }
}

/** Thrown when the backend rejects credentials (expired / missing permission). */
export class AuthError extends Error {
  /** @param {string} [message] */
  constructor(message = 'token 無效或已過期，請到設定頁更新 token') {
    super(message);
    this.name = 'AuthError';
  }
}

/** Read-only backend for visitors: reads files straight from the Pages site. */
/** @param {string} baseUrl */
export function createPagesBackend(baseUrl) {
  /** @type {RepoBackend} */
  const backend = {
    canWrite: false,
    async readText(path) {
      const url = new URL(path, baseUrl);
      url.searchParams.set('t', String(Date.now()));
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`讀取失敗（${res.status}）：${path}`);
      return { text: await res.text(), sha: null };
    },
    async getSha() {
      return null;
    },
    async commit() {
      throw new AuthError('需要先在設定頁貼上 token');
    },
  };
  return backend;
}
