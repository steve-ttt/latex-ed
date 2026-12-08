import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium, firefox } from 'playwright';

// End-to-end: open a large, tab-heavy .tex file in the real latex-editor
// server, scroll partway down and near the bottom, click a word the overlay
// shows, type, and save with Ctrl+S.
//
// Regression guarded: the visible editor is a highlight overlay drawn over a
// transparent textarea. If the overlay is placed using line heights measured
// with different text settings than the textarea (tabs at 8 columns instead of
// the editor's 2), it drifts further from the real text the further down the
// file you go. Clicks then edit a different line than the one shown and the
// end of the file can no longer be reached.

const root = path.resolve(import.meta.dirname, '..');
const browsers = [
  ['chromium', chromium],
  ['firefox', firefox],
];

const LAST_LINE_TOKEN = 'zzlastline';
const TABBED_LINES = 1800;
// Sub-pixel rounding differs by ~1px between browsers; the regression is
// thousands of pixels.
const MAX_DRIFT_PX = 4;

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
        if (Date.now() - started > 15000) reject(new Error('server did not start'));
        else setTimeout(tick, 50);
      });
    };
    tick();
  });
}

// Letters only: the syntax highlighter wraps digits in their own <span>,
// which would split a token across text nodes.
function lineTag(i) {
  let s = '';
  for (let k = 0; k < 4; k++) {
    s = String.fromCharCode(97 + (i % 26)) + s;
    i = Math.floor(i / 26);
  }
  return 'tok' + s;
}

// ~3600 lines, 1800 of them indented with two tabs, with line lengths that
// vary so that some lines wrap with 8-column tabs but not with 2-column tabs.
function syntheticTabbedTex() {
  const lines = ['\\documentclass{article}', '\\begin{document}'];
  for (let i = 1; i <= TABBED_LINES; i++) {
    const len = 20 + ((i * 7) % 140);
    let body = lineTag(i);
    while (body.length < len) body += ' word';
    lines.push('\t\t' + body);
    lines.push('');
  }
  lines.push(`% ${LAST_LINE_TOKEN}`, '\\end{document}');
  return lines.join('\n') + '\n';
}

async function scrollTo(page, fraction) {
  // The overlay measures lines in small batches, so keep pinning the scroll
  // position until it stops moving.
  let last = -1;
  for (let i = 0; i < 12; i++) {
    const st = await page.evaluate((f) => {
      const el = document.getElementById('codeEditor');
      el.scrollTop = (el.scrollHeight - el.clientHeight) * f;
      return el.scrollTop;
    }, fraction);
    await page.waitForTimeout(400);
    if (Math.abs(st - last) < 1 && i >= 2) break;
    last = st;
  }
}

// Picks a unique line tag drawn by the overlay in the lower-middle of the
// visible editor and returns where it is on screen.
async function pickVisibleOverlayTag(page) {
  return page.evaluate(() => {
    const ta = document.getElementById('codeEditor').getBoundingClientRect();
    const walker = document.createTreeWalker(document.getElementById('highlightLayer'), NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      for (const m of t.data.matchAll(/tok[a-z]{4}/g)) {
        const r = document.createRange();
        r.setStart(t, m.index);
        r.setEnd(t, m.index + m[0].length);
        const b = r.getBoundingClientRect();
        if (b.height > 0 && b.top >= ta.top + ta.height * 0.4 && b.bottom <= ta.bottom - 4) {
          return { tag: m[0], x: b.left + 1, y: b.top + b.height / 2 };
        }
      }
    }
    return null;
  });
}

// Vertical drift between where the overlay/gutter draw each visible line and
// where the textarea actually lays that line out. The textarea's layout is
// reproduced with a hidden <div> that copies its computed text settings.
async function measureDrift(page) {
  return page.evaluate(() => {
    const ta = document.getElementById('codeEditor');
    const ln = document.getElementById('lineNumbers');
    const cs = getComputedStyle(ta);
    const mirror = document.createElement('div');
    for (const p of [
      'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing',
      'tabSize', 'textIndent', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'boxSizing',
      'whiteSpace', 'wordBreak', 'overflowWrap', 'borderTopWidth', 'borderBottomWidth',
      'borderLeftWidth', 'borderRightWidth', 'borderStyle',
    ]) mirror.style[p] = cs[p];
    Object.assign(mirror.style, {
      position: 'absolute', visibility: 'hidden', top: '0', left: '0',
      width: ta.clientWidth + 'px', height: 'auto',
    });
    document.body.appendChild(mirror);
    const lines = ta.value.split('\n');
    const textareaY = (k) => {
      mirror.textContent = '';
      mirror.appendChild(document.createTextNode(lines.slice(0, k).join('\n') + (k > 0 ? '\n' : '')));
      const marker = document.createElement('span');
      marker.textContent = '\u200b';
      mirror.appendChild(marker);
      return marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top
        - parseFloat(cs.borderTopWidth) - parseFloat(cs.paddingTop);
    };
    try {
      const lnRect = ln.getBoundingClientRect();
      const lnPad = parseFloat(getComputedStyle(ln).paddingTop);
      const taRect = ta.getBoundingClientRect();
      const drifts = [];
      for (const d of ln.children) {
        if (!/^\d+$/.test(d.textContent.trim())) continue;
        const r = d.getBoundingClientRect();
        if (r.bottom <= taRect.top || r.top >= taRect.bottom) continue;
        const k = Number(d.textContent) - 1;
        const drawnY = r.top - lnRect.top + ln.scrollTop - lnPad;
        drifts.push({ line: k + 1, drift: Math.round((drawnY - textareaY(k)) * 10) / 10 });
      }
      return drifts;
    } finally {
      mirror.remove();
    }
  });
}

