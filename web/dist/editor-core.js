// ==============================================================================
// LaTeX-Ed - Editor Core Performance Components
// ==============================================================================
// Clean Code architecture for editor performance optimization:
// - LineHeightCache: Caches measured line heights to prevent DOM layout thrashing.
// - RenderScheduler: Decouples input events from expensive DOM operations using rAF.
// - GutterRenderer: Formats and batches line number updates cleanly.
// ==============================================================================

(function(root, factory) {
  'use strict';
  var api = factory();
  // Publish on the global even when Node loads this file as CommonJS.
  // Without web/package.json {"type":"module"}, an ESM test import takes
  // the module.exports branch and used to leave globalThis.EditorCore unset,
  // so the editor tests crashed before any test ran.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.EditorCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  /**
   * LineHeightCache
   * Caches line heights to prevent repetitive getBoundingClientRect layout reflows.
   * Single Responsibility: Tracks line string -> height mappings for a given container width.
   */
  class LineHeightCache {
    constructor({ defaultLineHeight = 20 } = {}) {
      this.defaultLineHeight = defaultLineHeight;
      this.currentWidth = 0;
      this.cache = new Map();
    }

    setWidth(width) {
      if (this.currentWidth !== width) {
        this.currentWidth = width;
        this.invalidateAll();
      }
    }

    invalidateAll() {
      this.cache.clear();
    }

    size() {
      return this.cache.size;
    }

    has(line) {
      return this.cache.has(line);
    }

    get(line) {
      return this.cache.has(line) ? this.cache.get(line) : this.defaultLineHeight;
    }

    set(line, height) {
      const h = (typeof height === 'number' && height > 0) ? height : this.defaultLineHeight;
      this.cache.set(line, h);
      return h;
    }

    /**
     * Resolves heights for all given lines.
     * Reuses cached measurements and only invokes measureFn for uncached lines.
     * @param {string[]} lines
     * @param {function(string[]): number[]} measureFn
     * @returns {number[]}
     */
    getLineHeights(lines, measureFn) {
      if (!Array.isArray(lines) || lines.length === 0) {
        return [];
      }

      const uncachedLines = [];
      const uncachedIndices = [];
      const resultHeights = new Array(lines.length);

      // 1. Identify which lines need measurement
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        if (this.cache.has(lineText)) {
          resultHeights[i] = this.cache.get(lineText);
        } else {
          uncachedLines.push(lineText);
          uncachedIndices.push(i);
        }
      }

      // 2. Measure uncached lines in a single batch
      if (uncachedLines.length > 0 && typeof measureFn === 'function') {
        const measuredHeights = measureFn(uncachedLines);
        for (let j = 0; j < uncachedLines.length; j++) {
          const text = uncachedLines[j];
          const height = measuredHeights[j] || this.defaultLineHeight;
          this.cache.set(text, height);
          resultHeights[uncachedIndices[j]] = height;
        }
      }

      // 3. Fallback fill if any line wasn't populated
      for (let k = 0; k < resultHeights.length; k++) {
        if (resultHeights[k] === undefined) {
          resultHeights[k] = this.defaultLineHeight;
        }
      }

      return resultHeights;
    }
  }

  /**
   * RenderScheduler
   * Batches and defers DOM updates to animation frames.
   * Single Responsibility: Ensures user typing in <textarea> is never blocked by layout or highlighting.
   */
  class RenderScheduler {
    constructor({
      debounceMs = 30,
      requestFrame = (fn) => (typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(fn) : setTimeout(fn, 16)),
      cancelFrame = (id) => (typeof cancelAnimationFrame !== 'undefined' ? cancelAnimationFrame(id) : clearTimeout(id))
    } = {}) {
      this.debounceMs = debounceMs;
      this.requestFrame = requestFrame;
      this.cancelFrame = cancelFrame;

      this.pendingTask = null;
      this.debounceTimer = null;
      this.frameId = null;
    }

    schedule(task) {
      this.pendingTask = task;

      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (this.frameId !== null) {
        this.cancelFrame(this.frameId);
        this.frameId = null;
      }

      if (this.debounceMs <= 0) {
        this.frameId = this.requestFrame(() => {
          this.frameId = null;
          this.flush();
        });
        return;
      }

      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.frameId = this.requestFrame(() => {
          this.frameId = null;
          this.flush();
        });
      }, this.debounceMs);
    }

    flush() {
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (this.frameId !== null) {
        this.cancelFrame(this.frameId);
        this.frameId = null;
      }

      if (typeof this.pendingTask === 'function') {
        const task = this.pendingTask;
        this.pendingTask = null;
        task();
      }
    }

    cancel() {
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      if (this.frameId !== null) {
        this.cancelFrame(this.frameId);
        this.frameId = null;
      }
      this.pendingTask = null;
    }

    isPending() {
      return this.pendingTask !== null;
    }
  }

  /**
   * GutterRenderer
   * Generates line numbers gutter HTML.
   * Single Responsibility: Formats lines with height and error indicators, avoiding redundant DOM replacements.
   */
  class GutterRenderer {
    constructor({ defaultLineHeight = 20 } = {}) {
      this.defaultLineHeight = defaultLineHeight;
    }

    buildGutterHtml(lineHeights, errorLineSet = new Set(), startIndex = 0, topOffset = 0, bottomOffset = 0) {
      if (!Array.isArray(lineHeights) || lineHeights.length === 0) {
        return `<div class="" style="height:${this.defaultLineHeight}px;line-height:${this.defaultLineHeight}px;">1</div>`;
      }

      let html = '';
      if (topOffset > 0) {
        html += `<div style="height:${topOffset}px;"></div>`;
      }

      for (let i = 0; i < lineHeights.length; i++) {
        const lineNum = startIndex + i + 1;
        const height = lineHeights[i] || this.defaultLineHeight;
        const isError = errorLineSet && errorLineSet.has(lineNum);
        const className = isError ? 'err-line' : '';
        html += `<div class="${className}" style="height:${height}px;line-height:${this.defaultLineHeight}px;">${lineNum}</div>`;
      }

      if (bottomOffset > 0) {
        html += `<div style="height:${bottomOffset}px;"></div>`;
      }

      return html;
    }

    shouldUpdate(newHtml, currentHtml) {
      return newHtml !== currentHtml;
    }
  }

  /**
   * ViewportCalculator
   * Computes visible line ranges and layout offsets for viewport windowing / virtualization.
   * Single Responsibility: Maps (lineHeights, scrollTop, clientHeight) -> (startIndex, endIndex, topOffset, bottomOffset, totalHeight).
   */
  class ViewportCalculator {
    constructor({ overscan = 5, defaultLineHeight = 20 } = {}) {
      this.overscan = overscan;
      this.defaultLineHeight = defaultLineHeight;
    }

    compute(lineHeights, scrollTop, clientHeight) {
      if (!Array.isArray(lineHeights) || lineHeights.length === 0) {
        return {
          startIndex: 0,
          endIndex: 0,
          topOffset: 0,
          bottomOffset: 0,
          totalHeight: 0
        };
      }

      const totalLines = lineHeights.length;
      const safeScrollTop = Math.max(0, scrollTop || 0);
      const safeClientHeight = Math.max(1, clientHeight || 600);
      const viewportBottom = safeScrollTop + safeClientHeight;

      let currentY = 0;
      let firstVisible = -1;
      let lastVisible = -1;

      for (let i = 0; i < totalLines; i++) {
        const h = lineHeights[i] || this.defaultLineHeight;
        const lineTop = currentY;
        const lineBottom = currentY + h;

        if (firstVisible === -1 && lineBottom > safeScrollTop) {
          firstVisible = i;
        }
        if (firstVisible !== -1 && lineTop < viewportBottom) {
          lastVisible = i;
        }

        currentY = lineBottom;
      }

      const totalHeight = currentY;

      if (firstVisible === -1) firstVisible = 0;
      if (lastVisible === -1) lastVisible = Math.max(0, totalLines - 1);

      const startIndex = Math.max(0, firstVisible - this.overscan);
      const endIndex = Math.min(totalLines, lastVisible + 1 + this.overscan);

      let topOffset = 0;
      for (let i = 0; i < startIndex; i++) {
        topOffset += lineHeights[i] || this.defaultLineHeight;
      }

      let bottomOffset = 0;
      for (let i = endIndex; i < totalLines; i++) {
        bottomOffset += lineHeights[i] || this.defaultLineHeight;
      }

      return {
        startIndex,
        endIndex,
        topOffset,
        bottomOffset,
        totalHeight
      };
    }

    // Pixel offset of the line at lineIndex (0-based). Sums measured heights
    // so a wrapped line is not treated as 20px.
    offsetBeforeLine(lineHeights, lineIndex) {
      if (!Array.isArray(lineHeights) || lineIndex <= 0) {
        return 0;
      }
      const last = Math.min(lineIndex, lineHeights.length);
      let y = 0;
      for (let i = 0; i < last; i++) {
        const h = lineHeights[i];
        y += (typeof h === 'number' && h > 0) ? h : this.defaultLineHeight;
      }
      return y;
    }

    shouldUpdateOnScroll(scrollTop, clientHeight, lastViewport, lineHeights) {
      if (!lastViewport || lastViewport.startIndex === undefined) return true;
      if (!Array.isArray(lineHeights) || lineHeights.length === 0) return true;

      const safeScrollTop = Math.max(0, scrollTop || 0);
      const safeClientHeight = Math.max(1, clientHeight || 600);
      const viewportBottom = safeScrollTop + safeClientHeight;

      const topBufferBoundary = lastViewport.topOffset;
      const bottomBufferBoundary = lastViewport.totalHeight - lastViewport.bottomOffset;

      if (safeScrollTop < topBufferBoundary || viewportBottom > bottomBufferBoundary) {
        return true;
      }

      return false;
    }
  }

  // Place the window from cached line heights. Measure at most `measureBudget`
  // uncached lines per call: the ones on screen, then the earliest lines still
  // missing above them. Measuring every line here freezes a multi-thousand-line
  // file; leaving the lines above the window at the default 20px forever puts
  // the gutter a line off once those lines wrap. Callers repeat until pending
  // is 0 so the cache fills without a single layout of the whole document.
  function layoutWrappedDocument(lines, measureFn, scrollTop, clientHeight, options) {
    const opts = options || {};
    const defaultLineHeight = opts.defaultLineHeight || 20;
    const overscan = opts.overscan == null ? 8 : opts.overscan;
    const budget = opts.measureBudget == null ? 64 : opts.measureBudget;
    const cache = opts.cache || new LineHeightCache({ defaultLineHeight });
    if (opts.width) cache.setWidth(opts.width);
    const calc = opts.calculator || new ViewportCalculator({ overscan, defaultLineHeight });

    if (!Array.isArray(lines) || lines.length === 0) {
      const empty = calc.compute([], scrollTop, clientHeight);
      empty.lineHeights = [];
      empty.pending = 0;
      return empty;
    }

    const lineHeights = new Array(lines.length);
    const missing = [];
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i];
      if (cache.has(text)) {
        lineHeights[i] = cache.get(text);
      } else {
        lineHeights[i] = defaultLineHeight;
        missing.push(i);
      }
    }

    let vp = calc.compute(lineHeights, scrollTop, clientHeight);

    if (missing.length > 0 && budget > 0 && typeof measureFn === 'function') {
      const chosen = [];
      const chosenSet = new Set();
      const take = (index) => {
        if (chosen.length >= budget || chosenSet.has(index)) return;
        if (cache.has(lines[index])) return;
        chosenSet.add(index);
        chosen.push(index);
      };
      const start = vp.startIndex || 0;
      const end = vp.endIndex == null ? lines.length : vp.endIndex;
      for (let i = start; i < end; i++) take(i);
      for (let k = 0; k < missing.length && chosen.length < budget; k++) take(missing[k]);

      if (chosen.length > 0) {
        const measured = measureFn(chosen.map((index) => lines[index])) || [];
        for (let j = 0; j < chosen.length; j++) {
          lineHeights[chosen[j]] = cache.set(lines[chosen[j]], measured[j]);
        }
        for (let i = 0; i < lines.length; i++) {
          if (cache.has(lines[i])) lineHeights[i] = cache.get(lines[i]);
        }
        vp = calc.compute(lineHeights, scrollTop, clientHeight);
      }
    }

    let pending = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!cache.has(lines[i])) pending++;
    }
    vp.lineHeights = lineHeights;
    vp.pending = pending;
    return vp;
  }

  // One highlight row per gutter row. A trailing empty line needs a line box
  // (a space after the newline), not another newline.
  function highlightSourceForLines(lines) {
    const text = Array.isArray(lines) ? lines.join('\n') : '';
    if (text.endsWith('\n')) return text + ' ';
    return text;
  }

  return {
    LineHeightCache,
    RenderScheduler,
    GutterRenderer,
    ViewportCalculator,
    layoutWrappedDocument,
    highlightSourceForLines
  };
});
