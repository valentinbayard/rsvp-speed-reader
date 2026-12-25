// End-to-end check of the web reader in headless Chromium.
// Usage: node tests/e2e.mjs [outDir]   (serves ./web on a random port)
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve('web');
const outDir = process.argv[2] ?? 'test-results';
fs.mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
  if (!file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, locale: 'fr-FR' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });
const state = () => page.evaluate(() => document.querySelector('#reader-host').shadowRoot?.querySelector('.root')?.dataset.state);
const word = () => page.evaluate(() => document.querySelector('#reader-host').shadowRoot.querySelector('.word').textContent);

await page.goto(url);
await page.fill('#input', fs.readFileSync('tests/sample-fr.txt', 'utf8'));
await shot('01-home');
await page.click('#read');
await page.waitForFunction(() => document.querySelector('#reader-host').shadowRoot?.querySelector('.root')?.dataset.state === 'playing', null, { timeout: 5000 });
await page.waitForTimeout(1200);
await shot('02-playing');
const w1 = await word();
await page.waitForTimeout(500);
assert.notEqual(await word(), w1, 'words advance');

// Tap to pause → context view.
await page.mouse.click(200, 300);
await page.waitForTimeout(400);
assert.equal(await state(), 'paused');
await shot('03-paused');

// The cursor must sit on the reading line.
const geo = await page.evaluate(() => {
  const sr = document.querySelector('#reader-host').shadowRoot;
  const c = sr.querySelector('.cursor').getBoundingClientRect();
  const b = sr.querySelector('.band').getBoundingClientRect();
  return { cursorY: c.top + c.height / 2, bandY: b.top + b.height / 2 };
});
assert.ok(Math.abs(geo.cursorY - geo.bandY) < 20, `cursor on reading line ${JSON.stringify(geo)}`);

