// Walks the whole journey in real Chrome, with a sound file standing in for the microphone.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { startSite } from './dev-server.mjs';
import { CURATOR_KEY } from './server.mjs';

const OUT = 'test/out';
mkdirSync(OUT, { recursive: true });
const SITE = 'http://localhost:8090';
// The site only knows the API at 8787 when it runs locally.
const site = await startSite({ sitePort: 8090, apiPort: 8787 });
const voice = resolve(`${OUT}/voice.wav`);
const browser = await chromium.launch({ channel: 'chrome', args: [
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
  ...(existsSync(voice) ? [`--use-file-for-fake-audio-capture=${voice}`] : []),
] });

const FIXED = { title: 'Slow dough is ready', words: 'If it comes back slowly, then you can bake.' };
const problems = [];
const PHONE = { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1360, height: 820 } };
async function visit(path, options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`${path}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (4\d\d)/.test(m.text())) problems.push(`${path}: ${m.text()}`); });
  await page.goto(`${SITE}/${path}`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}
const shot = (page, name, fullPage = false) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
const noSideScroll = async (page, name) => {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(extra <= 0, `${name} scrolls sideways by ${extra}px`);
};

async function speak(options, tag, ms) {
  const page = await visit('#ready/Maya', options);
  assert.equal(await page.textContent('#question'), 'How do you know when it’s ready?');
  assert.equal(await page.textContent('#from'), 'Maya wants to know:');
  await shot(page, `${tag}-1-start`); await noSideScroll(page, 'start');
  await page.click('#record');
  await page.waitForSelector('#talking:not([hidden])');
  await page.waitForTimeout(ms);
  await shot(page, `${tag}-2-talking`);
  await page.click('#stop');
  await page.waitForSelector('#review:not([hidden])');
  await shot(page, `${tag}-3-review`, true); await noSideScroll(page, 'review');
  await page.click('#listen');
  await page.waitForFunction(() => parseFloat(document.querySelector('#listen-time').textContent.replace(':', '')) >= 1, null, { timeout: 8000 });
  await page.fill('[name=name]', 'Test voice'); await page.fill('[name=trade]', 'Baker');
  await page.click('#send');
  await page.waitForSelector('#done:not([hidden])');
  await page.waitForSelector('#placing a');
  assert.equal(await page.textContent('#placing'), 'It’s on the shelf as Dough springs back slowly.');
  assert.match(await page.textContent('#heard'), /Stand-in transcript/);
  await shot(page, `${tag}-4-done`, true); await noSideScroll(page, 'done');
  await fixIt(page, tag);
  const link = await page.textContent('#remove-link');
  await page.context().close();
  return link;
}

// The computer got it wrong: a refused change keeps the typing, and a good one reaches the shelf.
async function fixIt(page, tag) {
  await page.click('#fix');
  assert.equal(await page.inputValue('#fixing [name=title]'), 'Dough springs back slowly');
  assert.match(await page.inputValue('#fixing [name=words]'), /^Stand-in transcript/);
  await page.fill('#fixing [name=words]', 'There is HARM in these words now');
  await page.click('#save-fix');
  await page.waitForSelector('#fix-problem:not([hidden])');
  assert.match(await page.textContent('#fix-problem'), /violence/);
  assert.equal(await page.inputValue('#fixing [name=words]'), 'There is HARM in these words now');
  await shot(page, `${tag}-5-fixing`, true); await noSideScroll(page, 'fixing');
  await page.click('#unfix');
  assert.match(await page.textContent('#heard'), /Stand-in transcript/);
  await page.click('#fix');
  assert.match(await page.inputValue('#fixing [name=words]'), /^Stand-in transcript/, 'starts again from what is on the shelf');
  await page.fill('#fixing [name=title]', FIXED.title);
  await page.fill('#fixing [name=words]', FIXED.words);
  await page.click('#save-fix');
  await page.waitForSelector('#fixing', { state: 'hidden' });
  assert.equal(await page.textContent('#placing'), `Fixed. It’s on the shelf as ${FIXED.title}.`);
  assert.equal(await page.textContent('#heard blockquote'), FIXED.words);
  assert.doesNotMatch(await page.textContent('#heard'), /computer/, 'these are their words now');
  await shot(page, `${tag}-6-fixed`, true);
}

async function write() {
  const page = await visit('', PHONE);
  await page.click('#write');
  await page.fill('#words', 'Listen to the engine before you open the bonnet. A tired bearing sings, and it sings higher as you rev.');
  await shot(page, 'phone-write', true);
  await page.click('#written');
  await page.waitForSelector('#review:not([hidden])');
  assert.ok(await page.isHidden('#playback'));
  await page.click('#send');
  await page.waitForSelector('#fix');
  assert.ok(await page.isHidden('#heard-words'), 'no need to read their own typing back to them');
  await page.context().close();
}

async function heldBack() {
  const page = await visit('', PHONE);
  await page.click('#write');
  await page.fill('#words', 'Something with HARM in it, which the stand-in checker holds back.');
  await page.click('#written');
  await page.click('#send');
  await page.waitForFunction(() => /A person needs to look/.test(document.querySelector('#placing').textContent));
  assert.ok(await page.isHidden('#fix'));
  await page.context().close();
}

async function tossed() {
  const page = await visit('', DESK);
  await page.click('#record');
  await page.waitForSelector('#talking:not([hidden])');
  await page.waitForTimeout(2500);
  await page.click('#stop');
  await page.waitForSelector('#review:not([hidden])');
  await page.click('#toss');
  assert.equal(await page.textContent('#notice'), 'Gone. Nothing was kept.');
  await page.context().close();
}

async function micBlocked() {
  const page = await visit('', PHONE);
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
  await page.click('#record');
  assert.match(await page.textContent('#start-problem'), /microphone is blocked/);
  await shot(page, 'phone-blocked');
  await page.context().close();
}

async function offline() {
  const page = await visit('', DESK);
  await page.click('#write');
  await page.fill('#words', 'A long enough answer to send while the connection is down.');
  await page.click('#written');
  await page.context().setOffline(true);
  await page.click('#send');
  await page.waitForSelector('#add-problem:not([hidden])');
  assert.match(await page.textContent('#add-problem'), /still here/);
  problems.splice(0, problems.length, ...problems.filter((p) => !/ERR_INTERNET_DISCONNECTED/.test(p)));
  await page.context().close();
}

async function askSomeone(options, tag) {
  const page = await visit('ask.html', options);
  await page.check('input[value=recipe]');
  await page.fill('#from', 'Zoë');
  await noSideScroll(page, 'ask');
  const box = await page.locator('#code').screenshot();
  const png = PNG.sync.read(box);
  const read = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  assert.equal(read?.data, `${SITE}/#recipe/Zo%C3%AB`, 'the QR code scans to the right link');
  await shot(page, `${tag}-ask`, true);
  if (tag === 'desktop') { await page.pdf({ path: `${OUT}/sign.pdf`, format: 'A4', printBackground: true }); await page.emulateMedia({ media: 'print' }); await page.setViewportSize({ width: 794, height: 1123 }); await shot(page, 'sign'); }
  await page.context().close();
}

