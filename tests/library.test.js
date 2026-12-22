// @ts-check
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createLibrary, normalizeTags, resolveSourceUrl, SourceUrlError, MANIFEST_PATH } from '../js/library.js';
import { createMemoryBackend } from '../js/memory-backend.js';

/** @param {object[]} gifs */
const manifestOf = (gifs) => JSON.stringify({ version: 1, gifs });
const entry = (id, tags, addedAt, type = 'image/gif') => ({ id, file: `gifs/${id}.gif`, type, tags, addedAt });

/** @param {string} text */
const bytesOf = (text) => new TextEncoder().encode(text);

function setup(gifs = []) {
  const backend = createMemoryBackend({ [MANIFEST_PATH]: manifestOf(gifs) });
  let clock = 0;
  const library = createLibrary({
    backend,
    now: () => new Date(Date.UTC(2026, 11, 22, 0, 0, clock++)).toISOString(),
  });
  return { backend, library };
}

/**
 * Simulates another browser committing a manifest change right before our
 * next commit lands, so our commit sees a stale manifest version.
 * @param {ReturnType<typeof createMemoryBackend>} backend
 * @param {(m: any) => void} edit
 */
function injectConcurrentEdit(backend, edit) {
  backend.beforeCommit = async () => {
    backend.beforeCommit = null;
    const cur = await backend.readText(MANIFEST_PATH);
    const m = JSON.parse(cur.text);
    edit(m);
    await backend.commit([{ path: MANIFEST_PATH, bytes: bytesOf(JSON.stringify(m)) }], { message: 'other browser', expect: { path: MANIFEST_PATH, sha: cur.sha } });
  };
}

/** @param {ReturnType<typeof createMemoryBackend>} backend */
async function storedManifest(backend) {
  const r = await backend.readText(MANIFEST_PATH);
  return JSON.parse(r.text);
}

describe('listing', () => {
  test('lists newest first', async () => {
    const { library } = setup([
      entry('a', [], '2026-01-01T00:00:00Z'),
      entry('c', [], '2026-03-01T00:00:00Z'),
      entry('b', [], '2026-02-01T00:00:00Z'),
    ]);
    await library.load();
    assert.deepEqual(library.list().map((g) => g.id), ['c', 'b', 'a']);
  });

  test('missing manifest means an empty library', async () => {
    const library = createLibrary({ backend: createMemoryBackend() });
    await library.load();
    assert.deepEqual(library.list(), []);
    assert.deepEqual(library.tagCounts(), []);
  });
});

describe('tag filtering', () => {
  const gifs = [
    entry('cat', ['貓', '可愛'], '2026-01-03T00:00:00Z'),
    entry('angry', ['生氣', '貓'], '2026-01-02T00:00:00Z'),
    entry('work', ['上班'], '2026-01-01T00:00:00Z'),
  ];

  test('no selected tags shows everything', async () => {
    const { library } = setup(gifs);
    await library.load();
    assert.equal(library.filterByTags([]).length, 3);
  });

  test('multiple tags match any (OR)', async () => {
    const { library } = setup(gifs);
    await library.load();
    assert.deepEqual(library.filterByTags(['可愛', '上班']).map((g) => g.id), ['cat', 'work']);
  });

  test('tag counts sorted by count desc, then name', async () => {
    const { library } = setup(gifs);
    await library.load();
    assert.deepEqual(library.tagCounts(), [
      { tag: '貓', count: 2 },
      { tag: '上班', count: 1 },
      { tag: '可愛', count: 1 },
      { tag: '生氣', count: 1 },
    ]);
  });

  test('searchTags narrows by substring, case-insensitive', async () => {
    const { library } = setup([entry('x', ['Cat', 'dog'], '2026-01-01T00:00:00Z')]);
    await library.load();
    assert.deepEqual(library.searchTags('cA').map((t) => t.tag), ['Cat']);
    assert.equal(library.searchTags('  ').length, 2);
  });
});

describe('normalizeTags', () => {
  test('trims, drops empty and duplicates, keeps order', () => {
    assert.deepEqual(normalizeTags([' 貓 ', '', '貓', '上班', '#上班']), ['貓', '上班']);
  });
});

