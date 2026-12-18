// Own only responsive sheet presentation; selection, controls and media stay in the workspace.
export function createPanelSheet(app, { query: $, queryAll: $$ }) {
    let sheetOpen = false;
    let wasCompact;

    // Compact layouts keep the preview visible and turn the side panel into a
    // sheet above the bottom tool rail. Desktop keeps the panel permanently docked.
    const isCompact = () => app.window.matchMedia?.('(max-width:700px), (max-height:560px) and (orientation:landscape)').matches === true;

    function syncSheet({ preserveFocus = true } = {}) {
        const library = $('#libraryPanel');
        const compact = isCompact();
        // Resizing/zooming must not hide the control the user is editing. Keep
        // the existing node and focus; initial compact layouts still start closed.
        if (preserveFocus && compact && wasCompact === false && library &&
            !library.hidden && library.contains?.(app.document.activeElement))
            sheetOpen = true;
        wasCompact = compact;
        if (!compact) {
            sheetOpen = false;
            if (library)
                library.hidden = false;
            app.document.body.classList.remove('panel-sheet-open');
            fitSheet();
            setExpanded();
            return;
        }
        if (library)
            library.hidden = !sheetOpen;
        app.document.body.classList.toggle('panel-sheet-open', sheetOpen);
        fitSheet();
        setExpanded();
    }

    // The sheet grows from the rail up to just below the preview, so it uses the
    // room a given ratio leaves instead of an arbitrary share of the viewport.
    function fitSheet() {
        const library = $('#libraryPanel');
        if (!library)
            return;
        library.style.removeProperty('max-height');
        if (!isCompact() || !sheetOpen || app.window.matchMedia?.('(max-height:720px)').matches)
            return;
        const canvas = $('#canvasWrap')?.getBoundingClientRect();
        const rail = $('.rail')?.getBoundingClientRect();
        if (!canvas || !rail)
            return;
        const available = Math.floor(rail.top - canvas.bottom - 8);
        if (available > 0)
            library.style.maxHeight = `${Math.max(180, available)}px`;
    }

    function setExpanded() {
        $$('[data-panel]').forEach(button => {
            const active = button.dataset.panel === app.panel;
            button.setAttribute('aria-expanded', String(active && (!isCompact() || sheetOpen)));
        });
    }

    // A landscape tool can sit beside the preview while covering the player.
    // Keep visible controls accessible without closing the sheet unnecessarily.
    function covers(control) {
        const sheet = $('#libraryPanel').getBoundingClientRect();
        const rect = control.getBoundingClientRect();
        return rect.left < sheet.right && rect.right > sheet.left &&
            rect.top < sheet.bottom && rect.bottom > sheet.top;
    }

    function setSheetOpen(open, {focus = false} = {}) {
        sheetOpen = !!open && isCompact();
        // Explicit open/close wins even if the breakpoint changed before sync.
        syncSheet({ preserveFocus: false });
        if (!sheetOpen) return;
        const active = app.document.activeElement;
        if (focus || (active?.closest?.('.editor-area') && covers(active)))
            $('#panelClose')?.focus({preventScroll:true});
    }

    function closePanelSheet({ifCovering} = {}) {
        if (!sheetOpen || !isCompact() || (ifCovering && !covers(ifCovering)))
            return;
        setSheetOpen(false);
        if (!ifCovering)
            $$('[data-panel]').find(button => button.dataset.panel === app.panel)?.focus();
    }

    function togglePanelSheet() {
        if (!isCompact())
            return;
        setSheetOpen(!sheetOpen, {focus:true});
    }

    return { syncSheet, setSheetOpen, closePanelSheet, togglePanelSheet };
}
