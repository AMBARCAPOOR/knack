import { API, MAX_SECONDS } from './config.js';
import { QUESTIONS, questionText, readAsk } from './questions.js';
import { Turning, Loudness, shapeFrom, shapeFromWords } from './turning.js';
import { $, el, call, clock, copy, share } from './common.js';

const page = $('#answer');
const steps = ['start', 'soon', 'talking', 'writing', 'review', 'done'];
const lathe = new Turning();
$('#lathe').append(lathe.node);

let ask = readAsk();
let piece = null;      // what's been made but not yet added
let session = null;    // the recording in progress
let shelved = null;    // the piece just added, which its sender can still fix
const player = new Audio();

function show(step) {
  for (const name of steps) $(`#${name}`).hidden = name !== step;
  page.classList.toggle('asked', ['writing', 'review', 'done'].includes(step));
  page.classList.toggle('form', ['writing', 'review', 'done'].includes(step));
  const target = { review: '#review-title', done: '#done-title', writing: '#words', talking: '#stop' }[step];
  if (target) $(target).focus({ preventScroll: step === 'talking' });
  if (step !== 'talking') window.scrollTo(0, 0);
}

function setAsk(next) {
  ask = next;
  $('#question').textContent = questionText(ask.id);
  $('#from').textContent = `${ask.from} wants to know:`;
  $('#from').hidden = !ask.from;
}

function problem(where, message) {
  const box = $(where);
  box.textContent = message || '';
  box.hidden = !message;
}

function startOver(note = '') {
  player.pause();
  if (piece?.url) URL.revokeObjectURL(piece.url);
  piece = null;
  $('#add').reset();
  $('#words').value = '';
  $('#keep').hidden = true;
  $('#notice').textContent = note;
  $('#notice').hidden = !note;
  problem('#start-problem');
  problem('#add-problem');
  lathe.draw([1], { turned: 0 });
  show(API ? 'start' : 'soon');
}

const pickType = () =>
  // Apple phones and most browsers play the first one; the rest are fallbacks.
  ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
    .find((type) => MediaRecorder.isTypeSupported(type));

async function startTalking() {
  problem('#start-problem');
  $('#notice').hidden = true;
  if (session) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return problem('#start-problem', 'This browser can’t record. Try opening the link in Safari or Chrome, or write your answer instead.');
  }
  session = { levels: [] };
  $('#record').disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType: pickType(), audioBitsPerSecond: 48000 });
    const chunks = [];
    Object.assign(session, { stream, recorder, meter: new Loudness(stream), began: performance.now() });
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => finishTalking(new Blob(chunks, { type: recorder.mimeType }));
    stream.getAudioTracks()[0].onended = stopTalking; // a phone call or unplugged mic shouldn't lose what's been said
    recorder.start();
    session.timer = setInterval(tick, 90);
    $('#time').textContent = '0:00';
    $('#talk-note').textContent = 'Your voice is shaping the wood.';
    show('talking');
  } catch (error) {
    session.stream?.getTracks().forEach((track) => track.stop());
    session = null;
    problem('#start-problem', {
      NotAllowedError: 'The microphone is blocked for this page. Allow it in your browser’s settings and tap again, or write your answer instead.',
      NotFoundError: 'No microphone found. You can write your answer instead.',
    }[error.name] || 'The microphone didn’t start. Close other apps that use it and tap again, or write your answer instead.');
  } finally {
    $('#record').disabled = false;
  }
}

function tick() {
  const seconds = (performance.now() - session.began) / 1000;
  session.levels.push(session.meter.read());
  $('#time').textContent = clock(seconds);
  if (seconds > MAX_SECONDS - 20) $('#talk-note').textContent = 'About twenty seconds left.';
  // Nobody knows how long you'll talk, so the carving slows as it nears the top.
  lathe.draw(shapeFrom(session.levels), { seconds: 60, turned: 1 - Math.exp(-seconds / 22) });
  if (seconds >= MAX_SECONDS) stopTalking();
}

