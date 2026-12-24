// Knack API. One Cloudflare Worker: D1 holds the labels, KV holds the audio.
// Each piece is transcribed, titled and checked by computer, then goes straight on the
// shelf. Anything doubtful waits at the desk for a person.
import { Buffer } from 'node:buffer';
import { check, tidyTitle } from './check.mjs';
import { questionText } from '../docs/js/questions.js';

const MAX_AUDIO = 6 * 1024 * 1024;
const MAX_WAITING = 500; // these two stop a flood from filling the free storage
const MAX_PER_DAY = 300;
const MAX_ATTEMPTS = 50; // retried every half hour, so a day's outage or used-up free AI quota sorts itself out
const REPORTS_TO_HIDE = 3;
const MAX_FIXES = 10; // tries per piece, since each one uses the AI
const LIMITS = { question: 40, name: 60, trade: 80, place: 80, title: 120, words: 4000, transcript: 20000 };

const SCHEMA = `CREATE TABLE IF NOT EXISTS pieces (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'waiting',
  kind TEXT NOT NULL,
  question TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  trade TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT '',
  transcript TEXT NOT NULL DEFAULT '',
  seconds REAL NOT NULL DEFAULT 0,
  shape TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT '',
  remove_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  published_at TEXT
)`;
// Added after the first version went live, so older databases need them too.
const LATER_COLUMNS = {
  auto: 'INTEGER NOT NULL DEFAULT 0', // the sender agreed to it going up without a person seeing it first
  attempts: 'INTEGER NOT NULL DEFAULT 0',
  checked_at: 'TEXT',
  note: "TEXT NOT NULL DEFAULT ''", // why it's waiting
  reports: 'INTEGER NOT NULL DEFAULT 0',
  vouched: 'INTEGER NOT NULL DEFAULT 0', // a person put it on the shelf, so reports no longer hide it
  fixes: 'INTEGER NOT NULL DEFAULT 0',
};

let ready;
async function setUp(env) {
  await env.DB.prepare(SCHEMA).run();
  const { results } = await env.DB.prepare('PRAGMA table_info(pieces)').all();
  const have = new Set(results.map((column) => column.name));
  for (const [name, type] of Object.entries(LATER_COLUMNS)) {
    if (have.has(name)) continue;
    await env.DB.prepare(`ALTER TABLE pieces ADD COLUMN ${name} ${type}`).run()
      .catch((e) => { if (!/duplicate column/i.test(e.message)) throw e; }); // another copy of the Worker got there first
  }
}
const prepare = (env) => (ready ??= setUp(env).catch((e) => { ready = undefined; throw e; }));

class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const allowedOrigins = (env) => (env.SITE_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

function withCors(request, env, response) {
  const origin = request.headers.get('Origin');
  const out = new Response(response.body, response);
  if (origin && allowedOrigins(env).includes(origin)) out.headers.set('Access-Control-Allow-Origin', origin);
  out.headers.append('Vary', 'Origin');
  out.headers.set('X-Content-Type-Options', 'nosniff');
  return out;
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const randomKey = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

// Compares hashes so the time taken says nothing about the secret.
async function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function clean(value, limit) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, limit);
}

// Trust the bytes, not the label the browser sent.
function sniff(bytes) {
  const ascii = (from, to) => String.fromCharCode(...bytes.slice(from, to));
  if (ascii(4, 8) === 'ftyp') return 'audio/mp4';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  return null;
}

function readShape(raw) {
  let shape;
  try { shape = JSON.parse(raw); } catch { shape = null; }
  const ok = Array.isArray(shape) && shape.length >= 8 && shape.length <= 64 &&
    shape.every((n) => typeof n === 'number' && n >= 0 && n <= 1);
  if (!ok) throw new Refusal(400, 'That recording arrived incomplete. Please try again.');
  return JSON.stringify(shape.map((n) => Math.round(n * 1000) / 1000));
}