describe('adding', () => {
  test('stores file under its content hash and records the entry', async () => {
    const { backend, library } = setup();
    await library.load();
    const result = await library.addGif({ bytes: bytesOf('GIF89a-one'), type: 'image/gif', tags: [' 貓 ', '貓', '可愛'] });
    assert.equal(result.status, 'added');
    assert.match(result.entry.id, /^[0-9a-f]{64}$/);
    assert.equal(result.entry.file, `gifs/${result.entry.id}.gif`);
    assert.deepEqual(result.entry.tags, ['貓', '可愛']);
    assert.ok(backend.files.has(result.entry.file));
    const m = await storedManifest(backend);
    assert.deepEqual(m.gifs.map((g) => g.id), [result.entry.id]);
    assert.equal(library.list()[0].id, result.entry.id);
  });

  test('extension follows the MIME type', async () => {
    const { library } = setup();
    await library.load();
    const r = await library.addGif({ bytes: bytesOf('mp4'), type: 'video/mp4', tags: [] });
    assert.match(r.entry.file, /\.mp4$/);
  });

  test('records the source URL when given', async () => {
    const { library } = setup();
    await library.load();
    const r = await library.addGif({ bytes: bytesOf('x'), type: 'image/gif', tags: [], source: 'https://i.giphy.com/abc.gif' });
    assert.equal(r.entry.source, 'https://i.giphy.com/abc.gif');
  });

  test('same content twice is reported as duplicate, nothing rewritten', async () => {
    const { backend, library } = setup();
    await library.load();
    const first = await library.addGif({ bytes: bytesOf('same'), type: 'image/gif', tags: ['a'] });
    const commits = backend.commits.length;
    const second = await library.addGif({ bytes: bytesOf('same'), type: 'image/gif', tags: ['b'] });
    assert.equal(second.status, 'duplicate');
    assert.equal(second.entry.id, first.entry.id);
    assert.deepEqual(second.entry.tags, ['a']);
    assert.equal(backend.commits.length, commits);
  });

  test('rejects files over 15MB', async () => {
    const { backend, library } = setup();
    await library.load();
    await assert.rejects(
      library.addGif({ bytes: new Uint8Array(15 * 1024 * 1024 + 1), type: 'image/gif', tags: [] }),
      /15MB/,
    );
    assert.equal(backend.commits.length, 0);
  });

  test('rejects non-image, non-video types', async () => {
    const { library } = setup();
    await library.load();
    await assert.rejects(library.addGif({ bytes: bytesOf('x'), type: 'text/html', tags: [] }), /格式/);
  });

  test('an upload is one commit holding both the file and the manifest', async () => {
    const { backend, library } = setup();
    await library.load();
    const r = await library.addGif({ bytes: bytesOf('one-commit'), type: 'image/gif', tags: ['a'] });
    assert.equal(backend.commits.length, 1);
    assert.deepEqual(backend.commits[0].paths.sort(), [MANIFEST_PATH, r.entry.file].sort());
    assert.match(backend.commits[0].message, /^Add gif/);
  });

  test('manifest conflict re-reads and re-applies without losing the other change', async () => {
    const { backend, library } = setup([entry('old', ['舊'], '2026-01-01T00:00:00Z')]);
    await library.load();
    injectConcurrentEdit(backend, (m) => m.gifs.push(entry('other', ['別台'], '2026-01-02T00:00:00Z')));
    const r = await library.addGif({ bytes: bytesOf('mine'), type: 'image/gif', tags: [] });
    const ids = (await storedManifest(backend)).gifs.map((g) => g.id).sort();
    assert.deepEqual(ids, ['old', 'other', r.entry.id].sort());
    assert.equal(library.list().length, 3);
    assert.ok(backend.files.has(r.entry.file));
  });
});

describe('editing and deleting', () => {
  test('updateTags replaces tags (normalized) and commits', async () => {
    const { backend, library } = setup([entry('a', ['貓'], '2026-01-01T00:00:00Z')]);
    await library.load();
    const before = backend.commits.length;
    const e = await library.updateTags('a', ['生氣', ' 生氣 ', '上班']);
    assert.deepEqual(e.tags, ['生氣', '上班']);
    assert.deepEqual((await storedManifest(backend)).gifs[0].tags, ['生氣', '上班']);
    assert.equal(backend.commits.length, before + 1);
    assert.match(backend.commits.at(-1).message, /tag/i);
  });

  test('addTags merges into existing tags (used for duplicates)', async () => {
    const { library } = setup([entry('a', ['貓'], '2026-01-01T00:00:00Z')]);
    await library.load();
    const e = await library.addTags('a', ['貓', '新']);
    assert.deepEqual(e.tags, ['貓', '新']);
  });

  test('deleteGif removes entry and file; empty tags disappear', async () => {
    const { backend, library } = setup([
      entry('a', ['只有我'], '2026-01-01T00:00:00Z'),
      entry('b', ['貓'], '2026-01-02T00:00:00Z'),
    ]);
    backend.files.set('gifs/a.gif', { bytes: bytesOf('a'), sha: 'fa' });
    await library.load();
    await library.deleteGif('a');
    assert.equal(backend.files.has('gifs/a.gif'), false);
    assert.deepEqual((await storedManifest(backend)).gifs.map((g) => g.id), ['b']);
    assert.deepEqual(library.tagCounts().map((t) => t.tag), ['貓']);
    assert.equal(backend.commits.length, 1);
    assert.deepEqual(backend.commits[0].paths.sort(), [MANIFEST_PATH, 'gifs/a.gif'].sort());
    assert.match(backend.commits[0].message, /delete/i);
  });

  test('deleting an unknown id fails', async () => {
    const { library } = setup();
    await library.load();
    await assert.rejects(library.deleteGif('nope'), /找不到/);
  });

  test('tag edit survives a concurrent manifest change', async () => {
    const { backend, library } = setup([entry('a', ['貓'], '2026-01-01T00:00:00Z')]);
    await library.load();
    injectConcurrentEdit(backend, (m) => m.gifs.push(entry('z', ['別台'], '2026-01-05T00:00:00Z')));
    await library.updateTags('a', ['新']);
    const m = await storedManifest(backend);
    assert.deepEqual(m.gifs.map((g) => g.id).sort(), ['a', 'z']);
    assert.deepEqual(m.gifs.find((g) => g.id === 'a').tags, ['新']);
  });
});

