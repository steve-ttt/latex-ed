import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import '../web/dist/editor-core.js';

const { LineHeightCache, RenderScheduler, GutterRenderer, ViewportCalculator } = globalThis.EditorCore;

test('LineHeightCache - returns empty array for empty lines', () => {
  const cache = new LineHeightCache();
  const result = cache.getLineHeights([], () => []);
  assert.deepEqual(result, []);
});

test('LineHeightCache - measures uncached lines in a single batch', () => {
  const cache = new LineHeightCache({ defaultLineHeight: 20 });
  let measureCallCount = 0;
  let measuredItems = [];

  const measureFn = (uncachedLines) => {
    measureCallCount++;
    measuredItems = uncachedLines;
    return uncachedLines.map(line => (line.length > 20 ? 40 : 20));
  };

  const lines = ['short line', 'this is a much longer line that wraps around', 'another short'];
  const heights = cache.getLineHeights(lines, measureFn);

  assert.equal(measureCallCount, 1, 'measureFn should be called once');
  assert.deepEqual(measuredItems, lines, 'all uncached lines should be passed to measureFn');
  assert.deepEqual(heights, [20, 40, 20]);
});

test('LineHeightCache - reuses cached line heights and only measures modified lines', () => {
  const cache = new LineHeightCache({ defaultLineHeight: 20 });
  const measureFn = (uncached) => uncached.map(line => (line.length > 20 ? 40 : 20));

  // Initial populate
  cache.getLineHeights(['line one', 'line two', 'line three'], measureFn);

  // User edits only line two
  let measureCallCount = 0;
  let measuredItems = [];
  const trackedMeasureFn = (uncached) => {
    measureCallCount++;
    measuredItems = uncached;
    return uncached.map(line => 40);
  };

  const newLines = ['line one', 'line two with new edit that wraps', 'line three'];
  const heights = cache.getLineHeights(newLines, trackedMeasureFn);

  assert.equal(measureCallCount, 1, 'should call measureFn only for the uncached line');
  assert.deepEqual(measuredItems, ['line two with new edit that wraps']);
  assert.deepEqual(heights, [20, 40, 20]);
});

test('LineHeightCache - invalidates cache when container width changes', () => {
  const cache = new LineHeightCache({ defaultLineHeight: 20 });
  cache.setWidth(500);

  let measureCalls = 0;
  const measureFn = (uncached) => {
    measureCalls++;
    return uncached.map(() => 20);
  };

  cache.getLineHeights(['alpha', 'beta'], measureFn);
  assert.equal(measureCalls, 1);

  // Same width - should be cached
  cache.setWidth(500);
  cache.getLineHeights(['alpha', 'beta'], measureFn);
  assert.equal(measureCalls, 1);

  // Different width - cache must be invalidated
  cache.setWidth(300);
  cache.getLineHeights(['alpha', 'beta'], measureFn);
  assert.equal(measureCalls, 2, 'measureFn should be called again after width change');
});

test('LineHeightCache - invalidateAll clears all stored heights', () => {
  const cache = new LineHeightCache();
  let calls = 0;
  const measureFn = (uncached) => {
    calls++;
    return uncached.map(() => 20);
  };

  cache.getLineHeights(['test line'], measureFn);
  assert.equal(calls, 1);

  cache.invalidateAll();
  cache.getLineHeights(['test line'], measureFn);
  assert.equal(calls, 2);
});

test('LineHeightCache - has and get provide clean lookup of individual line heights', () => {
  const cache = new LineHeightCache({ defaultLineHeight: 20 });
  assert.equal(cache.has('hello'), false);
  assert.equal(cache.get('hello'), 20);

  cache.getLineHeights(['hello'], () => [40]);
  assert.equal(cache.has('hello'), true);
  assert.equal(cache.get('hello'), 40);
});


