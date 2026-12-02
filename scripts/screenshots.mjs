// Capture dashboard screenshots with a local Chrome (used for README images and visual checks).
//   KH_URL=http://localhost:8095 KH_EMAIL=... KH_PASSWORD=... node scripts/screenshots.mjs [outDir]
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const base = process.env.KH_URL ?? 'http://localhost:8095';
const out = process.argv[2] ?? 'docs/screenshots';
const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
const errors = [];
let page = await openPage();

async function openPage() {
  const p = await browser.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return p;
}

async function shot(name, path, { width = 1360, height = 860, mobile = false, after } = {}) {
  // A fresh tab per capture: a long-lived tab accumulates live-update connections.
  await page.close();
  page = await openPage();
  await page.setViewport({ width, height, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile });
  // Not networkidle: the live-update stream (SSE) keeps a connection open.
  await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
  await new Promise((r) => setTimeout(r, 1500));
  if (after) await after();
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: !mobile });
  console.log(`saved ${out}/${name}.png`);
}

await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
const res = await page.evaluate(
  async (email, password) =>
    (
      await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
    ).status,
  process.env.KH_EMAIL,
  process.env.KH_PASSWORD,
);
if (res !== 200) throw new Error(`login failed: ${res}`);

const devices = await page.evaluate(async () => (await fetch('/api/devices')).json());
const first = devices[0]?.id;

const clickTab = (label) => async () => {
  await page.evaluate(
    (l) => [...document.querySelectorAll('.tabs button')].find((b) => b.textContent === l)?.click(),
    label,
  );
  await new Promise((r) => setTimeout(r, 1200));
};

await shot('devices', '/');
await shot('devices-mobile', '/', { width: 390, height: 844, mobile: true });
if (first) {
  await shot('device', `/devices/${first}`);
  await shot('device-live', `/devices/${first}`, { after: clickTab('Live view') });
  await shot('device-history', `/devices/${first}`, { after: clickTab('History') });
  await shot('device-control', `/devices/${first}`, { after: clickTab('Control') });
  await shot('device-config', `/devices/${first}`, { after: clickTab('Configuration') });
  await shot('device-mobile', `/devices/${first}`, { width: 390, height: 844, mobile: true });
}
await shot('enroll-setup-qr', '/', {
  after: async () => {
    await page.evaluate(() =>
      [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Add device'))?.click(),
    );
    await new Promise((r) => setTimeout(r, 500));
    await page.evaluate(() => document.querySelector('.modal input[type=checkbox]')?.click());
    await new Promise((r) => setTimeout(r, 500));
  },
});
for (const p of ['groups', 'profiles', 'apks', 'schedules', 'alerts', 'activity', 'users', 'settings'])
  await shot(p, `/${p}`);

await browser.close();
if (errors.length) {
  console.log('Browser errors:');
  for (const e of errors) console.log(' -', e);
  process.exitCode = 1;
}
