// Re-render the three gate screenshots from the shipped dashboard in a real
// headless browser (no PIL mock): 1-board, 2-detail (top row), 3-filtered
// (Risk Curators + watchlist only). The dashboard's own hash deep-link sets
// the detail/filtered states, so the shots are reproducible from the files.
// Usage: node scripts/shots.mjs [--dash <dir>] [--out <dir>] [--top <slug>]
// Chrome: /opt/meta-chromium/chrome, else the Playwright cache build, else
// `chromium` / `google-chrome` on PATH.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const dashDir = arg('--dash') ?? join(ROOT, '..', 'dashboard');
const outDir = arg('--out') ?? join(ROOT, '..', 'screenshots');
const topSlug = arg('--top') ?? 'sentora-curator';
const detailSlug = arg('--detail') ?? 'usdd'; // flagged row: shows the flag banner + CDP mint plan

const candidates = [
  join(process.env.HOME ?? '', '.cache', 'ms-playwright', 'chromium-1255', 'chrome-linux64', 'chrome'),
  '/opt/meta-chromium/chrome',
  'chromium', 'chromium-browser', 'google-chrome',
];
const chrome = candidates.find((c) => existsSync(c));
if (!chrome) throw new Error('no Chromium found');
mkdirSync(outDir, { recursive: true });
const page = `file://${dashDir}/index.html`;
const shots = [
  ['1-board.png', page],
  ['2-detail.png', `${page}#slug=${detailSlug}`],
  ['3-filtered.png', `${page}#cat=Risk%20Curators&watch=1`],
];
for (const [name, url] of shots) {
  const out = join(outDir, name);
  execFileSync(chrome, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--window-size=1440,900', '--virtual-time-budget=8000',
    `--screenshot=${out}`, url,
  ], { stdio: 'ignore', timeout: 120000 });
  const { size } = statSync(out);
  console.log(`${name}: ${size} bytes`);
  if (size > 512 * 1024) throw new Error(`${name} is over the 512 KiB gate cap`);
}
console.log('screenshots written to', outDir);
