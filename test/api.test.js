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

// These send what the first version of the page sent, which promised a person would look first.
test('pieces sent under the old promise still wait for a person', async () => {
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

const settle = async (id) => {
  for (let i = 0; i < 60; i++) {
    const piece = (await (await desk()).json()).pieces.find((p) => p.id === id);
    if (piece?.status === 'published' || piece?.note) return piece;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('never settled');
};
const say = async (words) => (await add({ audio: undefined, words, consent: 'auto' })).json();

test('a good piece titles itself and goes straight on the shelf', async () => {
  const { id, removeKey } = await (await add({ consent: 'auto' })).json();
  await settle(id);
  const piece = (await shelf()).find((p) => p.id === id);
  assert.equal(piece.title, 'Dough springs back slowly', 'tidied: capital, no quotes, no full stop');
  assert.match(piece.transcript, /^Stand-in transcript/);
  assert.ok(!('note' in piece) && !('reports' in piece));
  const see = (key) => fetch(`${base}/api/pieces/${id}`, { headers: { 'X-Remove-Key': key } });
  assert.deepEqual(await (await see(removeKey)).json(), { state: 'published', title: 'Dough springs back slowly', words: piece.transcript });
  assert.equal((await see('wrong')).status, 403);
  assert.equal((await fetch(`${base}/api/pieces/${id}/audio`)).status, 200);
});

test('doubtful pieces wait, and say why', async () => {
  for (const [words, note] of [['HARM in this one here', /violence/], ['My PHONE number is in here', /private details/], ['NONSENSE nonsense nonsense', /sharing what they know/]]) {
    const { id, removeKey } = await say(words);
    const piece = await settle(id);
    assert.equal(piece.status, 'waiting', words);
    assert.match(piece.note, note);
    assert.ok(!(await shelf()).some((p) => p.id === id));
    assert.equal((await (await fetch(`${base}/api/pieces/${id}`, { headers: { 'X-Remove-Key': removeKey } })).json()).state, 'held');
    await publish(id);
    assert.ok((await shelf()).some((p) => p.id === id), 'a person can still put it up');
  }
  const { id } = await say('Good ADVICE about real work is fine');
  assert.equal((await settle(id)).status, 'published');
});

test('if the AI fails, nothing is published, and it is picked up later', async () => {
  const ids = [];
  for (const words of ['OUTAGE while this one arrives', 'GARBLED reply for this one']) ids.push((await say(words)).id);
  for (const id of ids) { const piece = await settle(id); assert.equal(piece.status, 'waiting'); assert.match(piece.note, /try again/); }
  const db = await mf.getD1Database('DB', 'knack');
  await db.prepare('UPDATE pieces SET created_at = ? WHERE id IN (?, ?)').bind('2020-01-01T00:00:00.000Z', ...ids).run();
  const { AI } = await mf.getBindings('knack');
  await AI.recover(true);
  await (await mf.getWorker('knack')).scheduled({ cron: '*/30 * * * *' });
  await AI.recover(false);
  const after = (await (await desk()).json()).pieces;
  assert.equal(after.find((p) => p.id === ids[0]).status, 'published');
  assert.equal(after.find((p) => p.id === ids[1]).status, 'waiting');
});

test('three reports take a piece down, unless a person has vouched for it', async () => {
  const { id } = await say('You can tell a melon is ripe by knocking');
  await settle(id);
  const report = (origin = ORIGIN) => fetch(`${base}/api/pieces/${id}/report`, { method: 'POST', headers: { Origin: origin } });
  const up = async () => (await shelf()).some((p) => p.id === id);
  assert.equal((await report('https://elsewhere.example')).status, 403);
  await report(); await report();
  assert.ok(await up());
  await report();
  assert.ok(!(await up()));
  assert.match((await settle(id)).note, /several reports/);
  await publish(id);
  await report(); await report(); await report(); await report();
  assert.ok(await up());
});

// What the sender can do from the thank-you page.
const fix = (id, key, change, at = base) =>
  fetch(`${at}/api/pieces/${id}`, { method: 'PATCH', headers: { 'X-Remove-Key': key }, body: JSON.stringify(change) });
const settled = async (words = 'You press it and it comes back slowly') => { const sent = await say(words); await settle(sent.id); return sent; };
const onShelf = async (id) => (await shelf()).find((p) => p.id === id);
const GOOD = { title: 'Slow dough is ready', words: 'If it comes back slowly, then you can bake.' };

test('the sender can fix the title and words of their piece', async () => {
  const { id, removeKey } = await settled();
  const res = await fix(id, removeKey, { title: '  "slow dough is ready." ', words: GOOD.words });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), GOOD);
  const { title, transcript } = await onShelf(id);
  assert.deepEqual({ title, words: transcript }, GOOD);
});

test('nobody else can fix it', async () => {
  const { id } = await settled();
  for (const key of ['', 'wrong', 'a'.repeat(32)]) assert.equal((await fix(id, key, GOOD)).status, 403);
  assert.equal((await onShelf(id)).title, 'Dough springs back slowly');
});

test('a doubtful fix is refused with the reason, and the shelf keeps the old version', async () => {
  const { id, removeKey } = await settled();
  const before = await onShelf(id);
  for (const [change, status, reason] of [
    [{ ...GOOD, words: 'There is HARM in these words now' }, 422, /violence/],
    [{ ...GOOD, title: 'HARM in the title' }, 422, /violence/],
    [{ ...GOOD, title: 'ADVERT for watches' }, 422, /title looks like an advert/i],
    [{ ...GOOD, words: 'Here is my PHONE number for you' }, 422, /private details/],
    [{ ...GOOD, words: 'slow dough '.repeat(800) }, 422, /too long/i],
    [{ ...GOOD, words: 'short' }, 422, /no clear words/i],
    [{ ...GOOD, title: 'See www.example.com' }, 400, /title/],
    [{ ...GOOD, title: ' ' }, 400, /title/],
    [{ ...GOOD, words: 'OUTAGE while this is checked' }, 503, /nothing has changed/i],
  ]) {
    const res = await fix(id, removeKey, change);
    assert.equal(res.status, status, JSON.stringify(change).slice(0, 80));
    assert.match((await res.json()).error, reason);
    assert.deepEqual(await onShelf(id), before);
  }
});

test('a fix can’t put a held or reported piece on the shelf', async () => {
  const held = await settled('HARM in this one here');
  assert.equal((await fix(held.id, held.removeKey, GOOD)).status, 409);
  assert.equal(await onShelf(held.id), undefined);
  const { id, removeKey } = await settled();
  for (let i = 0; i < 3; i++) await fetch(`${base}/api/pieces/${id}/report`, { method: 'POST', headers: { Origin: ORIGIN } });
  assert.equal((await fix(id, removeKey, GOOD)).status, 409);
  assert.equal(await onShelf(id), undefined);
});

test('a person’s approval doesn’t carry over to words they never saw', async () => {
  const { id, removeKey } = await settled();
  await publish(id);
  assert.equal((await fix(id, removeKey, GOOD)).status, 200);
  for (let i = 0; i < 3; i++) await fetch(`${base}/api/pieces/${id}/report`, { method: 'POST', headers: { Origin: ORIGIN } });
  assert.equal(await onShelf(id), undefined);
});

test('one piece can’t be fixed endlessly', async () => {
  const { id, removeKey } = await settled();
  const codes = await Promise.all(Array.from({ length: 14 }, async () => (await fix(id, removeKey, GOOD)).status));
  assert.deepEqual([codes.filter((c) => c === 200).length, codes.filter((c) => c === 429).length], [10, 4]);
});

test('where every piece needs a person, fixes do too', async () => {
  const strict = startApi({ autoPublish: 'no' });
  try {
    const at = (await strict.ready).origin;
    const { id, removeKey } = await (await add({ consent: 'auto' }, { Origin: ORIGIN }, at)).json();
    await (await strict.getD1Database('DB', 'knack')).prepare(`UPDATE pieces SET status = 'published', title = 'By hand', published_at = 'x'`).run();
    assert.equal((await fix(id, removeKey, GOOD, at)).status, 409);
    assert.equal((await (await fetch(`${at}/api/pieces`)).json()).pieces[0].title, 'By hand');
  } finally { await strict.dispose(); }
});

test('one person can’t report a piece down alone, and publishing can be switched off', async () => {
  const other = startApi({ reportLimit: 1, autoPublish: 'no' });
  try {
    const at = (await other.ready).origin;
    const { id } = await (await add({ consent: 'auto' }, { Origin: ORIGIN }, at)).json();
    const read = async () => (await (await fetch(`${at}/api/desk/pieces`, { headers: { Authorization: `Bearer ${CURATOR_KEY}` } })).json()).pieces[0];
    for (let i = 0; i < 60 && !(await read()).title; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal((await read()).status, 'waiting');
    assert.equal((await read()).title, 'Dough springs back slowly', 'still titled, ready for a person');
    const db = await other.getD1Database('DB', 'knack');
    await db.prepare(`UPDATE pieces SET status = 'published', published_at = 'x'`).run();
    for (let i = 0; i < 4; i++) await fetch(`${at}/api/pieces/${id}/report`, { method: 'POST', headers: { Origin: ORIGIN } });
    assert.equal((await read()).reports, 1);
  } finally { await other.dispose(); }
});

test('a database from the first version is upgraded in place', async () => {
  const old = startApi();
  try {
    const at = (await old.ready).origin;
    const db = await old.getD1Database('DB', 'knack');
    await db.prepare(`CREATE TABLE pieces (id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'waiting', kind TEXT NOT NULL, question TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', trade TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', transcript TEXT NOT NULL DEFAULT '', seconds REAL NOT NULL DEFAULT 0, shape TEXT NOT NULL, mime TEXT NOT NULL DEFAULT '', remove_hash TEXT NOT NULL, created_at TEXT NOT NULL, published_at TEXT)`).run();
    await db.prepare(`INSERT INTO pieces (id, status, kind, question, title, shape, remove_hash, created_at, published_at) VALUES ('00000000000000aa', 'published', 'words', 'miss', 'An older piece', '[0,0,0,0,0,0,0,1]', 'x', '2026-12-24', '2026-12-24')`).run();
    const [a, b] = await Promise.all([fetch(`${at}/api/pieces`), fetch(`${at}/api/pieces`)]);
    assert.equal((await a.json()).pieces[0].title, 'An older piece');
    assert.equal(b.status, 200);
    assert.equal((await add({ consent: 'auto' }, { Origin: ORIGIN }, at)).status, 201);
  } finally { await old.dispose(); }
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
