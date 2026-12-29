import test from "node:test";
import assert from "node:assert/strict";

import {
  cellValuesForOrder,
  moveInArray,
  resizeColumnBoundary
} from "../src/table-model.js";
import {
  bindColumnResize,
  columnDragOptions,
  isResizeHandleEvent
} from "../src/table-drag.js";

test("moves an array item forward to the target index", () => {
  assert.deepEqual(moveInArray(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
});

test("moves an array item backward to the target index", () => {
  assert.deepEqual(moveInArray(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
});

test("returns the original order when indices are equal", () => {
  assert.deepEqual(moveInArray(["a", "b", "c"], 1, 1), ["a", "b", "c"]);
});

test("returns cell values in the persisted column order", () => {
  const message = { time: "10:00", title: "标题", message: "内容" };
  assert.deepEqual(
    cellValuesForOrder(["time", "message", "title"], message),
    ["10:00", "内容", "标题"]
  );
});

test("column drag uses fallback drag instead of native HTML5 drag", () => {
  assert.equal(columnDragOptions(() => {}).forceFallback, true);
});

test("resize handle events are excluded from column drag", () => {
  const resizeTarget = {
    closest: (selector) => (selector === ".resize-handle" ? {} : null),
  };
  const headerTarget = { closest: () => null };
  assert.equal(isResizeHandleEvent({ target: resizeTarget }), true);
  assert.equal(isResizeHandleEvent({ target: headerTarget }), false);
});

test("resizes adjacent columns while keeping the total width unchanged", () => {
  assert.deepEqual(resizeColumnBoundary(200, 300, 40, 80, 100), {
    current: 240,
    next: 260,
  });
});

test("stops growing when the adjacent column reaches its minimum", () => {
  assert.deepEqual(resizeColumnBoundary(200, 110, 40, 80, 100), {
    current: 210,
    next: 100,
  });
});

test("stops shrinking at the current column minimum", () => {
  assert.deepEqual(resizeColumnBoundary(100, 300, -30, 80, 100), {
    current: 80,
    next: 320,
  });
});

test("resizes the last column independently when there is no next column", () => {
  assert.deepEqual(resizeColumnBoundary(200, null, 30, 80, null), {
    current: 230,
    next: null,
  });
});

function createFakeTarget() {
  const listeners = new Map();
  const captured = new Set();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event);
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    setPointerCapture(id) {
      captured.add(id);
    },
    hasPointerCapture(id) {
      return captured.has(id);
    },
    releasePointerCapture(id) {
      captured.delete(id);
    }
  };
}

test("column resize resets cleanly after pointercancel and allows subsequent drags", () => {
  const handle = createFakeTarget();
  const doc = createFakeTarget();
  const win = createFakeTarget();
  const moves = [];
  const ends = [];

  const controller = bindColumnResize(handle, {
    doc,
    win,
    onStart: (e) => ({ startX: e.clientX }),
    onMove: (e, s) => moves.push(e.clientX - s.startX),
    onEnd: (result) => ends.push(result)
  });

  handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 100 });
  assert.equal(controller.isResizing(), true);
  assert.equal(handle.hasPointerCapture(1), true);

  // Unrelated pointer is ignored
  doc.dispatch("pointermove", { pointerId: 2, clientX: 999 });
  assert.deepEqual(moves, []);

  doc.dispatch("pointermove", { pointerId: 1, clientX: 120 });
  assert.deepEqual(moves, [20]);

  // Gesture interrupted by pointercancel
  doc.dispatch("pointercancel", { pointerId: 1 });
  assert.equal(controller.isResizing(), false);
  assert.equal(handle.hasPointerCapture(1), false);
  assert.equal(doc.listenerCount("pointermove"), 0);
  assert.equal(doc.listenerCount("pointerup"), 0);
  assert.equal(doc.listenerCount("pointercancel"), 0);
  assert.equal(win.listenerCount("blur"), 0);
  assert.equal(ends.length, 1);
  assert.equal(ends[0].committed, false);
  assert.equal(ends[0].moved, true);

  // Subsequent drag works normally
  handle.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 200 });
  assert.equal(controller.isResizing(), true);
  doc.dispatch("pointerup", { pointerId: 3 });
  assert.equal(controller.isResizing(), false);
  assert.equal(ends.length, 2);
  assert.equal(ends[1].committed, true);
  assert.equal(ends[1].moved, false);
});

test("column resize resets on window blur and ignores non-primary buttons", () => {
  const handle = createFakeTarget();
  const doc = createFakeTarget();
  const win = createFakeTarget();
  const ends = [];

  const controller = bindColumnResize(handle, {
    doc,
    win,
    onStart: () => ({}),
    onEnd: (result) => ends.push(result)
  });

  handle.dispatch("pointerdown", { button: 2, pointerId: 1, clientX: 50 });
  assert.equal(controller.isResizing(), false);

  handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 50 });
  assert.equal(controller.isResizing(), true);
  win.dispatch("blur");
  assert.equal(controller.isResizing(), false);
  assert.equal(doc.listenerCount("pointermove"), 0);
  assert.equal(ends.length, 1);
  assert.equal(ends[0].committed, false);
});
