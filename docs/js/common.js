import { API } from './config.js';

export const $ = (selector, root = document) => root.querySelector(selector);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null && c !== ''));
  return node;
}

export async function call(path, init = {}) {
  let response;
  try {
    response = await fetch(API + path, init);
  } catch {
    throw new Error('We couldn’t reach the museum. Check your connection and try again.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || 'Something broke on our side. Please try again.'), { status: response.status });
  return body;
}

export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export const byline = ({ name, trade, place }) => [name, trade, place].filter(Boolean).join(', ');

export async function copy(text, button) {
  const before = button.dataset.label ?? (button.dataset.label = button.textContent);
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    window.prompt('Copy this link:', text);
  }
  clearTimeout(button.timer);
  button.timer = setTimeout(() => { button.textContent = before; }, 2000);
}

export async function share(data, button) {
  if (!navigator.share) return copy(data.text ? `${data.text} ${data.url}` : data.url, button);
  try { await navigator.share(data); } catch (error) { if (error.name !== 'AbortError') await copy(data.url, button); }
}
