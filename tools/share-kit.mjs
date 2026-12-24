// Makes everything you need to share a museum, for the address it lives at:
//   npm run share-kit -- https://you.github.io/knack/
// Writes share/knack-qr.png and .svg, the link-preview card, the home-screen icon,
// and points each page's preview tags at the right address. Needs Google Chrome.
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import QRCode from 'qrcode';
import { chromium } from 'playwright-core';

const address = new URL(process.argv[2] ?? 'missing:').href;
if (!/^https:\/\/.+\/$/.test(address)) throw new Error('Give the full https address, ending in a slash.');
await mkdir('share', { recursive: true });
const look = { errorCorrectionLevel: 'M', margin: 4, color: { dark: '#141c3c', light: '#ffffff' } };
await QRCode.toFile('share/knack-qr.png', address, { ...look, width: 1200 });
await QRCode.toFile('share/knack-qr.svg', address, { ...look, type: 'svg' });

const { shapeFrom } = await import('../docs/js/turning.js');
const wave = (seed) => shapeFrom(Array.from({ length: 48 }, (_, i) => 0.5 + 0.5 * Math.sin(i * 0.42 + seed) * Math.cos(i * 0.17 * seed)));
const base = pathToFileURL('docs/').href;
const browser = await chromium.launch({ channel: 'chrome', args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, bypassCSP: true });
await page.goto(`${base}404.html`);
await page.evaluate(async ([shapes, root]) => {
  const { Turning } = await import(`${root}js/turning.js`);
  document.body.innerHTML = `<style>body{display:block;height:630px;overflow:hidden;position:relative;padding:64px 72px}
    h1{font-size:176px;letter-spacing:-.05em;line-height:.9}p{font:700 46px/1.15 var(--display);max-width:12.5em;margin-top:30px}
    .o{position:absolute;right:56px;bottom:26px;display:flex;align-items:flex-end}.o svg{width:172px}.bench{position:absolute;left:0;right:0;bottom:0;height:40px}</style>
    <h1>Knack</h1><p>A museum of things people know by doing.</p><p style="color:var(--birch);font-size:34px;margin-top:44px">One question. Answer out loud. Done.</p><div class="bench"></div><div class="o"></div>`;
  ['f', 'a', 'c'].forEach((seed, i) => document.querySelector('.o').append(new Turning({ seed }).draw(shapes[i], { seconds: [70, 120, 40][i] }).node));
  await document.fonts.ready;
}, [[1.3, 2.1, 0.7].map(wave), base]);
await page.waitForTimeout(200);
await page.screenshot({ path: 'docs/card.png' });
await page.setViewportSize({ width: 180, height: 180 });
await page.goto(`${base}icon.svg`);
await page.screenshot({ path: 'docs/icon.png' });
await browser.close();

for (const file of (await readdir('docs')).filter((name) => name.endsWith('.html'))) {
  const html = await readFile(`docs/${file}`, 'utf8');
  await writeFile(`docs/${file}`, html.replace(/(<meta property="og:image" content=")[^"]*"/, `$1${address}card.png"`));
}
console.log(`Ready for ${address}\nQR code: share/knack-qr.png and share/knack-qr.svg`);
