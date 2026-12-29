export function isResizeHandleEvent(event) {
  return Boolean(event?.target?.closest?.(".resize-handle"));
}

export function columnDragOptions(onEnd) {
  return {
    animation: 150,
    draggable: "th",
    forceFallback: true,
    fallbackClass: "sortable-fallback",
    fallbackOnBody: true,
    filter: isResizeHandleEvent,
    ghostClass: "sortable-ghost",
    onEnd
  };
}

/**
 * Attaches a pointer-based column resize controller that always resets internal state
 * and detaches listeners on pointerup, pointercancel, lostpointercapture, or window blur.
 */
export function bindColumnResize(
  handle,
  {
    doc = globalThis.document,
    win = globalThis.window,
    onStart,
    onMove,
    onEnd
  }
) {
  let resizing = false;
  let activePointerId = null;
  let moved = false;
  let session = null;

  const stopResize = (committed) => {
    if (!resizing) return;
    const pointerId = activePointerId;
    const wasMoved = moved;
    const currentSession = session;

    resizing = false;
    activePointerId = null;
    moved = false;
    session = null;

    doc?.removeEventListener("pointermove", handleMove);
    doc?.removeEventListener("pointerup", handleUp);
    doc?.removeEventListener("pointercancel", handleCancel);
    win?.removeEventListener("blur", handleBlur);
    handle?.removeEventListener("lostpointercapture", handleCancel);

    if (pointerId != null && handle?.hasPointerCapture?.(pointerId)) {
      try {
        handle.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released by the browser.
      }
    }

    onEnd?.({ committed, moved: wasMoved, session: currentSession });
  };

  const handleMove = (event) => {
    if (!resizing) return;
    if (activePointerId != null && event.pointerId != null && event.pointerId !== activePointerId) {
      return;
    }
    moved = true;
    onMove?.(event, session);
  };

  const handleUp = (event) => {
    if (activePointerId != null && event.pointerId != null && event.pointerId !== activePointerId) {
      return;
    }
    stopResize(true);
  };

  const handleCancel = (event) => {
    if (activePointerId != null && event?.pointerId != null && event.pointerId !== activePointerId) {
      return;
    }
    stopResize(false);
  };

  const handleBlur = () => {
    stopResize(false);
  };

  const handleDown = (event) => {
    if (resizing) return;
    if (event.button != null && event.button !== 0) return;

    resizing = true;
    activePointerId = event.pointerId ?? null;
    moved = false;

    event.preventDefault?.();
    event.stopImmediatePropagation?.();

    if (activePointerId != null) {
      try {
        handle?.setPointerCapture?.(activePointerId);
      } catch {
        // Some WebViews do not support pointer capture on synthetic events.
      }
    }

    session = onStart?.(event) ?? null;

    doc?.addEventListener("pointermove", handleMove);
    doc?.addEventListener("pointerup", handleUp);
    doc?.addEventListener("pointercancel", handleCancel);
    win?.addEventListener("blur", handleBlur);
    handle?.addEventListener("lostpointercapture", handleCancel);
  };

  handle?.addEventListener("pointerdown", handleDown);

  return {
    isResizing: () => resizing,
    cancel: () => stopResize(false),
    destroy: () => {
      stopResize(false);
      handle?.removeEventListener("pointerdown", handleDown);
    }
  };
}
