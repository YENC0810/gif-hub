// @ts-check
// Browsers only let pages write PNG images to the clipboard, which would lose
// the animation. Instead we copy HTML pointing at the GIF plus the plain URL,
// and let the paste target (Teams) fetch the original file.

/** @param {string} s */
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** @param {string} url @param {boolean} isVideo */
export async function copyGif(url, isVideo) {
  if (isVideo || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    await copyText(url);
    return;
  }
  const html = `<img src="${escapeAttr(url)}" alt="gif">`;
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([url], { type: 'text/plain' }),
    }),
  ]);
}

/**
 * Copies HTML whose <img> carries the GIF bytes inline (data: URI), so the
 * paste target gets the original animated file without fetching anything.
 * The blob is passed as a promise so the copy keeps the click's user gesture
 * while the file downloads.
 * @param {string} url
 */
export async function copyGifInline(url) {
  const html = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download failed ${res.status}`);
    const blob = await res.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob.type ? blob : new Blob([blob], { type: 'image/gif' }));
    });
    return new Blob([`<img src="${escapeAttr(dataUrl)}" alt="gif">`], { type: 'text/html' });
  })();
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
