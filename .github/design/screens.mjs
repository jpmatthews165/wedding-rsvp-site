// QA screenshots for the design-change workflow (.github/workflows/design-change.yml).
//
//   node .github/design/screens.mjs <built dist folder> <output folder> <label>
//
// Serves the built site locally, opens it at desktop (1280px) and phone (390px)
// sizes with the live published content, scrolls through once so every
// reveal-on-scroll animation has run, then saves the page top to bottom as
// viewport-sized screenshots: <label>-desktop-01.png, <label>-phone-01.png, …
// Page errors and failed requests are appended to <output>/../screens.txt.
// Playwright is installed outside the repo; PW_DIR points at that install.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';

const [distArg, outArg, label = 'after'] = process.argv.slice(2);
if (!distArg || !outArg) { console.error('usage: screens.mjs <dist> <out> <label>'); process.exit(2); }
const dist = resolve(distArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const notesFile = join(dirname(out), 'screens.txt');
const note = (line) => appendFileSync(notesFile, `${line}\n`);

const { chromium } = createRequire(join(resolve(process.env.PW_DIR || '.'), 'noop.js'))('playwright');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html'); // SPA fallback
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const DEVICES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, max: 14 },
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, max: 20 },
];

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined }); // PW_CHROMIUM: local testing only
try {
  for (const d of DEVICES) {
    const context = await browser.newContext({ viewport: d.viewport, isMobile: !!d.isMobile, hasTouch: !!d.hasTouch, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const tag = `[${label} ${d.name}]`;
    page.on('pageerror', (e) => note(`${tag} page error: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') note(`${tag} console error: ${m.text().slice(0, 300)}`); });
    page.on('requestfailed', (r) => note(`${tag} failed to load: ${r.url().slice(0, 200)} (${r.failure()?.errorText})`));

    try {
      await page.goto(base, { waitUntil: 'networkidle', timeout: 45000 });
    } catch (e) {
      note(`${tag} page did not finish loading: ${e.message.split('\n')[0]}`);
    }
    await page.waitForTimeout(1500);

    // Scroll through once so reveal-on-scroll content is shown, then back to the top.
    const vh = d.viewport.height;
    let height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += Math.round(vh / 2)) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(250);
      height = await page.evaluate(() => document.documentElement.scrollHeight);
    }
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(600);

    height = await page.evaluate(() => document.documentElement.scrollHeight);
    const count = Math.min(d.max, Math.ceil(height / vh));
    for (let i = 0; i < count; i++) {
      await page.evaluate((top) => window.scrollTo(0, top), i * vh);
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(out, `${label}-${d.name}-${String(i + 1).padStart(2, '0')}.png`) });
    }
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    if (wide) note(`${tag} the page is wider than the screen (sideways scrolling).`);
    note(`${tag} ${count} screenshot(s), page height ${height}px${count * vh < height ? ' (bottom not captured)' : ''}.`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