function stopTalking() {
  if (!session?.recorder || session.recorder.state === 'inactive') return;
  session.seconds = (performance.now() - session.began) / 1000;
  clearInterval(session.timer);
  session.recorder.stop();
}

function finishTalking(blob) {
  const { stream, meter, levels, seconds } = session;
  stream.getTracks().forEach((track) => track.stop());
  meter.close();
  session = null;
  if (seconds < 1.5 || !blob.size) return startOver('That was too short to keep. Tap and try again.');
  if (Math.max(...levels) < 0.05) return startOver('We couldn’t hear anything. Check your microphone and try again.');
  review({ kind: 'voice', blob, seconds, shape: shapeFrom(levels), url: URL.createObjectURL(blob) });
}

function review(made) {
  piece = made;
  const voice = piece.kind === 'voice';
  lathe.draw(piece.shape, { seconds: piece.seconds });
  $('#playback').hidden = !voice;
  $('#listen').textContent = 'Listen back';
  $('#listen-time').textContent = voice ? clock(piece.seconds) : '';
  $('#consent').textContent = voice
    ? 'Anyone will be able to hear this. A computer writes out the words, gives it a title and checks it, then it goes straight on the shelf.'
    : 'Anyone will be able to read this. A computer gives it a title and checks it, then it goes straight on the shelf.';
  if (voice) player.src = piece.url;
  show('review');
}

async function addIt(event) {
  event.preventDefault();
  problem('#add-problem');
  player.pause();
  const form = new FormData($('#add'));
  form.set('consent', 'auto');
  form.set('question', ask.id);
  form.set('shape', JSON.stringify(piece.shape));
  if (piece.kind === 'voice') {
    form.set('audio', piece.blob, 'recording');
    form.set('seconds', piece.seconds.toFixed(1));
  } else {
    form.set('words', piece.words);
  }
  $('#send').disabled = $('#toss').disabled = true;
  $('#send').textContent = 'Adding it…';
  try {
    const { id, removeKey } = await call('/api/pieces', { method: 'POST', body: form });
    const sent = { id, removeKey, kind: piece.kind };
    const link = new URL(`remove.html#${id}.${removeKey}`, location.href).href;
    $('#remove-link').textContent = link;
    if (piece.url) URL.revokeObjectURL(piece.url);
    piece = null;
    show('done');
    followUp(sent);
  } catch (error) {
    problem('#add-problem', `${error.message} Your answer is still here.`);
    if (piece.kind === 'voice') {
      $('#keep').href = piece.url;
      $('#keep').download = `knack-recording.${piece.blob.type.includes('mp4') ? 'm4a' : 'webm'}`;
      $('#keep').hidden = false;
    }
  } finally {
    $('#send').disabled = $('#toss').disabled = false;
    $('#send').textContent = 'Add it to the museum';
  }
}

// Tells the sender when their piece has reached the shelf, and what it was called.
async function followUp(sent) {
  shelved = sent;
  $('#heard').hidden = $('#fixing').hidden = true;
  const box = $('#placing');
  box.textContent = 'Putting it on the shelf…';
  for (let tries = 0; tries < 20; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const { state, title, words } = await call(`/api/pieces/${sent.id}`, { headers: { 'X-Remove-Key': sent.removeKey } }).catch(() => ({}));
    if (shelved !== sent) return; // they've already added another
    if (state === 'published') return showShelved({ title, words }, 'It’s on the shelf as ');
    if (state === 'held') {
      box.textContent = 'A person needs to look at this one before it goes on the shelf, so it may take a while.';
      return;
    }
  }
  box.textContent = 'This is taking longer than usual. It’ll go on the shelf once it’s been checked.';
}

