import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApi, CURATOR_KEY } from './server.mjs';

const ORIGIN = 'http://localhost:8080';
let mf, base;
before(async () => { mf = startApi(); base = (await mf.ready).origin; });
after(() => mf.dispose());

const shape = JSON.stringify(Array.from({ length: 48 }, (_, i) => (i % 10) / 10));
const webm = (size = 5000) => { const b = new Uint8Array(size); b.set([0x1a, 0x45, 0xdf, 0xa3]); b[size - 1] = 7; return new Blob([b], { type: 'audio/webm' }); };
const form = (extra = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ question: 'ready', shape, consent: 'yes', seconds: '42', audio: webm(), ...extra })) {
    if (v !== undefined) f.append(k, v);
  }
  return f;
};
const add = (extra, headers = { Origin: ORIGIN }, at = base) => fetch(`${at}/api/pieces`, { method: 'POST', body: form(extra), headers });
const desk = (path = '', init = {}, key = CURATOR_KEY) =>
  fetch(`${base}/api/desk/pieces${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, ...init.headers } });
const shelf = async () => (await (await fetch(`${base}/api/pieces`)).json()).pieces;
const publish = (id, title = 'The dough answers back') => desk(`/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'published', title }) });

test('a recording waits for review, then goes on the shelf', async () => {
  const res = await add({ name: 'Rosa', trade: 'Baker' });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  assert.ok(!(await shelf()).some((p) => p.id === id), 'not public before review');
  assert.equal((await fetch(`${base}/api/pieces/${id}/audio`)).status, 404, 'audio is private before review');
  assert.equal((await publish(id)).status, 200);
  const piece = (await shelf()).find((p) => p.id === id);
  assert.equal(piece.trade, 'Baker');
  assert.ok(!('remove_hash' in piece) && !('status' in piece), 'no private fields leak');
  const audio = await fetch(`${base}/api/pieces/${id}/audio`);
  assert.equal(audio.headers.get('content-type'), 'audio/webm');
  assert.equal((await audio.arrayBuffer()).byteLength, 5000);
});

test('audio answers byte ranges, which Safari needs', async () => {
  const { id } = await (await add()).json();
  await publish(id);
  const get = (range) => fetch(`${base}/api/pieces/${id}/audio`, { headers: { Range: range } });
  const first = await get('bytes=0-1');
  assert.equal(first.status, 206);
  assert.equal(first.headers.get('content-range'), 'bytes 0-1/5000');
  const tail = new Uint8Array(await (await get('bytes=-1')).arrayBuffer());
  assert.deepEqual([...tail], [7]);
  assert.equal((await get('bytes=9000-')).status, 416);
});

test('the removal link erases it, and a wrong key does not', async () => {
  const { id, removeKey } = await (await add()).json();
  await publish(id);
  const remove = (key) => fetch(`${base}/api/pieces/${id}`, { method: 'DELETE', headers: { 'X-Remove-Key': key } });
  assert.equal((await remove('nope')).status, 403);
  assert.equal((await remove('')).status, 403);
  assert.equal((await remove(removeKey)).status, 200);
  assert.ok(!(await shelf()).some((p) => p.id === id));
  assert.equal((await fetch(`${base}/api/pieces/${id}/audio`)).status, 404);
  const kv = await mf.getKVNamespace('AUDIO', 'knack');
  assert.equal(await kv.get(id), null, 'the audio itself is gone');
});

test('written answers work without audio', async () => {
  const words = 'You press it and it should come back slowly.';
  const { id } = await (await add({ audio: undefined, words })).json();
  await publish(id);
  const piece = (await shelf()).find((p) => p.id === id);
  assert.equal(piece.kind, 'words');
  assert.equal(piece.transcript, words);
});

test('refuses what it should', async () => {
  const cases = [
    [{ consent: undefined }, 400], [{ question: '<b>' }, 400], [{ shape: '[1,2]' }, 400], [{ shape: 'x' }, 400],
    [{ audio: new Blob(['<script>alert(1)</script>'], { type: 'audio/webm' }) }, 415],
    [{ audio: undefined, words: 'hi' }, 400], [{ audio: webm(6 * 1024 * 1024 + 1) }, 413],
  ];
  for (const [extra, status] of cases) assert.equal((await add(extra)).status, status, JSON.stringify(Object.keys(extra)));
  assert.equal((await add({}, { Origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await add({}, {})).status, 403);
});

test('bots that fill the hidden field are quietly dropped', async () => {
  const res = await add({ website: 'http://spam.example' });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  const { pieces } = await (await desk()).json();
  assert.ok(!pieces.some((p) => p.id === id));
});

test('the desk needs its key and a title', async () => {
  assert.equal((await desk('', {}, 'wrong')).status, 401);
  assert.equal((await desk('', {}, '')).status, 401);
  const { id } = await (await add()).json();
  assert.equal((await publish(id, '')).status, 400);
  assert.equal((await desk(`/${id}`, { method: 'DELETE' }, 'wrong')).status, 401);
  assert.equal((await desk(`/${id}/audio`)).status, 200);
  await publish(id);
  await desk(`/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'waiting' }) });
  assert.ok(!(await shelf()).some((p) => p.id === id), 'can be taken back off the shelf');
  assert.equal((await desk(`/${id}`, { method: 'DELETE' })).status, 200);
});

test('transcribes by itself, but never over a curator’s words', async () => {
  const { id } = await (await add()).json();
  const read = async () => (await (await desk()).json()).pieces.find((p) => p.id === id).transcript;
  for (let i = 0; i < 40 && !(await read()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(await read(), /^Stand-in transcript/);
  await desk(`/${id}`, { method: 'PATCH', body: JSON.stringify({ transcript: 'Fixed by hand' }) });
  await desk(`/${id}/transcribe`, { method: 'POST' });
  assert.equal(await read(), 'Fixed by hand');
});

test('only the museum’s own site gets browser access', async () => {
  const from = async (origin) => (await fetch(`${base}/api/pieces`, { headers: { Origin: origin } })).headers.get('access-control-allow-origin');
  assert.equal(await from(ORIGIN), ORIGIN);
  assert.equal(await from('https://elsewhere.example'), null);
});

test('slows down a flood', async () => {
  const tight = startApi({ addLimit: 2, ai: false });
  try {
    const at = (await tight.ready).origin;
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await add({}, { Origin: ORIGIN }, at)).status);
    assert.deepEqual(codes, [201, 201, 429, 429]);
  } finally { await tight.dispose(); }
});