describe('replaceMedia (convert to GIF)', () => {
  test('swaps the file in one commit, keeping tags, date and source', async () => {
    const old = { ...entry('vid', ['貓'], '2026-01-01T00:00:00Z', 'video/mp4'), file: 'gifs/vid.mp4', source: 'https://x/y.mp4' };
    const { backend, library } = setup([old]);
    backend.files.set('gifs/vid.mp4', { bytes: bytesOf('mp4'), sha: 'fv' });
    await library.load();
    const e = await library.replaceMedia('vid', { bytes: bytesOf('GIF89a-converted'), type: 'image/gif' });
    assert.match(e.id, /^[0-9a-f]{64}$/);
    assert.equal(e.file, `gifs/${e.id}.gif`);
    assert.equal(e.type, 'image/gif');
    assert.deepEqual(e.tags, ['貓']);
    assert.equal(e.addedAt, '2026-01-01T00:00:00Z');
    assert.equal(e.source, 'https://x/y.mp4');
    assert.equal(backend.files.has('gifs/vid.mp4'), false);
    assert.ok(backend.files.has(e.file));
    assert.equal(backend.commits.length, 1);
    assert.deepEqual((await storedManifest(backend)).gifs.map((g) => g.id), [e.id]);
    assert.equal(library.get('vid'), null);
  });

  test('if the GIF already exists, merges tags into it and drops the video', async () => {
    const { backend, library } = setup([entry('vid', ['影片'], '2026-01-01T00:00:00Z', 'video/mp4')]);
    await library.load();
    const existing = await library.addGif({ bytes: bytesOf('GIF89a-same'), type: 'image/gif', tags: ['動圖'] });
    const e = await library.replaceMedia('vid', { bytes: bytesOf('GIF89a-same'), type: 'image/gif' });
    assert.equal(e.id, existing.entry.id);
    assert.deepEqual(e.tags, ['動圖', '影片']);
    assert.deepEqual((await storedManifest(backend)).gifs.map((g) => g.id), [existing.entry.id]);
  });

  test('rejects a converted file over 15MB', async () => {
    const { library } = setup([entry('vid', [], '2026-01-01T00:00:00Z', 'video/mp4')]);
    await library.load();
    await assert.rejects(library.replaceMedia('vid', { bytes: new Uint8Array(15 * 1024 * 1024 + 1), type: 'image/gif' }), /15MB/);
  });
});

describe('resolveSourceUrl', () => {
  test('giphy share URL becomes the direct GIF URL', () => {
    assert.equal(resolveSourceUrl('https://giphy.com/gifs/cat-funny-l0MYt5jPR6QX5pnqM'), 'https://i.giphy.com/l0MYt5jPR6QX5pnqM.gif');
    assert.equal(resolveSourceUrl('https://giphy.com/gifs/l0MYt5jPR6QX5pnqM'), 'https://i.giphy.com/l0MYt5jPR6QX5pnqM.gif');
    assert.equal(resolveSourceUrl('https://giphy.com/embed/l0MYt5jPR6QX5pnqM'), 'https://i.giphy.com/l0MYt5jPR6QX5pnqM.gif');
    assert.equal(resolveSourceUrl('https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif'), 'https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif');
  });

  test('tenor share page is rejected with guidance', () => {
    assert.throws(() => resolveSourceUrl('https://tenor.com/view/cat-gif-12345'), (e) => e instanceof SourceUrlError && /media\.tenor\.com/.test(e.message));
    assert.throws(() => resolveSourceUrl('https://tenor.com/zh-TW/view/cat-gif-12345'), SourceUrlError);
  });

  test('tenor media URL and other direct URLs pass through', () => {
    const t = 'https://media1.tenor.com/m/abcAAAAC/cat.gif';
    assert.equal(resolveSourceUrl(t), t);
    assert.equal(resolveSourceUrl(' https://example.com/a.gif '), 'https://example.com/a.gif');
  });

  test('not a URL is rejected', () => {
    assert.throws(() => resolveSourceUrl('hello'), SourceUrlError);
    assert.throws(() => resolveSourceUrl('ftp://x/a.gif'), SourceUrlError);
  });
});
