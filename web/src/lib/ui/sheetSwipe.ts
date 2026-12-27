const MOBILE_QUERY = '(max-width: 639px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const LOCK_DISTANCE_PX = 6;
const VERTICAL_BIAS = 1.15;
const DISMISS_DISTANCE_PX = 96;
const DISMISS_VELOCITY_PX_MS = 0.55;
const FLICK_MIN_DISTANCE_PX = 32;
const SNAP_BACK_MS = 220;
const SNAP_BACK_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';
const INTERACTIVE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [data-no-sheet-swipe]';

interface TouchSample {
  y: number;
  t: number;
}

function isVerticallyScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const { overflowY } = window.getComputedStyle(el);
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
}

function findScrollableAncestor(target: HTMLElement, root: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = target;
  while (cur && cur !== root) {
    if (isVerticallyScrollable(cur)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Svelte 5 attachment enabling native-feeling swipe-down-to-dismiss on mobile bottom sheets (<640px).
 * Attach to the sheet panel element (never the backdrop).
 */
export function swipeToDismiss(onClose: () => void): (node: HTMLElement) => () => void {
  return (node: HTMLElement) => {
    let tracking = false;
    let locked = false;
    let startX = 0;
    let startY = 0;
    let currentDy = 0;
    let activeId: number | null = null;
    let scrollable: HTMLElement | null = null;
    let startedOnHandle = false;
    let samples: TouchSample[] = [];
    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    let destroyed = false;

    const clearResetTimer = () => {
      if (resetTimer !== null) {
        clearTimeout(resetTimer);
        resetTimer = null;
      }
    };

    const finishReset = () => {
      clearResetTimer();
      node.style.transition = '';
      node.style.transform = '';
      node.style.willChange = '';
    };

    const abort = () => {
      tracking = false;
      locked = false;
      activeId = null;
      scrollable = null;
      startedOnHandle = false;
      currentDy = 0;
      samples = [];
    };

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const computeVelocity = (): number => {
      if (samples.length < 2) return 0;
      const latest = samples[samples.length - 1];
      let ref = samples[0];
      for (let i = samples.length - 2; i >= 0; i--) {
        if (latest.t - samples[i].t >= 40) {
          ref = samples[i];
          break;
        }
      }
      const dt = latest.t - ref.t;
      if (dt <= 0) return 0;
      return (latest.y - ref.y) / dt;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (destroyed || e.touches.length !== 1) return;
      if (!window.matchMedia(MOBILE_QUERY).matches) return;

      const target = e.target instanceof HTMLElement ? e.target : null;
      if (!target || target.closest(INTERACTIVE_SELECTOR)) return;

      clearResetTimer();
      const touch = e.touches[0];
      const rect = node.getBoundingClientRect();
      startedOnHandle =
        Boolean(target.closest('.sheet-grab')) || touch.clientY - rect.top <= 44;
      scrollable = findScrollableAncestor(target, node);

      // Only initiate inside scrollable content when scrolled to the very top
      if (!startedOnHandle && scrollable && scrollable.scrollTop > 0) {
        return;
      }

      tracking = true;
      locked = false;
      activeId = touch.identifier;
      startX = touch.clientX;
      startY = touch.clientY;
      currentDy = 0;
      samples = [{ y: touch.clientY, t: e.timeStamp || performance.now() }];
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || activeId === null) return;
      const touch = findTouch(e.touches, activeId);
      if (!touch) return;

      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!locked) {
        // Yield to native scrolling if inner content began scrolling
        if (!startedOnHandle && scrollable && scrollable.scrollTop > 0) {
          abort();
          return;
        }
        // Yield to upward scroll or horizontal gesture (e.g. chip rails)
        if (dy < -LOCK_DISTANCE_PX) {
          abort();
          return;
        }
        if (Math.abs(dx) > LOCK_DISTANCE_PX && Math.abs(dx) * VERTICAL_BIAS >= Math.abs(dy)) {
          abort();
          return;
        }
        if (dy > LOCK_DISTANCE_PX && dy > Math.abs(dx) * VERTICAL_BIAS) {
          locked = true;
          // Keep animation suppressed for the lifetime of this mounted sheet so clearing
          // transform after snap-back does not replay the slide-in keyframe.
          node.style.animation = 'none';
          node.style.transition = 'none';
          node.style.willChange = 'transform';
        } else {
          return;
        }
      }

      if (e.cancelable) e.preventDefault();

      currentDy = Math.max(0, dy);
      node.style.transform = `translate3d(0, ${currentDy}px, 0)`;

      const now = e.timeStamp || performance.now();
      samples.push({ y: touch.clientY, t: now });
      if (samples.length > 6) samples.shift();
    };

    const settle = (allowDismiss: boolean) => {
      if (!tracking) return;
      const wasLocked = locked;
      const dy = currentDy;
      const velocity = computeVelocity();
      abort();

      if (!wasLocked) return;

      const shouldDismiss =
        allowDismiss &&
        (dy > DISMISS_DISTANCE_PX ||
          (velocity > DISMISS_VELOCITY_PX_MS && dy > FLICK_MIN_DISTANCE_PX));

      if (shouldDismiss) {
        finishReset();
        onClose();
        return;
      }

      if (window.matchMedia(REDUCED_MOTION_QUERY).matches || dy <= 0) {
        finishReset();
        return;
      }

      node.style.transition = `transform ${SNAP_BACK_MS}ms ${SNAP_BACK_EASING}`;
      node.style.transform = 'translate3d(0, 0, 0)';

      const onEnd = (ev: TransitionEvent) => {
        if (ev.target === node && ev.propertyName === 'transform') {
          node.removeEventListener('transitionend', onEnd);
          finishReset();
        }
      };
      node.addEventListener('transitionend', onEnd);
      resetTimer = setTimeout(() => {
        node.removeEventListener('transitionend', onEnd);
        finishReset();
      }, SNAP_BACK_MS + 60);
    };

    const onTouchEnd = () => settle(true);
    const onTouchCancel = () => settle(false);

    node.addEventListener('touchstart', onTouchStart, { passive: true });
    node.addEventListener('touchmove', onTouchMove, { passive: false });
    node.addEventListener('touchend', onTouchEnd, { passive: true });
    node.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      destroyed = true;
      clearResetTimer();
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('touchend', onTouchEnd);
      node.removeEventListener('touchcancel', onTouchCancel);
    };
  };
}
