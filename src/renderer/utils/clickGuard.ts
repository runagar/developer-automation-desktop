const GUARDED_EVENTS = ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick'] as const;

function swallow(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

export function suppressClicksFor(ms: number): void {
  for (const type of GUARDED_EVENTS) window.addEventListener(type, swallow, true);
  window.setTimeout(() => {
    for (const type of GUARDED_EVENTS) window.removeEventListener(type, swallow, true);
  }, ms);
}
