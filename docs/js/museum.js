import { API } from './config.js';
import { questionText } from './questions.js';
import { Turning } from './turning.js';
import { $, el, call, clock, copy, byline } from './common.js';

const dialog = $('#piece');
const player = new Audio();
let pieces = [];

function draw(filter = '') {
  const wanted = filter.trim().toLowerCase();
  const found = pieces.filter((p) =>
    !wanted || [p.title, p.name, p.trade, p.place, p.transcript, questionText(p.question)].join(' ').toLowerCase().includes(wanted));
  $('#shelf').replaceChildren(...found.map((p) => {
    const object = new Turning({ seed: p.id }).draw(p.shape, { seconds: p.seconds || 45 });
    const stand = el('button', { type: 'button', className: 'stand', 'aria-label': `${p.title}. ${byline(p)}` }, object.node);
    stand.onclick = () => { location.hash = p.id; };
    return el('li', {}, stand, el('div', { className: 'tag' }, el('strong', { dir: 'auto' }, p.title), el('span', { dir: 'auto' }, byline(p))));
  }));
  $('#status').textContent = wanted && !found.length ? 'Nothing on the shelf matches that.' : '';
}

function open(piece) {
  const voice = piece.kind === 'voice';
  const options = { seconds: piece.seconds || 45 };
  const faded = new Turning({ seed: piece.id }).draw(piece.shape, options).node;
  const lit = new Turning({ seed: piece.id }).draw(piece.shape, options).node;
  const time = el('span', {}, clock(piece.seconds));
  const play = el('button', { type: 'button', className: 'button' }, 'Play');
  const copyLink = el('button', { type: 'button', className: 'link' }, 'Copy link');
  const close = el('button', { type: 'button', className: 'link close' }, 'Close');
  const report = el('button', { type: 'button', className: 'link report' }, 'Report this piece');
  report.onclick = async () => {
    report.disabled = true;
    try {
      await call(`/api/pieces/${piece.id}/report`, { method: 'POST' });
      report.textContent = 'Thanks. It’s been reported.';
    } catch (error) { report.disabled = false; trouble.textContent = error.message; trouble.hidden = false; }
  };
  const trouble = el('p', { className: 'problem', role: 'alert', hidden: true });
  // The object fills from the foot up as you listen.
  const fill = (done) => { lit.style.clipPath = `inset(${(1 - done) * 82 + (done >= 1 ? -82 : 0)}% 0 0 0)`; };

  play.onclick = () => (player.paused ? player.play().catch(() => {
    trouble.textContent = 'This recording didn’t play. Check your connection and try again.';
    trouble.hidden = false;
  }) : player.pause());
  player.onplay = () => { play.textContent = 'Pause'; trouble.hidden = true; };
  player.onpause = () => { play.textContent = 'Play'; };
  player.ontimeupdate = () => {
    time.textContent = `${clock(player.currentTime)} of ${clock(piece.seconds)}`;
    fill(Math.min(1, player.currentTime / (piece.seconds || 1)));
  };
  player.onended = () => { fill(1); play.textContent = 'Play again'; };
  copyLink.onclick = () => copy(location.href, copyLink);
  close.onclick = () => dialog.close();
  if (voice) player.src = `${API}/api/pieces/${piece.id}/audio`;
  if (voice) fill(1);

  dialog.replaceChildren(close, el('div', { className: 'piece' },
    el('div', { className: 'playing' }, faded, lit),
    el('div', {},
      el('h2', { id: 'piece-title', dir: 'auto' }, piece.title),
      el('p', { className: 'who', dir: 'auto' }, byline(piece)),
      el('div', { className: 'row' }, voice ? play : null, voice ? time : null, copyLink),
      trouble,
      el('p', { className: 'asked' }, questionText(piece.question)),
      el('p', { className: 'said', dir: 'auto' }, piece.transcript),
      report)));
  if (!dialog.open) dialog.showModal();
}

function follow() {
  player.pause();
  const piece = pieces.find((p) => p.id === location.hash.slice(1));
  if (piece) open(piece);
  else if (dialog.open) dialog.close();
}

dialog.onclose = () => {
  player.pause();
  player.removeAttribute('src');
  if (location.hash) history.replaceState(null, '', location.pathname);
};
dialog.onclick = (event) => { if (event.target === dialog) dialog.close(); };
$('#search').oninput = (event) => draw(event.target.value);
window.addEventListener('hashchange', follow);

try {
  if (API) ({ pieces } = await call('/api/pieces'));
  draw();
  $('#bare').hidden = pieces.length > 0;
  $('#search-box').hidden = pieces.length < 9;
  follow();
} catch (error) {
  $('#status').textContent = error.message;
}