async function overLimit(limiter, key) {
  if (!limiter) return false;
  return !(await limiter.limit({ key })).success;
}

const publicView = (row) => ({
  id: row.id, kind: row.kind, question: row.question, title: row.title, name: row.name, trade: row.trade,
  place: row.place, transcript: row.transcript, seconds: row.seconds, shape: JSON.parse(row.shape),
  publishedAt: row.published_at,
});
const deskView = (row) => ({ ...publicView(row), status: row.status, createdAt: row.created_at, note: row.note, reports: row.reports });

async function transcribe(env, id) {
  if (!env.AI) return null;
  const audio = await env.AUDIO.get(id, 'arrayBuffer');
  if (!audio) return null;
  const result = await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
    audio: Buffer.from(audio).toString('base64'),
    vad_filter: true,
  });
  const text = clean(result?.text ?? '', LIMITS.transcript);
  // Never overwrite words a curator has already typed.
  if (text) await env.DB.prepare(`UPDATE pieces SET transcript = ? WHERE id = ? AND transcript = ''`).bind(text, id).run();
  return text;
}

// Transcribe, title, check, and publish if all is well. Runs after the sender has their answer.
async function placePiece(env, id) {
  if (!env.AI) return;
  await env.DB.prepare('UPDATE pieces SET attempts = attempts + 1 WHERE id = ?').bind(id).run();
  let row = await env.DB.prepare('SELECT * FROM pieces WHERE id = ?').bind(id).first();
  if (!row) return; // the sender already erased it
  try {
    if (row.kind === 'voice' && !row.transcript) row.transcript = (await transcribe(env, id)) || '';
    const { title, ok, note } = await check(env.AI, { question: questionText(row.question), words: row.transcript, who: whoSpoke(row) });
    const publish = ok && row.auto === 1 && env.AUTO_PUBLISH !== 'no';
    const now = new Date().toISOString();
    // Only touches pieces still waiting, so it never undoes what a person decided meanwhile.
    await env.DB.prepare(
      `UPDATE pieces SET title = CASE title WHEN '' THEN ? ELSE title END, note = ?, checked_at = ?, status = ?, published_at = ?
       WHERE id = ? AND status = 'waiting' AND checked_at IS NULL`,
    ).bind(title, note, now, publish ? 'published' : 'waiting', publish ? now : null, id).run();
  } catch (error) {
    console.error('check failed', id, error.message);
    await env.DB.prepare(`UPDATE pieces SET note = 'The computer couldn’t check this one yet. It will try again.' WHERE id = ? AND checked_at IS NULL`).bind(id).run();
  }
}

