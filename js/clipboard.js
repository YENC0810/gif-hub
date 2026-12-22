// @ts-check
// Browsers only let pages write PNG images to the clipboard, which loses the
// animation, and HTML pointing at the GIF's URL also pastes as a still image
// in Teams. What works in Teams: HTML whose <img> carries the GIF bytes inline
// as a data: URI.

/** @param {string} s */
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Downloads the first source that responds OK. @param {string[]} sources */
async function fetchFirst(sources) {
  let last;
  for (const src of sources) {
    try {
      const res = await fetch(src);
      if (res.ok) return await res.blob();
      last = new Error(`download failed ${res.status}`);
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error('no source');
}

/** @param {Blob} blob @returns {Promise<string>} */
function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob.type ? blob : new Blob([blob], { type: 'image/gif' }));
  });
}

/**
 * Copies HTML whose <img> carries the GIF bytes inline. The blob is handed to
 * the clipboard as a promise so the copy keeps the click's user gesture while
 * the file downloads.
 * @param {string[]} sources URLs to try in order
 */
export async function copyGifInline(sources) {
  const html = fetchFirst(sources)
    .then(toDataUrl)
    .then((dataUrl) => new Blob([`<img src="${escapeAttr(dataUrl)}" alt="gif">`], { type: 'text/html' }));
  await navigator.clipboard.write([new ClipboardItem({ 'text/html': html })]);
}

/** @param {string} text */
export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}
