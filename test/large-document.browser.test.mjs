import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium, firefox } from 'playwright';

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

function writeLargeTex(dir) {
  const lines = ['\\documentclass{article}', '\\begin{document}', '\\section{Large}'];
  const wrapped = 'wrapped word ';
  for (let i = 1; i <= 7000; i++) {
    if (i % 3 === 0) {
      lines.push(`Line ${i}: ${wrapped.repeat(18)}END${i}`);
    } else {
      lines.push(`L${i} short`);
    }
  }
  lines.push('\\end{document}');
  writeFileSync(path.join(dir, 'main.tex'), lines.join('\n') + '\n');
}

function waitForHttp(port) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const req = net.connect(port, '127.0.0.1');
      req.once('connect', () => {
        req.end();
        resolve();
      });
      req.once('error', () => {
        req.destroy();
        if (Date.now() - started > 10000) reject(new Error('server did not start'));
        else setTimeout(tick, 50);
      });
    };
    tick();
  });
}

async function exercise(browserType, port) {
  const browser = await browserType.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    window.__reads = 0;
    window.__afterLoadReads = null;
    const orig = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      if (this.parentElement && this.parentElement.id === 'measureDiv') window.__reads++;
      return orig.apply(this, arguments);
    };
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    const set = desc.set;
    desc.set = function (value) {
      set.call(this, value);
      if (this.id === 'codeEditor' && String(value).length > 10000 && window.__afterLoadReads == null) {
        queueMicrotask(() => {
          window.__afterLoadReads = window.__reads;
        });
      }
    };
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', desc);
  });

  try {
  const started = Date.now();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 20000 });
  await page.waitForFunction(() => (document.getElementById('codeEditor')?.value || '').includes('L1 short'), { timeout: 15000 });
  const loaded = await page.evaluate(() => ({
    reads: window.__afterLoadReads,
    len: document.getElementById('codeEditor').value.length,
  }));
  const loadMs = Date.now() - started;

  await page.click('#codeEditor', { position: { x: 80, y: 48 }, timeout: 5000 });
  const typeStarted = Date.now();
  await page.keyboard.type('Q', { delay: 0 });
  await page.waitForFunction(() => document.getElementById('codeEditor').value.includes('Q'), { timeout: 5000 });
  const typeMs = Date.now() - typeStarted;

  const scrolled = await page.evaluate(() => {
    const before = window.__reads;
    const el = document.getElementById('codeEditor');
    const t = performance.now();
    el.scrollTop = el.scrollHeight;
    return {
      ms: performance.now() - t,
      reads: window.__reads - before,
      atBottom: el.scrollTop > el.scrollHeight - el.clientHeight - 8,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
    };
  });
  await page.click('#codeEditor', { position: { x: 80, y: 48 }, timeout: 5000 });
  await page.keyboard.type('Z', { delay: 0 });
  await page.waitForFunction(() => document.getElementById('codeEditor').value.includes('Z'), { timeout: 5000 });

  await page.click('#btnToggleWrap');
  await page.click('#codeEditor', { position: { x: 80, y: 48 } });
  const wrapOffReads = await page.evaluate(() => window.__reads);
  await page.keyboard.type('W', { delay: 0 });
  await page.waitForFunction(() => document.getElementById('codeEditor').value.includes('W'), { timeout: 5000 });
  const wrapOff = await page.evaluate((before) => ({
    reads: window.__reads - before,
    has: document.getElementById('codeEditor').value.includes('W'),
    label: document.getElementById('btnToggleWrap').textContent,
  }), wrapOffReads);

  return { loadMs, typeMs, loaded, scrolled, wrapOff };
  } finally {
    await browser.close();
  }
}

test('a 7000-line document loads, scrolls, and accepts typing without measuring every line', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'latex-large-'));
  const bin = path.join(dir, 'latex-editor');
  writeLargeTex(dir);
  execFileSync('go', ['build', '-o', bin, './cmd/latex-editor'], { cwd: root, stdio: 'inherit' });
  const port = await freePort();
  const child = spawn(bin, ['-port', String(port), '-dir', dir], { stdio: 'ignore' });
  try {
    await waitForHttp(port);
    for (const [name, browserType] of browsers) {
      const result = await exercise(browserType, port);
      assert.ok(result.loaded.reads != null, `${name} did not record layout reads`);
      assert.ok(
        result.loaded.reads <= 256,
        `${name} laid out ${result.loaded.reads} lines while opening a 7000-line file`
      );
      assert.ok(result.loadMs < 8000, `${name} took ${result.loadMs}ms before the file could be typed in`);
      assert.ok(result.typeMs < 2000, `${name} keystroke took ${result.typeMs}ms`);
      assert.equal(result.scrolled.atBottom, true, `${name} could not scroll to the bottom`);
      assert.ok(result.scrolled.ms < 1000, `${name} scroll took ${result.scrolled.ms}ms`);
      assert.ok(result.scrolled.reads <= 128, `${name} scroll laid out ${result.scrolled.reads} lines`);
      assert.equal(result.wrapOff.has, true, `${name} could not type with word wrap off`);
      assert.ok(result.wrapOff.reads <= 128, `${name} wrap-off typing laid out ${result.wrapOff.reads} lines`);
      console.log(name, JSON.stringify(result));
    }
  } finally {
    child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});