async function addPiece(request, env, ctx) {
  const origin = request.headers.get('Origin');
  if (!allowedOrigins(env).includes(origin)) throw new Refusal(403, 'Recordings can only be added from the museum’s own page.');
  if (Number(request.headers.get('Content-Length') || 0) > MAX_AUDIO + 100_000) {
    throw new Refusal(413, 'That recording is too long to add. Try keeping it under three minutes.');
  }
  if (await overLimit(env.ADD_LIMIT, request.headers.get('CF-Connecting-IP') || 'unknown')) {
    throw new Refusal(429, 'That’s a lot at once. Please wait a minute and try again.');
  }

  let form;
  try { form = await request.formData(); } catch { throw new Refusal(400, 'That didn’t arrive in one piece. Please try again.'); }
  if (form.get('website')) return json({ id: randomKey(8), removeKey: randomKey(16) }, 201); // hidden field: only bots fill it in
  // 'auto' is what today's page sends. 'yes' came from pages that promised a person would look first.
  const consent = form.get('consent');
  if (!['yes', 'auto'].includes(consent)) throw new Refusal(400, 'We need your OK before adding this.');

  const question = clean(form.get('question'), LIMITS.question);
  if (!questionText(question)) throw new Refusal(400, 'That question isn’t one of ours.');
  const shape = readShape(form.get('shape'));

  const waiting = await env.DB.prepare(`SELECT COUNT(*) AS n FROM pieces WHERE status = 'waiting'`).first('n');
  if (waiting >= MAX_WAITING) throw new Refusal(503, 'The museum has more recordings waiting than it can hold. Please try again in a few days.');
  const today = await env.DB.prepare('SELECT COUNT(*) AS n FROM pieces WHERE created_at > ?').bind(new Date(Date.now() - 86_400_000).toISOString()).first('n');
  if (today >= MAX_PER_DAY) throw new Refusal(503, 'The museum has had a very busy day and is full for now. Please try again tomorrow.');

  const audio = form.get('audio');
  const words = clean(form.get('words'), LIMITS.words);
  const id = randomKey(8);
  let kind = 'words', mime = '', seconds = 0;

  if (audio && typeof audio !== 'string') {
    if (audio.size > MAX_AUDIO) throw new Refusal(413, 'That recording is too long to add. Try keeping it under three minutes.');
    const bytes = await audio.arrayBuffer();
    mime = sniff(new Uint8Array(bytes, 0, Math.min(16, bytes.byteLength)));
    if (!mime) throw new Refusal(415, 'That doesn’t look like a recording we can play.');
    kind = 'voice';
    seconds = Math.min(600, Math.max(0, Number(form.get('seconds')) || 0));
    await env.AUDIO.put(id, bytes);
  } else if (words.length < 10) {
    throw new Refusal(400, 'There’s nothing here yet. Add a sentence or two.');
  }

  const removeKey = randomKey(16);
  try {
    await env.DB.prepare(
      `INSERT INTO pieces (id, kind, question, name, trade, place, transcript, seconds, shape, mime, remove_hash, created_at, auto)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, kind, question, clean(form.get('name'), LIMITS.name), clean(form.get('trade'), LIMITS.trade),
      clean(form.get('place'), LIMITS.place), kind === 'words' ? words : '', seconds, shape, mime,
      await sha256(removeKey), new Date().toISOString(), consent === 'auto' ? 1 : 0).run();
  } catch (error) {
    if (kind === 'voice') await env.AUDIO.delete(id); // don't keep a recording nobody can find or remove
    throw error;
  }

  ctx.waitUntil(placePiece(env, id));
  return json({ id, removeKey }, 201);
}

const whoSpoke = (row) => [row.name, row.trade, row.place].filter(Boolean).join(', ');

// The sender corrects their title and words. The new version is checked before anyone sees it,
// and the old one stays on the shelf if it doesn't pass. Only for pieces already on the shelf:
// otherwise new words could smuggle a held recording past the check.
async function fixPiece(request, env, row) {
  if (Number(request.headers.get('Content-Length') || 0) > 100_000) throw new Refusal(413, 'That’s too long for one piece.');
  const change = await request.json().catch(() => ({}));
  const title = tidyTitle(clean(change?.title, LIMITS.title));
  const words = clean(change?.words, LIMITS.transcript);
  if (!title) throw new Refusal(400, 'It needs a title, without links or long numbers.');
  const notNow = new Refusal(409, 'This piece isn’t on the shelf at the moment, so it can’t be changed here.');
  if (row.status !== 'published' || env.AUTO_PUBLISH === 'no' || !env.AI) throw notNow;

  const counted = await env.DB.prepare('UPDATE pieces SET fixes = fixes + 1 WHERE id = ? AND fixes < ?').bind(row.id, MAX_FIXES).run();
  if (!counted.meta.changes) throw new Refusal(429, 'This piece has been changed as many times as it can be.');
  let verdict;
  try {
    verdict = await check(env.AI, { question: questionText(row.question), words, who: whoSpoke(row), title });
  } catch (error) {
    console.error('fix check failed', row.id, error.message);
    throw new Refusal(503, 'We couldn’t check that just now, so nothing has changed. Please try again in a minute.');
  }
  if (!verdict.ok) throw new Refusal(422, `Nothing has changed on the shelf. The computer’s reason: “${verdict.note}” Reword it and try again.`);
  // Anyone who vouched for this piece hadn't seen these words, so reports count again.
  const saved = await env.DB.prepare(`UPDATE pieces SET title = ?, transcript = ?, vouched = 0 WHERE id = ? AND status = 'published'`).bind(title, words, row.id).run();
  if (!saved.meta.changes) throw notNow; // taken down while we were checking
  return json({ title, words });
}

const findPiece = async (env, id) => {
  const row = await env.DB.prepare('SELECT * FROM pieces WHERE id = ?').bind(id).first();
  if (!row) throw new Refusal(404, 'That piece isn’t in the museum.');
  return row;
};

async function erase(env, id) {
  await env.AUDIO.delete(id);
  await env.DB.prepare('DELETE FROM pieces WHERE id = ?').bind(id).run();
}

// Safari only plays audio from servers that answer byte ranges.
async function sendAudio(request, env, row) {
  if (row.kind !== 'voice') throw new Refusal(404, 'This piece is written, not spoken.');
  const audio = await env.AUDIO.get(row.id, 'arrayBuffer');
  if (!audio) throw new Refusal(404, 'That recording isn’t here any more.');
  const size = audio.byteLength;
  const headers = { 'Content-Type': row.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=300' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
  if (!range || (!range[1] && !range[2])) return new Response(audio, { headers });
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(audio.slice(start, end + 1), {
    status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` },
  });
}