test('RenderScheduler - batches and debounces rapid task calls', (t, done) => {
  let executionCount = 0;
  let executedValue = null;

  const mockRaf = (fn) => setTimeout(fn, 1);
  const scheduler = new RenderScheduler({
    debounceMs: 20,
    requestFrame: mockRaf,
    cancelFrame: clearTimeout
  });

  scheduler.schedule(() => {
    executionCount++;
    executedValue = 1;
  });

  scheduler.schedule(() => {
    executionCount++;
    executedValue = 2;
  });

  scheduler.schedule(() => {
    executionCount++;
    executedValue = 3;
  });

  assert.equal(executionCount, 0, 'should not execute synchronously');
  assert.equal(scheduler.isPending(), true);

  setTimeout(() => {
    assert.equal(executionCount, 1, 'should execute only once for batched schedules');
    assert.equal(executedValue, 3, 'should execute the latest scheduled task');
    assert.equal(scheduler.isPending(), false);
    done();
  }, 50);
});

test('RenderScheduler - flush executes pending task immediately', () => {
  let executed = false;
  const scheduler = new RenderScheduler({ debounceMs: 100 });

  scheduler.schedule(() => {
    executed = true;
  });

  assert.equal(executed, false);
  scheduler.flush();
  assert.equal(executed, true, 'flush should execute task synchronously');
  assert.equal(scheduler.isPending(), false);
});

test('RenderScheduler - cancel aborts pending task', (t, done) => {
  let executed = false;
  const scheduler = new RenderScheduler({ debounceMs: 20 });

  scheduler.schedule(() => {
    executed = true;
  });

  scheduler.cancel();
  assert.equal(scheduler.isPending(), false);

  setTimeout(() => {
    assert.equal(executed, false, 'cancelled task must not execute');
    done();
  }, 50);
});

test('GutterRenderer - builds correct HTML for lines and error states', () => {
  const renderer = new GutterRenderer({ defaultLineHeight: 20 });
  const lineHeights = [20, 40, 20];
  const errorLines = new Set([2]);

  const html = renderer.buildGutterHtml(lineHeights, errorLines);

  assert.match(html, /<div class="" style="height:20px;line-height:20px;">1<\/div>/);
  assert.match(html, /<div class="err-line" style="height:40px;line-height:20px;">2<\/div>/);
  assert.match(html, /<div class="" style="height:20px;line-height:20px;">3<\/div>/);
});

test('GutterRenderer - shouldUpdate avoids redundant DOM replacements', () => {
  const renderer = new GutterRenderer();
  assert.equal(renderer.shouldUpdate('<div>1</div>', '<div>1</div>'), false);
  assert.equal(renderer.shouldUpdate('<div>1</div>', '<div>2</div>'), true);
  assert.equal(renderer.shouldUpdate('<div>1</div>', ''), true);
});

test('GutterRenderer - respects startIndex for virtualized line numbering', () => {
  const renderer = new GutterRenderer({ defaultLineHeight: 20 });
  const lineHeights = [20, 20];
  const errorLines = new Set([11]); // Error on line 11 (startIndex 9 + index 1 + 1)

  const html = renderer.buildGutterHtml(lineHeights, errorLines, 9);

  assert.match(html, /<div class="" style="height:20px;line-height:20px;">10<\/div>/);
  assert.match(html, /<div class="err-line" style="height:20px;line-height:20px;">11<\/div>/);
});

test('GutterRenderer - prepends and appends spacer divs when topOffset and bottomOffset are provided', () => {
  const renderer = new GutterRenderer({ defaultLineHeight: 20 });
  const lineHeights = [20];
  const html = renderer.buildGutterHtml(lineHeights, new Set(), 5, 100, 200);

  assert.match(html, /^<div style="height:100px;"><\/div>/);
  assert.match(html, /<div class="" style="height:20px;line-height:20px;">6<\/div>/);
  assert.match(html, /<div style="height:200px;"><\/div>$/);
});


test('RenderScheduler - debounceMs 0 runs on next animation frame without delay', (t, done) => {
  let executed = false;
  const mockRaf = (fn) => setTimeout(fn, 1);
  const scheduler = new RenderScheduler({
    debounceMs: 0,
    requestFrame: mockRaf,
    cancelFrame: clearTimeout
  });

  scheduler.schedule(() => {
    executed = true;
  });

  assert.equal(executed, false, 'should run asynchronously via frame');
  setTimeout(() => {
    assert.equal(executed, true, 'should execute on next frame');
    done();
  }, 10);
});