try {
  let page = await visit('museum.html', DESK);
  await page.waitForSelector('#bare:not([hidden])');
  await shot(page, 'desktop-empty-shelf');

  const [link] = await Promise.all([speak(PHONE, 'phone', 5000), speak(DESK, 'desktop', 6000), write(), heldBack(), tossed(), micBlocked(), offline(), askSomeone(PHONE, 'phone'), askSomeone(DESK, 'desktop')]);

  // Only the doubtful one is waiting at the desk.
  page = await visit('desk.html', DESK);
  await page.fill('#key', 'wrong'); await page.click('#unlock button');
  await page.waitForSelector('#problem:not([hidden])');
  await page.fill('#key', CURATOR_KEY); await page.click('#unlock button');
  await page.waitForSelector('#work:not([hidden])');
  assert.equal(await page.locator('#waiting article').count(), 1);
  assert.match(await page.textContent('#waiting .why'), /violence/);
  await shot(page, 'desktop-desk', true);
  await page.locator('#published article button', { hasText: 'Listen' }).first().click();
  await page.waitForSelector('#published audio');
  await page.fill('#waiting [name=title]', 'A person said this one is fine');
  await page.click('#waiting button:text("Put it on the shelf")');
  await page.waitForFunction(() => document.querySelector('#waiting-title').textContent === 'Nothing waiting');

  for (const [options, tag] of [[PHONE, 'phone'], [DESK, 'desktop']]) {
    page = await visit('museum.html', options);
    await page.waitForSelector('.shelf li');
    assert.equal(await page.locator('.shelf li').count(), 4);
    await shot(page, `${tag}-shelf`); await noSideScroll(page, 'shelf');
    await page.locator('.shelf li', { hasText: 'Baker' }).first().locator('button').click();
    await page.waitForSelector('dialog[open]');
    assert.equal(await page.textContent('#piece-title'), FIXED.title);
    assert.equal(await page.textContent('dialog .said'), FIXED.words);
    await page.click('dialog button:text("Play")');
    await page.waitForFunction(() => /0:0[2-9] of/.test(document.querySelector('dialog .row span').textContent), null, { timeout: 8000 });
    await page.click('dialog .report');
    await page.waitForFunction(() => /been reported/.test(document.querySelector('dialog .report').textContent));
    await shot(page, `${tag}-piece`);
  }

  // The private link erases the right one.
  page = await visit(link.replace(`${SITE}/`, ''), PHONE);
  await page.click('#erase');
  await page.waitForFunction(() => document.querySelector('#title').textContent === 'It’s gone');
  page = await visit('museum.html', DESK);
  await page.waitForSelector('.shelf li');
  assert.equal(await page.locator('.shelf li').count(), 3);

  assert.deepEqual(problems, []);
  console.log('PASS: recorded, titled, published by itself, fixed, heard, reported, held back when doubtful, removed. QR codes scan.');
} catch (error) {
  console.error('FAIL', error.message, problems);
  process.exitCode = 1;
} finally {
  await browser.close();
  await site.stop();
}
