// Capture the screenshots used by the website (website/img), in dark mode, as WebP.
//   KH_URL=http://localhost:8095 KH_EMAIL=... KH_PASSWORD=... KH_DEVICE=<uuid of a device with an agent> \
//     node scripts/site-shots.mjs [outDir]
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const base = process.env.KH_URL ?? 'http://localhost:8095';
const out = process.argv[2] ?? 'website/img';
const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
let page;

async function open(path, { width = 1440, height = 900, mobile = false, dark = true } = {}) {
  if (page) await page.close();
  page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  await page.setViewport({ width, height, deviceScaleFactor: 2, isMobile: mobile });
  await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
  await sleep(1800);
}

async function save(name, opts = {}) {
  await page.screenshot({ path: `${out}/${name}.webp`, type: 'webp', quality: 82, ...opts });
  console.log(`saved ${out}/${name}.webp`);
}

const clickText = (t, sel = 'button') =>
  page.evaluate(
    (t, sel) => [...document.querySelectorAll(sel)].find((b) => b.textContent?.trim() === t)?.click(),
    t,
    sel,
  );

await open('/');
const status = await page.evaluate(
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
if (status !== 200) throw new Error(`login failed: ${status}`);

const devices = await page.evaluate(async () => (await fetch('/api/devices')).json());
const dev = process.env.KH_DEVICE ?? devices[0]?.id;
const sim = devices.find((d) => d.id !== dev)?.id ?? dev;

await open('/');
await save('devices');
await open('/', { dark: false });
await save('devices-light');
await open('/', { width: 390, height: 844, mobile: true });
await save('devices-mobile');

await open(`/devices/${dev}`);
await clickText('Live view');
await sleep(3500);
await save('live-view');

await open(`/devices/${dev}`);
await clickText('Settings');
await sleep(800);
await clickText('Test');
await sleep(2500);
const card = await page.evaluateHandle(() =>
  [...document.querySelectorAll('.card')].find((c) => c.textContent?.includes('KioskHub Agent')),
);
await card.asElement()?.scrollIntoView();
await sleep(500);
await card.asElement()?.screenshot({ path: `${out}/agent-card.webp`, type: 'webp', quality: 82 });
console.log(`saved ${out}/agent-card.webp`);

await open(`/devices/${sim}`);
await clickText('History');
await sleep(1500);
await save('history');

await open(`/devices/${sim}`);
await clickText('Control');
await sleep(1000);
await save('control');

await open(`/devices/${dev}`);
await save('device');

await open('/');
await clickText('Add device');
await sleep(600);
await clickText('Create code');
await sleep(1500);
await save('enroll');
// Revoke the code made for the picture.
await page.evaluate(async () => {
  const tokens = await (await fetch('/api/enrollment-tokens')).json();
  const t = tokens.at?.(0) ?? tokens[0];
  if (t) await fetch(`/api/enrollment-tokens/${t.id}`, { method: 'DELETE' });
});

for (const [name, path] of [
  ['profiles', '/profiles'],
  ['schedules', '/schedules'],
  ['alerts', '/alerts'],
  ['apks', '/apks'],
  ['groups', '/groups'],
]) {
  await open(path);
  await save(name);
}

await browser.close();
