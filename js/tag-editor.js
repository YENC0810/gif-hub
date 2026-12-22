// @ts-check
// Tag picker: selected tags as removable chips, a text box (Enter or comma
// adds), and clickable suggestions from existing tags that filter as you type.
import { normalizeTags } from './library.js';

/**
 * @param {HTMLElement} root
 * @param {() => string[]} existingTags  most-used first
 */
export function createTagEditor(root, existingTags) {
  /** @type {string[]} */
  let tags = [];
  const selected = document.createElement('div');
  selected.className = 'selected';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = '輸入 tag 後按 Enter，或點下面既有的 tag';
  input.autocomplete = 'off';
  const suggestions = document.createElement('div');
  suggestions.className = 'suggestions';
  root.className = 'tag-editor';
  root.replaceChildren(selected, input, suggestions);

  function add(/** @type {string} */ raw) {
    tags = normalizeTags([...tags, ...raw.split(/[,，]/)]);
    input.value = '';
    draw();
  }

  function draw() {
    selected.replaceChildren(...tags.map((t) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = t;
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.setAttribute('aria-label', `移除 ${t}`);
      x.addEventListener('click', () => { tags = tags.filter((y) => y !== t); draw(); });
      chip.append(x);
      return chip;
    }));
    const q = input.value.trim().toLowerCase();
    const options = existingTags().filter((t) => !tags.includes(t) && (!q || t.toLowerCase().includes(q))).slice(0, 30);
    suggestions.replaceChildren(...options.map((t) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = `+ ${t}`;
      b.addEventListener('click', () => { add(t); input.focus(); });
      return b;
    }));
  }

  input.addEventListener('input', () => {
    if (/[,，]/.test(input.value)) add(input.value);
    else draw();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (input.value.trim()) add(input.value);
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      tags = tags.slice(0, -1);
      draw();
    }
  });

  draw();
  return {
    /** Includes whatever is still typed in the box. */
    get: () => normalizeTags([...tags, input.value]),
    /** @param {string[]} next */
    set(next) { tags = normalizeTags(next); input.value = ''; draw(); },
    focus: () => input.focus(),
  };
}
