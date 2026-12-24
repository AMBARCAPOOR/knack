import { QUESTIONS, questionText, askLink } from './questions.js';
import { $, el, copy, share } from './common.js';
import qrcode from '../vendor/qrcode.mjs';

$('#choices').append(...QUESTIONS.map((q, i) =>
  el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'question', value: q.id, checked: i === 0 }), q.text)));

const chosen = () => $('input[name=question]:checked').value;
const link = () => askLink(chosen(), $('#from').value);

export function drawCode(text) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let d = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR code that opens this question');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#141c3c');
  svg.append(path);
  return svg;
}

function update() {
  const from = $('#from').value.trim();
  $('#sign-from').textContent = `${from} wants to know:`;
  $('#sign-from').hidden = !from;
  $('#sign-question').textContent = questionText(chosen());
  $('#code').replaceChildren(drawCode(link()));
  $('#address').textContent = decodeURI(link().replace(/^https?:\/\//, ''));
}

$('#form').oninput = update;
$('#form').onsubmit = (event) => event.preventDefault();
$('#copy').onclick = (event) => copy(link(), event.target);
$('#send').onclick = (event) => share({
  title: 'Knack',
  text: `${questionText(chosen())} Tap to answer out loud. A minute is plenty, no app or sign-up.`,
  url: link(),
}, event.target);
$('#print').onclick = () => window.print();
update();
