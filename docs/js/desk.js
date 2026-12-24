import { API } from './config.js';
import { questionText } from './questions.js';
import { Turning } from './turning.js';
import { $, el, call, clock } from './common.js';

const STORE = 'knack-desk';
let key = sessionStorage.getItem(STORE) || '';
let audioUrls = [];

const desk = (path = '', init = {}) =>
  call(`/api/desk/pieces${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, ...init.headers } });

function card(piece) {
  const waiting = piece.status === 'waiting';
  const field = (name, label, tag = 'input') => {
    const input = el(tag, { value: piece[name], name, ...(tag === 'input' ? { type: 'text' } : {}) });
    return [input, el('label', {}, label, input)];
  };
  const [title, titleLabel] = field('title', 'Title for the shelf');
  const [name, nameLabel] = field('name', 'First name');
  const [trade, tradeLabel] = field('trade', 'What they do');
  const [place, placeLabel] = field('place', 'Where');
  const [transcript, transcriptLabel] = field('transcript', 'Words', 'textarea');
  const trouble = el('p', { className: 'problem', role: 'alert', hidden: true });
  const button = (label, className, work) => {
    const b = el('button', { type: 'button', className }, label);
    b.onclick = async () => {
      trouble.hidden = true;
      b.disabled = true;
      try { await work(b); } catch (error) { trouble.textContent = error.message; trouble.hidden = false; } finally { b.disabled = false; }
    };
    return b;
  };
  const save = (status) => desk(`/${piece.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status, title: title.value, name: name.value, trade: trade.value, place: place.value, transcript: transcript.value }),
  });

  let sound = null;
  if (piece.kind === 'voice') {
    sound = button(`Listen (${clock(piece.seconds)})`, 'button', async (b) => {
      const response = await fetch(`${API}/api/desk/pieces/${piece.id}/audio`, { headers: { Authorization: `Bearer ${key}` } });
      if (!response.ok) throw new Error('That recording didn’t load. Please try again.');
      const url = URL.createObjectURL(await response.blob());
      audioUrls.push(url);
      const audio = el('audio', { controls: true, src: url });
      b.replaceWith(audio);
      audio.play().catch(() => {});
    });
  }

  return el('article', {},
    new Turning({ seed: piece.id }).draw(piece.shape, { seconds: piece.seconds || 45 }).node,
    el('div', {},
      el('p', { className: 'meta' }, `${questionText(piece.question)} Added ${new Date(piece.createdAt).toLocaleString()}`),
      piece.note ? el('p', { className: 'why' }, piece.note) : null,
      piece.reports ? el('p', { className: 'why' }, piece.reports === 1 ? 'Reported once.' : `Reported ${piece.reports} times.`) : null,
      sound, titleLabel, el('div', { className: 'fields' }, nameLabel, tradeLabel, placeLabel), transcriptLabel, trouble,
      el('div', { className: 'row' },
        waiting
          ? button('Put it on the shelf', 'button', async () => { await save('published'); await load(); })
          : button('Save changes', 'button', async (b) => { await save('published'); b.textContent = 'Saved'; setTimeout(() => { b.textContent = 'Save changes'; }, 1800); }),
        waiting ? null : button('Take it off the shelf', 'link', async () => { await save('waiting'); await load(); }),
        piece.kind === 'voice' && !piece.transcript
          ? button('Write out the words', 'link', async () => {
              const { transcript: text } = await desk(`/${piece.id}/transcribe`, { method: 'POST' });
              if (!text) throw new Error('No words came back. You can type them in yourself.');
              if (!transcript.value) transcript.value = text;
            })
          : null,
        button('Delete for good', 'link danger', async () => {
          if (!confirm('Delete this piece for good? The recording is erased and can’t be brought back.')) return;
          await desk(`/${piece.id}`, { method: 'DELETE' });
          await load();
        }))));
}

async function load() {
  const { pieces } = await desk();
  audioUrls.forEach(URL.revokeObjectURL);
  audioUrls = [];
  const waiting = pieces.filter((p) => p.status === 'waiting').reverse(); // oldest first
  const published = pieces.filter((p) => p.status === 'published').sort((a, b) => b.reports - a.reports); // reported first
  $('#waiting-title').textContent = waiting.length ? `Waiting for you (${waiting.length})` : 'Nothing waiting';
  $('#published-title').textContent = `On the shelf (${published.length})`;
  $('#waiting').replaceChildren(...waiting.map(card));
  $('#published').replaceChildren(...published.map(card));
  $('#unlock').hidden = true;
  $('#work').hidden = false;
}

async function unlock() {
  $('#problem').hidden = true;
  try {
    if (!API) throw new Error('The museum isn’t connected to its storage yet.');
    await load();
    sessionStorage.setItem(STORE, key); // forgotten when this tab closes
  } catch (error) {
    sessionStorage.removeItem(STORE);
    key = '';
    $('#problem').textContent = error.message;
    $('#problem').hidden = false;
  }
}

$('#unlock').onsubmit = (event) => { event.preventDefault(); key = $('#key').value.trim(); $('#key').value = ''; unlock(); };
$('#refresh').onclick = () => load().catch((error) => alert(error.message));
$('#lock').onclick = () => { sessionStorage.removeItem(STORE); location.reload(); };
if (key) unlock();
