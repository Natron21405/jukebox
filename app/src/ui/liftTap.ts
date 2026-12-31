/** How far outside the button the finger may lift and still count as a tap on it. */
const EDGE_PX = 12;
/** How long after a pick the browser's own click for that touch may still arrive, and how near the finger it lands. */
const CLICK_WAIT_MS = 500;
const CLICK_NEAR_PX = 24;

/**
 * Tap handling for buttons that must work while the phone keyboard is up. The tap counts as the finger lifts: iPhones
 * sometimes show a button's pressed look and then never send the click. `find` gives the action for what was touched
 * (null: not a tap target), taken as the finger goes down, so a repaint during the touch cannot lose it. The click that
 * normally follows is swallowed, wherever it lands: the list may have closed and something else moved under the finger.
 * Clicks without a touch (a screen reader, a test, the Enter key) still work through `onclick` on the button.
 */
export function onLift(root: HTMLElement, find: (target: Element) => { el: Element; act: () => void } | null): void {
  root.addEventListener('pointerdown', (down) => {
    if (down.button > 0) return;
    const hit = find(down.target as Element);
    if (!hit) return;
    down.preventDefault(); // keep the box focused, so the keyboard stays up
    const r = hit.el.getBoundingClientRect();
    const stop = () => {
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cancel, true);
    };
    const mine = (e: PointerEvent) => e.pointerId === down.pointerId;
    const cancel = (e: PointerEvent) => { if (mine(e)) stop(); };
    const up = (e: PointerEvent) => {
      if (!mine(e)) return;
      stop();
      if (e.clientX < r.left - EDGE_PX || e.clientX > r.right + EDGE_PX || e.clientY < r.top - EDGE_PX || e.clientY > r.bottom + EDGE_PX) return;
      swallowClick(e.clientX, e.clientY);
      hit.act();
    };
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
  });
  // The older mouse events of a tap move the focus too, on iPhones where stopping pointerdown does not stop them.
  root.addEventListener('mousedown', (e) => { if (find(e.target as Element)) e.preventDefault(); });
}

function swallowClick(x: number, y: number) {
  const end = () => { clearTimeout(timer); window.removeEventListener('click', eat, true); };
  const eat = (e: MouseEvent) => {
    if (Math.hypot(e.clientX - x, e.clientY - y) > CLICK_NEAR_PX) return;
    e.preventDefault(); e.stopPropagation();
    end();
  };
  const timer = setTimeout(end, CLICK_WAIT_MS);
  window.addEventListener('click', eat, true);
}
