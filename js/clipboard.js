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