async function lastLineVisibility(page) {
  return page.evaluate((token) => {
    const ta = document.getElementById('codeEditor');
    const a = ta.getBoundingClientRect();
    const walker = document.createTreeWalker(document.getElementById('highlightLayer'), NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const i = t.data.indexOf(token);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(t, i);
      r.setEnd(t, i + token.length);
      const b = r.getBoundingClientRect();
      return { inOverlay: true, visible: b.height > 0 && b.top >= a.top && b.bottom <= a.bottom };
    }
    return { inOverlay: false, visible: false };
  }, LAST_LINE_TOKEN);
}

async function exercise(browserType, port) {
  const browser = await browserType.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction((t) => (document.getElementById('codeEditor')?.value || '').includes(t), LAST_LINE_TOKEN);

    const edits = [];
    for (const [where, fraction] of [['middle', 0.5], ['near bottom', 0.9]]) {
      await scrollTo(page, fraction);
      const pick = await pickVisibleOverlayTag(page);
      assert.ok(pick, `no line tag visible in the overlay at the ${where} of the file`);
      const marker = `mk${edits.length}q`;
      await page.mouse.click(pick.x, pick.y);
      await page.keyboard.type(marker);
      await page.waitForFunction((m) => document.getElementById('codeEditor').value.includes(m), marker);
      const drifts = await measureDrift(page);
      edits.push({ where, clickedTag: pick.tag, marker, drifts });
    }

    await scrollTo(page, 1);
    const bottom = { ...(await lastLineVisibility(page)), drifts: await measureDrift(page) };

    const saved = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/api/files/content'),
      { timeout: 15000 }
    );
    await page.keyboard.press('Control+s');
    const res = await saved;
    return { edits, bottom, saveStatus: res.status(), pageErrors };
  } finally {
    await browser.close();
  }
}

function checkBrowser(name, r, file, original) {
  assert.deepEqual(r.pageErrors, [], `${name}: page errors`);
  assert.equal(r.saveStatus, 200, `${name}: Ctrl+S did not save`);

  const saved = readFileSync(file, 'utf8');
  const savedLines = saved.split('\n');
  for (const e of r.edits) {
    const hits = savedLines.filter((l) => l.includes(e.marker));
    assert.equal(hits.length, 1, `${name}: marker ${e.marker} typed at the ${e.where} appears ${hits.length} times in the saved file`);
    assert.ok(
      hits[0].replace(e.marker, '').includes(e.clickedTag),
      `${name}: at the ${e.where}, clicked the line showing ${e.clickedTag} but the saved file has ${e.marker} on "${hits[0].trim().slice(0, 60)}"`
    );
  }
  let restored = saved;
  for (const e of r.edits) restored = restored.replace(e.marker, '');
  assert.equal(restored, original, `${name}: saving changed content other than the typed markers`);

  for (const e of [...r.edits, { where: 'bottom', drifts: r.bottom.drifts }]) {
    assert.ok(e.drifts.length > 0, `${name}: no visible lines to compare at the ${e.where}`);
    const worst = e.drifts.reduce((a, b) => (Math.abs(b.drift) > Math.abs(a.drift) ? b : a));
    assert.ok(
      Math.abs(worst.drift) <= MAX_DRIFT_PX,
      `${name}: at the ${e.where}, the overlay/gutter draws line ${worst.line} ${worst.drift}px away from where the textarea has it`
    );
  }
  assert.ok(r.bottom.visible, `${name}: the last line of the file is not visible in the overlay when scrolled to the bottom`);
  console.log(`${name}: ok`, JSON.stringify({
    edits: r.edits.map((e) => `${e.where}: clicked ${e.clickedTag}`),
    maxDrift: Math.max(...[...r.edits, r.bottom].flatMap((e) => e.drifts.map((d) => Math.abs(d.drift)))),
  }));
}

test('a large tab-heavy .tex file stays editable and saves what was clicked, in Chromium and Firefox', { timeout: 300000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'latex-e2e-'));
  const bin = path.join(dir, 'latex-editor');
  const file = path.join(dir, 'main.tex');
  const original = syntheticTabbedTex();
  writeFileSync(file, original);
  execFileSync('go', ['build', '-o', bin, './cmd/latex-editor'], { cwd: root, stdio: 'inherit' });
  const port = await freePort();
  const child = spawn(bin, ['-port', String(port), '-dir', dir], { stdio: 'ignore' });
  try {
    await waitForHttp(port);
    const failures = [];
    for (const [name, browserType] of browsers) {
      writeFileSync(file, original);
      try {
        const r = await exercise(browserType, port);
        checkBrowser(name, r, file, original);
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, failures.map((e) => e.message).join('\n'));
  } finally {
    child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});
