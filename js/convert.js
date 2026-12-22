// @ts-check
// Converts videos and animated WebP/AVIF to GIF in the browser, because Teams
// only pastes GIFs as moving images. Frames come from a <video> element
// (seeking frame by frame) or from ImageDecoder; gifenc encodes them.
import { GIFEncoder, quantize, applyPalette } from './vendor/gifenc.js';
import { MAX_BYTES } from './library.js';

const CONVERTIBLE_IMAGES = ['image/webp', 'image/avif', 'image/apng'];
const MAX_SECONDS = 30;
// Tried in order until the GIF fits under the size limit.
const ATTEMPTS = [
  { maxWidth: 480, fps: 12 },
  { maxWidth: 360, fps: 10 },
  { maxWidth: 280, fps: 8 },
  { maxWidth: 220, fps: 6 },
];

/** A frame couldn't be read (decode error); the encoder stops there. */
class EndOfFrames extends Error {}

/** @param {string} type */
export function needsConversion(type) {
  return type.startsWith('video/') || CONVERTIBLE_IMAGES.includes(type);
}

/** @typedef {(done: number, total: number) => void} Progress */

/**
 * @param {Blob} blob
 * @param {string} type
 * @param {(text: string) => void} [onStatus]
 * @returns {Promise<Uint8Array>}
 */
export async function convertToGif(blob, type, onStatus = () => {}) {
  const source = type.startsWith('video/') ? await openVideo(blob) : await openAnimatedImage(blob, type);
  try {
    let last;
    for (const [i, attempt] of ATTEMPTS.entries()) {
      const label = i === 0 ? '轉換成 GIF 中' : '檔案太大，縮小後重新轉換中';
      const bytes = await encode(source, attempt, (done, total) => onStatus(`${label}… ${Math.round((done / total) * 100)}%`));
      if (bytes.byteLength <= MAX_BYTES) return bytes;
      last = bytes;
    }
    throw new Error(`轉換後還是太大（${(last.byteLength / 1024 / 1024).toFixed(1)}MB），請換一個比較短的檔案`);
  } finally {
    source.close();
  }
}

/**
 * @typedef {object} FrameSource
 * @property {number} width
 * @property {number} height
 * @property {(fps: number) => number[]} times   frame start times in ms
 * @property {(index: number, timeMs: number, ctx: CanvasRenderingContext2D, w: number, h: number) => Promise<number>} draw
 *   draws the frame and returns its display duration in ms
 * @property {() => void} close
 */

/**
 * Lets the page repaint between frames. MessageChannel, unlike setTimeout, is
 * not throttled to ~1/s when the tab is in the background, so a long batch
 * keeps going while the user is in another tab.
 */
function yieldToPage() {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve(undefined);
    ch.port2.postMessage(0);
  });
}

/** @param {FrameSource} src @param {{ maxWidth: number, fps: number }} opts @param {Progress} progress */
async function encode(src, { maxWidth, fps }, progress) {
  const scale = Math.min(1, maxWidth / src.width);
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  const times = src.times(fps);
  const gif = GIFEncoder();
  for (let i = 0; i < times.length; i++) {
    ctx.clearRect(0, 0, w, h);
    let delay;
    try {
      delay = await src.draw(i, times[i], ctx, w, h);
    } catch (e) {
      // Part of the file can't be decoded: keep the frames we have.
      if (e instanceof EndOfFrames && i > 0) break;
      if (e instanceof EndOfFrames) throw new Error('這個影片無法解碼，請換一個檔案');
      throw e;
    }
    const { data } = ctx.getImageData(0, 0, w, h);
    const palette = quantize(data, 256);
    gif.writeFrame(applyPalette(data, palette), w, h, { palette, delay: Math.max(20, Math.round(delay)) });
    progress(i + 1, times.length);
    if (i % 4 === 3) await yieldToPage();
  }
  gif.finish();
  return gif.bytes();
}

/** @param {Blob} blob @returns {Promise<FrameSource>} */
async function openVideo(blob) {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  await new Promise((resolve, reject) => {
    video.addEventListener('loadeddata', resolve, { once: true });
    video.addEventListener('error', () => reject(new Error('這個影片無法讀取，可能是瀏覽器不支援的編碼')), { once: true });
  });
  const duration = Math.min(Number.isFinite(video.duration) ? video.duration : 0, MAX_SECONDS);
  if (!duration || !video.videoWidth) {
    URL.revokeObjectURL(url);
    throw new Error('讀不到影片長度或尺寸');
  }
  /** Resolves true when the frame is ready, false on a decode error or timeout. */
  const seek = (/** @type {number} */ t) => new Promise((resolve) => {
    const done = (/** @type {boolean} */ ok) => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve(ok);
    };
    const onSeeked = () => done(!video.error);
    const onError = () => done(false);
    const timer = setTimeout(() => done(false), 5000);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = t;
  });
  let step = 0;
  return {
    width: video.videoWidth,
    height: video.videoHeight,
    times(fps) {
      step = 1000 / fps;
      const n = Math.max(1, Math.floor((duration * 1000) / step));
      return Array.from({ length: n }, (_, i) => i * step);
    },
    async draw(_i, t, ctx, w, h) {
      // Seek slightly into the frame so rounding never lands on the previous one.
      if (video.error || !(await seek(Math.min(t / 1000 + 0.001, Math.max(0, video.duration - 0.001))))) {
        throw new EndOfFrames();
      }
      ctx.drawImage(video, 0, 0, w, h);
      return step;
    },
    close() {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    },
  };
}

/** @param {Blob} blob @param {string} type @returns {Promise<FrameSource>} */
async function openAnimatedImage(blob, type) {
  if (typeof ImageDecoder === 'undefined') throw new Error('這個瀏覽器不支援轉換這個格式，請用 Chrome 或 Edge');
  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type });
  await decoder.tracks.ready;
  const count = decoder.tracks.selectedTrack?.frameCount || 1;
  const first = (await decoder.decode({ frameIndex: 0 })).image;
  const width = first.displayWidth;
  const height = first.displayHeight;
  first.close();
  return {
    width,
    height,
    times: () => Array.from({ length: count }, (_, i) => i),
    async draw(i, _t, ctx, w, h) {
      const { image } = await decoder.decode({ frameIndex: i });
      ctx.drawImage(image, 0, 0, w, h);
      const ms = image.duration ? image.duration / 1000 : 100; // duration is in microseconds
      image.close();
      return ms;
    },
    close: () => decoder.close(),
  };
}
