// Draws the link-preview picture (1200x630) from tools/og/og-image.html with the slogan given.
// Usage: node tools/make-og-image.mjs "First line.|Second line." app/public/og-image-v2.png  (| = new line)
// Uses the Playwright that comes with the cloud sessions (or `npx playwright install chromium` on a Mac).
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const [tag, out] = process.argv.slice(2);
if (!tag || !out) { console.error('usage: node tools/make-og-image.mjs "<slogan>" <out.png>'); process.exit(1); }
const exe = process.env.CHROME_PATH;
const b = await chromium.launch(exe ? { executablePath: exe } : {});
const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
const url = pathToFileURL(path.resolve('tools/og/og-image.html')).href + '?tag=' + encodeURIComponent(tag);
await p.goto(url);
await p.evaluate(() => document.fonts.ready);
await p.screenshot({ path: out });
await b.close();
console.log('wrote', out);
