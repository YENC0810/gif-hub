// @ts-check
// In-memory RepoBackend, used by tests. Mirrors the GitHub backend's contract:
// each commit is atomic and guarded by the expected sha of one file.
import { ConflictError } from './repo-backend.js';

let shaCounter = 0;
const nextSha = () => `sha${++shaCounter}`;

/**
 * @param {Record<string, string | Uint8Array>} [initialFiles]
 * @returns {import('./repo-backend.js').RepoBackend & {
 *   files: Map<string, { bytes: Uint8Array, sha: string }>,
 *   commits: { message: string, paths: string[] }[],
 *   beforeCommit: (() => void | Promise<void>) | null,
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
    beforeCommit: null,
    canWrite: true,

    async readText(path) {
      const f = files.get(path);
      return f ? { text: new TextDecoder().decode(f.bytes), sha: f.sha } : null;
    },

    async getSha(path) {
      return files.get(path)?.sha ?? null;
    },

    async commit(changes, { message, expect }) {
      if (backend.beforeCommit) await backend.beforeCommit();
      if ((files.get(expect.path)?.sha ?? null) !== expect.sha) throw new ConflictError(expect.path);
      for (const { path, bytes } of changes) {
        if (bytes) files.set(path, { bytes, sha: nextSha() });
        else files.delete(path);
      }
      backend.commits.push({ message, paths: changes.map((c) => c.path) });
    },
  };
  return backend;
}
