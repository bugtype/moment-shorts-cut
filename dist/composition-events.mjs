// Composition events have no portable oncompositionstart/oncompositionend
// properties. The editor can reuse a panel root across many different tools.
const listeners = new WeakMap();

export function bindComposition(target, start, end) {
    const previous = listeners.get(target);
    if (previous) {
        target.removeEventListener('compositionstart', previous.start);
        target.removeEventListener('compositionend', previous.end);
        listeners.delete(target);
    }
    if (!start) return;
    target.addEventListener('compositionstart', start);
    target.addEventListener('compositionend', end);
    listeners.set(target, {start, end});
}

export function trackComposition(target, current = () => true) {
    let active = false;
    bindComposition(target,
        () => { if (current()) active = true; },
        () => { if (current()) active = false; });
    return event => active || !!event?.isComposing || event?.keyCode === 229;
}