// Tap a word in the text: the cursor moves there; tapping it again resumes from it.
const locate = () =>
  page.evaluate(() => {
    const sr = document.querySelector('#reader-host').shadowRoot;
    const p = [...sr.querySelectorAll('.article p')].find((p) => p.textContent.includes('RSVP'));
    const node = p.firstChild;
    const i = node.data.indexOf('RSVP');
    const r = document.createRange();
    r.setStart(node, i);
    r.setEnd(node, i + 4);
    const rect = r.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
// Scroll the text by hand (like a finger would) until the word is mid-screen.
let target = await locate();
await page.evaluate((dy) => (document.querySelector('#reader-host').shadowRoot.querySelector('.context').scrollTop += dy), target.y - 400);
await page.waitForTimeout(200);
target = await locate();
await page.mouse.click(target.x, target.y);
await page.waitForTimeout(300);
await shot('04-word-selected');
await page.mouse.click(target.x, target.y);
await page.waitForTimeout(150);
assert.equal(await state(), 'playing');
assert.match(await word(), /RSVP/, 'resumes from the tapped word');

// Keyboard: space pauses, arrows move by sentence.
await page.keyboard.press(' ');
await page.waitForTimeout(250);
assert.equal(await state(), 'paused');
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(250);
await shot('05-next-sentence');

// Table of contents: open it, jump to a section, reading starts there.
const sr = (fn, arg) => page.evaluate(fn, arg);
await page.keyboard.press('t');
await page.waitForTimeout(350);
await shot('05b-contents');
const toc = await sr(() =>
  [...document.querySelector('#reader-host').shadowRoot.querySelectorAll('.toc-sheet .toc-item')].map((b) => ({
    title: b.querySelector('.t').textContent,
    current: b.classList.contains('current'),
  })),
);
assert.deepEqual(toc.map((x) => x.title), ["La lecture rapide n'est pas une course", 'Un mot à la fois', 'Ce que disent les études', 'Revenir en arrière']);
assert.equal(toc.findIndex((x) => x.current), 1, 'current section highlighted');
await sr(() => document.querySelector('#reader-host').shadowRoot.querySelectorAll('.toc-sheet .toc-item')[2].click());
await page.waitForTimeout(150);
assert.equal(await state(), 'playing');
assert.equal(await word(), 'Ce', 'starts at the section title');
assert.equal(await sr(() => document.querySelector('#reader-host').shadowRoot.querySelector('.root').scrollTop), 0, 'reader itself never scrolls');
assert.equal(await sr(() => document.querySelector('#reader-host').shadowRoot.querySelector('.section-label').textContent), 'Ce que disent les études');
await page.waitForTimeout(700);
await shot('05c-section-label');
await page.keyboard.press(' ');
await page.waitForTimeout(300);

// Settings sheet, dark theme.
await page.evaluate(() => document.querySelector('#reader-host').shadowRoot.querySelector('[data-act=settings]').click());
await page.waitForTimeout(350);
await shot('06-settings');
await page.evaluate(() => [...document.querySelector('#reader-host').shadowRoot.querySelectorAll('.seg[data-key=theme] button')][1].click());
await page.evaluate(() => document.querySelector('#reader-host').shadowRoot.querySelector('.scrim').click());
await page.waitForTimeout(300);
await shot('07-dark-paused');
await page.keyboard.press(' ');
await page.waitForTimeout(800);
await shot('08-dark-playing');

// Speed to max and let it finish.
await page.evaluate(() => [...document.querySelector('#reader-host').shadowRoot.querySelectorAll('.seg[data-key=theme] button')][0]?.click());
for (let k = 0; k < 40; k++) await page.keyboard.press('ArrowUp');
await page.waitForFunction(() => document.querySelector('#reader-host').shadowRoot.querySelector('.root').dataset.state === 'ended', null, { timeout: 60000 });
await page.waitForTimeout(500);
await shot('09-recap');

// Close and come back: the library remembers it.
await page.evaluate(() => document.querySelector('#reader-host').shadowRoot.querySelector('.recap [data-act=close]').click());
await page.waitForTimeout(300);
assert.equal(await page.isVisible('#library-section'), true);
await shot('10-home-library');

// A whole page pasted as text: reading starts at the article's title, not the site's menus.
{
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url);
  await p.fill('#input', fs.readFileSync('tests/sample-diplo.txt', 'utf8'));
  await p.click('#read');
  const host = 'document.querySelector("#reader-host").shadowRoot';
  await p.waitForFunction(`${host}?.querySelector('.root')?.dataset.state === 'playing'`, null, { timeout: 5000 });
  assert.equal(await p.evaluate(`${host}.querySelector('.word').textContent`), 'Il', 'first word of the title');
  assert.equal(await p.evaluate(`${host}.querySelector('.doc-title').textContent`), 'Il ne pourra en rester qu’une');
  const paras = await p.evaluate(`[...${host}.querySelectorAll('.article p, .article h2')].map((e) => e.textContent)`);
  assert.ok(!paras.some((t) => /Aller au contenu|Mentions légales|Faire un don/.test(t)), 'no menus or footer');

  // Pausing stops on the word that was on screen a moment before the key press,
  // and ▶ resumes exactly there.
  await p.evaluate(`(() => {
    window.__shown = [];
    new MutationObserver(() => __shown.push({ w: ${host}.querySelector('.word').textContent, t: performance.now() }))
      .observe(${host}.querySelector('.word'), { childList: true, characterData: true, subtree: true });
    addEventListener('keydown', (e) => (window.__keyAt = e.timeStamp), true);
  })()`);
  await p.waitForTimeout(2500);
  await p.keyboard.press(' ');
  await p.waitForTimeout(300);
  const expected = await p.evaluate(() => __shown.filter((s) => s.t <= __keyAt - 250).at(-1).w);
  await p.keyboard.press(' ');
  await p.waitForTimeout(30);
  assert.equal(await p.evaluate(`${host}.querySelector('.word').textContent`), expected, 'resumes at the word seen before pausing');
  await p.close();
}

// Pausing by touch: the tap only pauses, wherever it lands. It must not also act on
// what appears under the finger (a word, the position slider, a button).
await Promise.all(
  ['text', 'input[type=range]', '[data-act=play]', '[data-act=close]', '[data-act=next]'].map(async (under) => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'fr-FR' });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(url);
    await p.fill('#input', fs.readFileSync('tests/sample-fr.txt', 'utf8'));
    await p.tap('#read');
    const host = 'document.querySelector("#reader-host").shadowRoot';
    await p.waitForFunction(`${host}?.querySelector('.root')?.dataset.state === 'playing'`, null, { timeout: 5000 });
    await p.waitForTimeout(3000);
    const at = await p.evaluate(`(() => {
      const range = ${host}.querySelector('input[type=range]');
      window.__seeks = 0;
      range.addEventListener('input', () => __seeks++);
      ${host}.querySelector('.article').addEventListener('click', () => __seeks++);
      if (${JSON.stringify(under)} === 'text') return { x: 300, y: 520 };
      const r = ${host}.querySelector(${JSON.stringify(under)}).getBoundingClientRect();
      return { x: r.left + r.width * 0.7, y: r.top + r.height / 2 };
    })()`);
    await p.touchscreen.tap(at.x, at.y);
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(`${host}?.querySelector('.root')?.dataset.state`), 'paused', `tap over ${under} pauses`);
    assert.equal(await p.evaluate('__seeks'), 0, `tap over ${under} does not move the cursor`);
    const i = await p.evaluate(`Number(${host}.querySelector('input[type=range]').value)`);
    assert.ok(i > 0 && i < 40, `tap over ${under} stays where reading was (${i})`);
    // Once paused, touching a word still goes there.
    if (under === 'text') {
      await p.touchscreen.tap(at.x, at.y);
      await p.waitForTimeout(300);
      assert.equal(await p.evaluate('__seeks'), 1, 'a second tap picks a word');
    }
    await c.close();
  }),
);

// Wide screen: the contents sit beside the text while paused.
const wide = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await wide.goto(url);
await wide.fill('#input', fs.readFileSync('tests/sample-fr.txt', 'utf8'));
await wide.click('#read');
await wide.waitForTimeout(2500);
await wide.keyboard.press(' ');
await wide.waitForTimeout(400);
assert.equal(await wide.evaluate(() => getComputedStyle(document.querySelector('#reader-host').shadowRoot.querySelector('.toc-dock')).visibility), 'visible');
await wide.screenshot({ path: path.join(outDir, '11-wide-paused.png') });

await browser.close();
server.close();
assert.deepEqual(errors, [], 'no console errors');
console.log('e2e ok →', outDir);