test('ViewportCalculator - returns zero bounds for empty or invalid input', () => {
  const calc = new ViewportCalculator();
  const res = calc.compute([], 0, 400);
  assert.deepEqual(res, {
    startIndex: 0,
    endIndex: 0,
    topOffset: 0,
    bottomOffset: 0,
    totalHeight: 0
  });
});

test('ViewportCalculator - computes full range when all lines fit in viewport', () => {
  const calc = new ViewportCalculator({ overscan: 5, defaultLineHeight: 20 });
  // 10 lines of 20px = 200px total. clientHeight = 400px.
  const lineHeights = new Array(10).fill(20);
  const res = calc.compute(lineHeights, 0, 400);

  assert.equal(res.startIndex, 0);
  assert.equal(res.endIndex, 10);
  assert.equal(res.topOffset, 0);
  assert.equal(res.bottomOffset, 0);
  assert.equal(res.totalHeight, 200);
});

test('ViewportCalculator - calculates visible slice and offsets for scrolled uniform lines', () => {
  const calc = new ViewportCalculator({ overscan: 2, defaultLineHeight: 20 });
  // 100 lines of 20px = 2000px total.
  // scrollTop = 400 (line 20 starts at 400).
  // clientHeight = 100 (lines 20..24 are visible: 5 lines).
  // with overscan = 2:
  // startIndex = 20 - 2 = 18.
  // endIndex = 24 + 1 + 2 = 27.
  const lineHeights = new Array(100).fill(20);
  const res = calc.compute(lineHeights, 400, 100);

  assert.equal(res.startIndex, 18);
  assert.equal(res.endIndex, 27);
  assert.equal(res.topOffset, 18 * 20); // 360px
  assert.equal(res.bottomOffset, (100 - 27) * 20); // 73 * 20 = 1460px
  assert.equal(res.totalHeight, 2000);
  // Total of offsets + rendered slice height must equal totalHeight
  const sliceHeight = (res.endIndex - res.startIndex) * 20; // 9 * 20 = 180px
  assert.equal(res.topOffset + sliceHeight + res.bottomOffset, res.totalHeight);
});

test('ViewportCalculator - handles variable line heights (wrapped lines)', () => {
  const calc = new ViewportCalculator({ overscan: 1, defaultLineHeight: 20 });
  // Lines: [20, 20, 60, 20, 40, 20] -> cum: [20, 40, 100, 120, 160, 180]
  const lineHeights = [20, 20, 60, 20, 40, 20];
  // scrollTop = 50 (inside line 2, which runs 40..100)
  // clientHeight = 60 (spans 50..110, so visible lines are 2, 3)
  // overscan = 1:
  // startIndex = max(0, 2 - 1) = 1
  // endIndex = min(6, 3 + 1 + 1) = 5 (lines 1, 2, 3, 4)
  const res = calc.compute(lineHeights, 50, 60);

  assert.equal(res.startIndex, 1);
  assert.equal(res.endIndex, 5);
  assert.equal(res.topOffset, 20); // line 0
  assert.equal(res.bottomOffset, 20); // line 5
  assert.equal(res.totalHeight, 180);
});

test('ViewportCalculator - offsetBeforeLine sums measured heights, not a fixed 20px', () => {
  const calc = new ViewportCalculator({ defaultLineHeight: 20 });
  // Five wrapped lines at 40px, then short lines. Jumping to 1-based line 10
  // with five lines of context scrolls to the top of line 6 (index 5).
  const heights = [40, 40, 40, 40, 40, 20, 20, 20, 20, 20];
  const linesBefore = 10 - 5;
  const measured = calc.offsetBeforeLine(heights, linesBefore);
  const constantHeight = Math.max(0, linesBefore * 20);

  assert.equal(measured, 200);
  assert.notEqual(measured, constantHeight);
  assert.equal(calc.offsetBeforeLine(heights, 0), 0);
  assert.equal(calc.offsetBeforeLine(heights, -4), 0);
  // Uniform lines stay on the old 20px grid.
  assert.equal(calc.offsetBeforeLine(new Array(10).fill(20), 5), 100);
});