// Nobody else knows what they meant to say, so this is where the computer's mistakes get caught.
function showShelved({ title, words }, lead, wordsLead = 'The computer wrote down:') {
  Object.assign(shelved, { title, words });
  $('#placing').replaceChildren(lead, el('a', { href: `museum.html#${shelved.id}`, dir: 'auto' }, title), '.');
  $('#heard-words').hidden = shelved.kind !== 'voice';
  $('#heard-words p').textContent = wordsLead;
  $('#heard blockquote').textContent = words;
  $('#fixing').hidden = true;
  $('#heard').hidden = false;
}

function startFixing() {
  const { title, words } = $('#fixing').elements;
  title.value = shelved.title;
  words.value = shelved.words;
  problem('#fix-problem');
  $('#heard').hidden = true;
  $('#fixing').hidden = false;
  title.focus();
}

function stopFixing() {
  $('#fixing').hidden = true;
  $('#heard').hidden = false;
  $('#fix').focus();
}

async function saveFix(event) {
  event.preventDefault();
  problem('#fix-problem');
  const sent = shelved;
  const { title, words } = Object.fromEntries(new FormData($('#fixing')));
  $('#save-fix').disabled = $('#unfix').disabled = true;
  $('#save-fix').textContent = 'Checking it…';
  try {
    const fixed = await call(`/api/pieces/${sent.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Remove-Key': sent.removeKey }, body: JSON.stringify({ title, words }),
    });
    if (shelved !== sent) return;
    showShelved(fixed, 'Fixed. It’s on the shelf as ', 'The words now say:');
    $('#fix').focus();
  } catch (error) {
    problem('#fix-problem', error.message);
  } finally {
    $('#save-fix').disabled = $('#unfix').disabled = false;
    $('#save-fix').textContent = 'Save';
  }
}

$('#record').onclick = startTalking;
$('#stop').onclick = stopTalking;
$('#another').onclick = () => {
  const i = QUESTIONS.findIndex((q) => q.id === ask.id);
  setAsk({ id: QUESTIONS[(i + 1) % QUESTIONS.length].id, from: '' });
};
$('#write').onclick = () => show('writing');
$('#unwrite').onclick = () => { lathe.draw([1], { turned: 0 }); show('start'); };
$('#words').oninput = () => {
  const words = $('#words').value.trim();
  $('#words').setCustomValidity('');
  lathe.draw(shapeFromWords(words), { turned: words ? 1 - Math.exp(-words.length / 160) : 0 });
};
$('#written').onclick = () => {
  const words = $('#words').value.trim();
  if (words.length < 10) {
    $('#words').setCustomValidity('Add a sentence or two first.');
    return $('#words').reportValidity();
  }
  review({ kind: 'words', words, seconds: Math.min(120, words.length / 12), shape: shapeFromWords(words) });
};
$('#listen').onclick = () => (player.paused ? player.play() : player.pause());
player.onplay = () => { $('#listen').textContent = 'Pause'; };
player.onpause = player.onended = () => { $('#listen').textContent = 'Listen back'; };
player.ontimeupdate = () => {
  if (piece?.kind === 'voice') $('#listen-time').textContent = `${clock(player.currentTime)} of ${clock(piece.seconds)}`;
};
$('#toss').onclick = () => startOver('Gone. Nothing was kept.');
$('#add').onsubmit = addIt;
$('#fix').onclick = startFixing;
$('#unfix').onclick = stopFixing;
$('#fixing').onsubmit = saveFix;
$('#copy-link').onclick = (event) => copy($('#remove-link').textContent, event.target);
$('#save-link').onclick = (event) =>
  share({ title: 'Remove my Knack recording', text: 'Private link to erase my Knack recording:', url: $('#remove-link').textContent }, event.target);
if (!navigator.share) $('#save-link').hidden = true;

window.addEventListener('beforeunload', (event) => { if (piece || session?.recorder) event.preventDefault(); });
window.addEventListener('hashchange', () => { if (!piece && !session) { setAsk(readAsk()); startOver(); } });

setAsk(ask);
startOver();
