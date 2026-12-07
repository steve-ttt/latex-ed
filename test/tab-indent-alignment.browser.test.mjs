import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium, firefox } from 'playwright';

// The textarea is transparent; what the user sees is the highlight overlay,
// placed by measured line heights. If a line is measured with different text
// layout than the textarea uses (here: tab width), the overlay drifts away
// from the textarea. Clicking a word then puts the caret on another line and
// the end of the file can't be reached.

const root = path.resolve(import.meta.dirname, '..');
const browsers = [
  ['chromium', chromium],
  ['firefox', firefox],
];

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitForHttp(port) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const req = net.connect(port, '127.0.0.1');
      req.once('connect', () => { req.end(); resolve(); });
      req.once('error', () => {
        req.destroy();
        if (Date.now() - started > 10000) reject(new Error('server did not start'));
        else setTimeout(tick, 50);
      });
    };
    tick();
  });
}

// Tab-indented lines of many lengths, so at any editor width some of them
// wrap with 8-column tabs but not with the editor's 2-column tabs.
function writeTabbedTex(dir) {
  const lines = ['\\documentclass{article}', '\\begin{document}'];
  for (let i = 1; i <= 1200; i++) {
    const len = 20 + ((i * 7) % 140);
    let body = `\\item w${i}`;
    while (body.length < len) body += ' word';
    lines.push('\t\t' + body);
    lines.push('');
  }
  lines.push('\\end{document}');
  writeFileSync(path.join(dir, 'main.tex'), lines.join('\n') + '\n');
}

async function clickVisibleWordAndType(page, mark) {
  const pick = await page.evaluate(() => {
    const ta = document.getElementById('codeEditor').getBoundingClientRect();
    const hl = document.getElementById('highlightLayer');
    const first = [...document.getElementById('lineNumbers').children].find((d) => /^\d+$/.test(d.textContent));
    const start = Number(first.textContent) - 1;
    const mid = ta.top + ta.height / 2;
    const walker = document.createTreeWalker(hl, NodeFilter.SHOW_TEXT);
    let before = '';
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const s = t.data;
      for (let i = 0; i < s.length; i++) {
        if (/\s/.test(s[i])) continue;
        const r = document.createRange();
        r.setStart(t, i);
        r.setEnd(t, i + 1);
        const b = r.getBoundingClientRect();
        if (b.height > 0 && b.top >= mid) {
          return { line: start + (before + s.slice(0, i)).split('\n').length, x: b.left + 1, y: b.top + b.height / 2 };
        }
      }
      before += s;
    }
    return null;
  });
  assert.ok(pick, 'no visible text in the middle of the editor');
  await page.mouse.click(pick.x, pick.y);
  await page.keyboard.type(mark);
  const typedLine = await page.evaluate((m) => {
    const v = document.getElementById('codeEditor').value;
    const i = v.indexOf(m);
    return i < 0 ? -1 : v.slice(0, i).split('\n').length;
  }, mark);
  return { seenLine: pick.line, typedLine };
}

async function exercise(browserType, port) {
  const browser = await browserType.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(10000);
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => (document.getElementById('codeEditor')?.value || '').includes('w1200'));
    // Let the batched measurement of the whole file finish.
    await page.waitForTimeout(3000);
    const results = [];
    for (const f of [0.5, 1]) {
      await page.evaluate((frac) => {
        const el = document.getElementById('codeEditor');
        el.scrollTop = (el.scrollHeight - el.clientHeight) * frac;
      }, f);
      await page.waitForTimeout(800);
      results.push({ f, ...(await clickVisibleWordAndType(page, `MARK${results.length}X`)) });
    }
    return results;
  } finally {
    await browser.close();
  }
}

test('clicking a word in a tab-indented file edits that word, down to the last line', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'latex-tabs-'));
  const bin = path.join(dir, 'latex-editor');
  writeTabbedTex(dir);
  execFileSync('go', ['build', '-o', bin, './cmd/latex-editor'], { cwd: root, stdio: 'inherit' });
  const port = await freePort();
  const child = spawn(bin, ['-port', String(port), '-dir', dir], { stdio: 'ignore' });
  try {
    await waitForHttp(port);
    for (const [name, browserType] of browsers) {
      for (const r of await exercise(browserType, port)) {
        assert.equal(
          r.typedLine,
          r.seenLine,
          `${name}: at scroll ${r.f * 100}% clicked a word on line ${r.seenLine} but typing went into line ${r.typedLine}`
        );
      }
    }
  } finally {
    child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});