test('app.js scrolls to a line with offsetBeforeLine', () => {
  const src = fs.readFileSync(new URL('../web/dist/app.js', import.meta.url), 'utf8');
  const oldFormula = /\((?:lineNumber|lineIndex) - 5\) \* lineHeight/;
  assert.equal(
    oldFormula.test(src),
    false,
    'Do not scroll with (line - 5) * lineHeight. Word wrap is on by default and lines are not 20px. Call ViewportCalculator.offsetBeforeLine(lineHeights, linesBefore).'
  );
  assert.match(src, /offsetBeforeLine\(/);
});

test('ViewportCalculator - shouldUpdateOnScroll prevents unnecessary updates within overscan', () => {
  const calc = new ViewportCalculator({ overscan: 5, defaultLineHeight: 20 });
  const lineHeights = new Array(100).fill(20);
  const vp = calc.compute(lineHeights, 400, 200);

  // Tiny scroll of 10px within buffer should not trigger update
  assert.equal(calc.shouldUpdateOnScroll(410, 200, vp, lineHeights), false);
  assert.equal(calc.shouldUpdateOnScroll(390, 200, vp, lineHeights), false);

  // Large scroll outside buffer must trigger update
  assert.equal(calc.shouldUpdateOnScroll(100, 200, vp, lineHeights), true);
  assert.equal(calc.shouldUpdateOnScroll(800, 200, vp, lineHeights), true);
});

test('layoutWrappedDocument keeps the gutter on the wrapped text line', () => {
  assert.equal(typeof globalThis.EditorCore.layoutWrappedDocument, 'function',
    'Export layoutWrappedDocument. Measuring only the visible slice leaves a wrapped line above the window at 20px, and the gutter is then one line out of step at the bottom.');
  const lines = ['WRAP', 'a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const measure = (batch) => batch.map(line => line === 'WRAP' ? 40 : 20);
  const vp = globalThis.EditorCore.layoutWrappedDocument(lines, measure, 120, 60, {
    overscan: 0,
    defaultLineHeight: 20,
  });
  // Line 0 is 40px, the rest are 20. Scroll 120 is the start of line index 5.
  // Guessing 20px for the wrap starts the gutter at index 6 — one line off.
  assert.equal(vp.startIndex, 5);
  assert.equal(vp.topOffset, 120);
});

test('highlight text has one row per gutter line, including a trailing newline', () => {
  assert.equal(typeof globalThis.EditorCore.highlightSourceForLines, 'function');
  const lines = 'a\nb\n'.split('\n');
  const text = globalThis.EditorCore.highlightSourceForLines(lines);
  assert.equal(text.split('\n').length, lines.length, 'a trailing empty line needs a line box, not an extra line');
  const old = lines.join('\n') + '\n ';
  assert.equal(old.split('\n').length, lines.length + 1);
});

test('app.js measures every line before placing the gutter', () => {
  const src = fs.readFileSync(new URL('../web/dist/app.js', import.meta.url), 'utf8');
  assert.equal(
    /getLineHeights\(sliceLines/.test(src),
    false,
    'Do not measure only the visible slice (getLineHeights(sliceLines)). Wrapped lines above the viewport stay at 20px, so at the bottom the gutter is a line off the text. Measure the whole document with getLineHeights(lines, ...).'
  );
  assert.match(src, /getLineHeights\(lines,/);
  assert.equal(
    src.includes("isAtEnd ? '\\n '"),
    false,
    'Do not append an extra newline to the highlight slice. The trailing empty line is already in the line list; another newline draws one more row than the gutter has.'
  );
});

test('a 7000-line layout measures a bounded batch, not every line', () => {
  const { LineHeightCache, layoutWrappedDocument } = globalThis.EditorCore;
  const lines = [];
  for (let i = 0; i < 7000; i++) {
    lines.push(i % 3 === 0 ? `Line ${i}: ${'wrapped word '.repeat(24)}` : `L${i}`);
  }
  const cache = new LineHeightCache({ defaultLineHeight: 20 });
  const measure = (batch) => batch.map((line) => (line.length > 40 ? 40 : 20));

  let measured = 0;
  layoutWrappedDocument(lines, (batch) => {
    measured += batch.length;
    return measure(batch);
  }, 0, 640, { cache, measureBudget: 64, width: 520, overscan: 8, defaultLineHeight: 20 });
  assert.ok(measured <= 64, `opening the document measured ${measured} lines; a 7000-line file must not lay out every line on the first pass`);

  // A width change drops the cache. The next scroll/layout must still be bounded.
  cache.setWidth(480);
  measured = 0;
  layoutWrappedDocument(lines, (batch) => {
    measured += batch.length;
    return measure(batch);
  }, 120000, 640, { cache, measureBudget: 64, width: 480, overscan: 8, defaultLineHeight: 20 });
  assert.ok(measured <= 64, `scrolling after a width change measured ${measured} lines`);

  const opts = { cache, measureBudget: 64, width: 480, overscan: 8, defaultLineHeight: 20 };
  let vp = null;
  for (let n = 0; n < 200; n++) {
    vp = layoutWrappedDocument(lines, measure, 0, 640, opts);
    if (vp.pending === 0) break;
  }
  assert.equal(vp.pending, 0, 'the cache must eventually cover every line so the gutter can line up');
  lines[4] = lines[4] + ' edited';
  measured = 0;
  layoutWrappedDocument(lines, (batch) => {
    measured += batch.length;
    return measure(batch);
  }, 0, 640, opts);
  assert.ok(measured <= 4, `one edited line measured ${measured} lines`);
  measured = 0;
  layoutWrappedDocument(lines, (batch) => {
    measured += batch.length;
    return measure(batch);
  }, 200000, 640, opts);
  assert.equal(measured, 0, `a scroll measured ${measured} lines after the cache was warm`);
});

test('bounded measurement still lines the gutter up once heights are cached', () => {
  const { LineHeightCache, layoutWrappedDocument } = globalThis.EditorCore;
  const lines = ['WRAP', 'a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const measure = (batch) => batch.map((line) => (line === 'WRAP' ? 40 : 20));
  const cache = new LineHeightCache({ defaultLineHeight: 20 });
  let vp = null;
  for (let n = 0; n < 20; n++) {
    let batch = 0;
    vp = layoutWrappedDocument(lines, (uncached) => {
      batch = uncached.length;
      return measure(uncached);
    }, 120, 60, { cache, measureBudget: 2, overscan: 0, width: 400, defaultLineHeight: 20 });
    if (vp.pending === 0 && batch === 0) break;
  }
  assert.equal(vp.pending, 0);
  // Line 0 is 40px, the rest are 20. Scroll 120 is line index 5, not 6.
  assert.equal(vp.startIndex, 5);
  assert.equal(vp.topOffset, 120);
});

test('rebuilding the highlight reapplies the editor scroll position', () => {
  const src = fs.readFileSync(new URL('../web/dist/app.js', import.meta.url), 'utf8');
  const start = src.indexOf('function renderEditorUpdates');
  const end = src.indexOf('function updateHighlight');
  assert.ok(start >= 0 && end > start, 'renderEditorUpdates must exist');
  const render = src.slice(start, end);
  const rebuilt = render.lastIndexOf('highlightLayer.innerHTML');
  assert.ok(rebuilt >= 0, 'renderEditorUpdates must rebuild the highlight');
  const after = render.slice(rebuilt);
  assert.match(
    after,
    /highlightLayer\.scrollTop\s*=\s*codeEditor\.scrollTop/,
    'After the highlight HTML is replaced, set highlightLayer.scrollTop from the textarea again. ' +
      'The scroll listener runs while the overlay is still shorter than the document, the browser clamps that assignment, ' +
      'and the caret then moves in transparent text the overlay is not showing.'
  );
  assert.match(
    after,
    /lineNumbers\.scrollTop\s*=\s*codeEditor\.scrollTop/,
    'The gutter has to follow the same reapplied scroll or the line numbers stay on the previous page of text.'
  );
});

