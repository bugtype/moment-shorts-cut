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
    let active = null;
    // A late end from the previous field must not unlock the current one.
    for (const input of Array.isArray(target) ? target : [target]) {
        bindComposition(input,
            () => { if (current()) active = input; },
            () => { if (current() && active === input) active = null; });
    }
    return event => active !== null || !!event?.isComposing || event?.keyCode === 229;
}