async function requireCurator(request, env) {
  if (await overLimit(env.DESK_LIMIT, request.headers.get('CF-Connecting-IP') || 'unknown')) {
    throw new Refusal(429, 'Too many tries. Please wait a minute.');
  }
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (!(await sameSecret(given, env.CURATOR_KEY))) throw new Refusal(401, 'That key doesn’t open the desk.');
}

async function desk(request, env, path) {
  await requireCurator(request, env);
  const { method } = request;
  if (path === '/api/desk/pieces' && method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT * FROM pieces ORDER BY status = 'published', created_at DESC LIMIT 1000`).all();
    return json({ pieces: results.map(deskView) });
  }
  const [, id, action] = /^\/api\/desk\/pieces\/([a-f0-9]{16})(?:\/(audio|transcribe))?$/.exec(path) || [];
  if (!id) throw new Refusal(404, 'Nothing here.');
  const row = await findPiece(env, id);
  if (action === 'audio' && method === 'GET') return sendAudio(request, env, row);
  if (action === 'transcribe' && method === 'POST') {
    if (!env.AI) throw new Refusal(501, 'Automatic transcription isn’t switched on.');
    const transcript = await transcribe(env, id);
    return json({ transcript: transcript || '' });
  }
  if (!action && method === 'DELETE') { await erase(env, id); return json({ removed: true }); }
  if (!action && method === 'PATCH') {
    const change = await request.json().catch(() => ({}));
    const pick = (field) => (field in change ? clean(change[field], LIMITS[field]) : row[field]);
    const status = ['waiting', 'published'].includes(change.status) ? change.status : row.status;
    const title = pick('title');
    if (status === 'published' && !title) throw new Refusal(400, 'Give it a title before it goes on the shelf.');
    const publishedAt = status === 'published' ? row.published_at || new Date().toISOString() : null;
    await env.DB.prepare(`UPDATE pieces SET status=?, title=?, transcript=?, name=?, trade=?, place=?, published_at=?, vouched=?,
        note='', reports=CASE ? WHEN 1 THEN 0 ELSE reports END, checked_at=COALESCE(checked_at, ?) WHERE id=?`)
      .bind(status, title, pick('transcript'), pick('name'), pick('trade'), pick('place'), publishedAt,
        status === 'published' ? 1 : 0, status === 'published' ? 1 : 0, new Date().toISOString(), id).run();
    return json({ piece: deskView(await findPiece(env, id)) });
  }
  throw new Refusal(405, 'That isn’t something the desk can do.');
}

async function route(request, env, ctx) {
  const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
  const { method } = request;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Remove-Key',
      'Access-Control-Max-Age': '86400',
    } });
  }
  if (path === '/') return json({ museum: 'Knack', ok: true });

  await prepare(env);
  if (path.startsWith('/api/desk/')) return desk(request, env, path);
  if (path === '/api/pieces' && method === 'POST') return addPiece(request, env, ctx);
  if (path === '/api/pieces' && method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT * FROM pieces WHERE status = 'published' ORDER BY published_at DESC LIMIT 1000`).all();
    return json({ pieces: results.map(publicView) });
  }

  const [, id, action] = /^\/api\/pieces\/([a-f0-9]{16})(?:\/(audio|report))?$/.exec(path) || [];
  if (!id) throw new Refusal(404, 'Nothing here.');
  const row = await findPiece(env, id);
  const isSender = async () => {
    const given = request.headers.get('X-Remove-Key') || '';
    return Boolean(given) && (await sha256(given)) === row.remove_hash;
  };
  if (!action && method === 'GET') { // lets the sender see where theirs has got to
    if (!(await isSender())) throw new Refusal(403, 'This link doesn’t match that piece.');
    const state = row.status === 'published' ? 'published' : row.checked_at || row.attempts >= MAX_ATTEMPTS ? 'held' : 'checking';
    return json({ state, title: row.title, words: row.transcript });
  }
  if (!action && method === 'PATCH') {
    if (!(await isSender())) throw new Refusal(403, 'This link can’t change that piece.');
    return fixPiece(request, env, row);
  }
  if (action === 'report' && method === 'POST') {
    if (!allowedOrigins(env).includes(request.headers.get('Origin'))) throw new Refusal(403, 'Reports can only come from the museum’s own page.');
    if (row.status !== 'published') throw new Refusal(404, 'That piece isn’t in the museum.');
    if (await overLimit(env.REPORT_LIMIT, `${request.headers.get('CF-Connecting-IP') || 'unknown'}:${id}`)) return json({ reported: true }); // one person, one report
    await env.DB.prepare('UPDATE pieces SET reports = reports + 1 WHERE id = ?').bind(id).run();
    await env.DB.prepare(`UPDATE pieces SET status = 'waiting', published_at = NULL, note = 'Taken down after several reports.'
      WHERE id = ? AND vouched = 0 AND reports >= ?`).bind(id, REPORTS_TO_HIDE).run();
    return json({ reported: true });
  }
  if (action === 'audio' && method === 'GET') {
    if (row.status !== 'published') throw new Refusal(404, 'That piece isn’t in the museum.');
    return sendAudio(request, env, row);
  }
  if (!action && method === 'DELETE') {
    if (!(await isSender())) throw new Refusal(403, 'This link can’t remove that piece.');
    await erase(env, id);
    return json({ removed: true });
  }
  throw new Refusal(405, 'Nothing here.');
}

export default {
  // Picks up anything the first try missed.
  async scheduled(event, env) {
    await prepare(env);
    const { results } = await env.DB.prepare(
      `SELECT id FROM pieces WHERE status = 'waiting' AND checked_at IS NULL AND attempts < ? AND created_at < ? ORDER BY attempts, created_at LIMIT 5`,
    ).bind(MAX_ATTEMPTS, new Date(Date.now() - 120_000).toISOString()).all();
    for (const { id } of results) await placePiece(env, id);
  },

  async fetch(request, env, ctx) {
    let response;
    try {
      response = await route(request, env, ctx);
    } catch (error) {
      if (!(error instanceof Refusal)) console.error(error.stack || error);
      response = json(
        { error: error instanceof Refusal ? error.message : 'Something broke on our side. Please try again.' },
        error instanceof Refusal ? error.status : 500,
      );
    }
    return withCors(request, env, response);
  },
};
