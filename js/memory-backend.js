// @ts-check
// In-memory RepoBackend, used by tests. Mirrors the GitHub backend's contract:
// writes carry the sha the caller last read; a mismatch throws ConflictError.
import { ConflictError } from './repo-backend.js';

let shaCounter = 0;
const nextSha = () => `sha${++shaCounter}`;

/**
 * @param {Record<string, string | Uint8Array>} [initialFiles]
 * @returns {import('./repo-backend.js').RepoBackend & {
 *   files: Map<string, { bytes: Uint8Array, sha: string }>,
 *   commits: string[],
 *   beforeWrite: ((path: string) => void | Promise<void>) | null,
 * }}
 */
export function createMemoryBackend(initialFiles = {}) {
  const files = new Map();
  for (const [path, content] of Object.entries(initialFiles)) {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    files.set(path, { bytes, sha: nextSha() });
  }
  const backend = {
    files,
    commits: [],
    beforeWrite: null,
    canWrite: true,

    async readText(path) {
      const f = files.get(path);
      return f ? { text: new TextDecoder().decode(f.bytes), sha: f.sha } : null;
    },

    async getSha(path) {
      return files.get(path)?.sha ?? null;
    },

    async writeFile(path, bytes, { message, sha }) {
      if (backend.beforeWrite) await backend.beforeWrite(path);
      const current = files.get(path);
      if ((current?.sha ?? null) !== (sha ?? null)) throw new ConflictError(path);
      const entry = { bytes, sha: nextSha() };
      files.set(path, entry);
      backend.commits.push(message);
      return { sha: entry.sha };
    },

    async deleteFile(path, { message, sha }) {
      if (backend.beforeWrite) await backend.beforeWrite(path);
      const current = files.get(path);
      if (!current || current.sha !== sha) throw new ConflictError(path);
      files.delete(path);
      backend.commits.push(message);
    },
  };
  return backend;
}
