import { setText, setValidity, formatError, message } from './i18n.mjs';
import { shiftCaptionTiming } from './core/caption-timing.mjs';
import { createCaptionSearch } from './caption-search.mjs';
import { bindComposition } from './composition-events.mjs';
import { MAX_CAPTIONS } from './captions.mjs';
import { splitCaptionText } from './caption-splitting.mjs';
import { CAPTION_PAGE_SIZE, captionsPanelMarkup } from './panel-markup.mjs';
import { decimalTime } from './ui-format.mjs';

export function createCaptionPanel({
    query: $, queryAll: $$, getProject, getDuration, sourceTime, edit, refresh, toast, execute, inspect, view, overlaps, removeRange, shiftRange, splitRange, speakerRange, replaceRange, exportRange, importFile, blocked = () => false,
}) {
    const timingFields = { basis: 'source', delta: '0' };
    let exportFormat = 'srt', exportScope = 'all';
    let page = 0, composing = false, renderGeneration = 0;
    let renderedRows = [];
    const rowFields = ['text', 'start', 'end', 'keywords', 'speaker'];
    const lastPage = () => Math.max(0, Math.ceil(getProject().captions.length / CAPTION_PAGE_SIZE) - 1);
    const search = createCaptionSearch({query:$,getProject,focusCaption,toast,
        execute: (name, args) => canTransformRows() && execute(name, args),
        edit: (change, refresh) => { if (canTransformRows()) return edit(change, refresh); },
        blocked: () => composing || blocked(),
        replaceRange: options => canTransformRows() && replaceRange?.({...options,index:options.index ?? page * CAPTION_PAGE_SIZE})});
    // Recognition may finish without a blur/change event. A current row draft
    // belongs to the user, not to the asynchronously generated replacement.
    function hasPendingEdits(ignoredCaptionIndex = -1) {
        return composing || hasPendingRowEdits(ignoredCaptionIndex);
    }
    // Search/tool composition is not an unsaved project draft on page exit.
    function hasPendingRowEdits(ignoredCaptionIndex = -1) {
        const captions = getProject().captions;
        return renderedRows.some(({ input, field, index, displayed, model }) => {
            // Explicit row deletion may discard that row, but no other draft.
            if (index === ignoredCaptionIndex) return false;
            const caption = captions[index];
            if (!caption) return true;
            // Parsed controls can normalize authored CR/LF. An untouched display
            // is clean only while its corresponding model value is unchanged.
            if (caption[field] === model && input.value === displayed) return false;
            return field === 'start' || field === 'end'
                ? !input.value.trim() || Number(input.value) !== caption[field]
                : input.value !== String(caption[field] ?? '');
        });
    }
    function canTransformRows(ignoredCaptionIndex) {
        if (!hasPendingEdits(ignoredCaptionIndex)) return true;
        toast(message('errors.captionDraftConflict'));
        return false;
    }
    function refreshForNavigation() {
        // Row navigation does not choose a new recognition source/language or
        // split length. Keep these tool choices, not uncommitted row drafts.
        const choices = ['captionSource', 'language', 'captionChunkSize']
            .map(id => [id, $('#' + id)?.value]);
        refresh();
        for (const [id, value] of choices) {
            const input = $('#' + id);
            if (Array.from(input?.options || []).some(option => option.value === value && !option.disabled))
                input.value = value;
        }
    }
    function refreshAfterRecognition(activeElement) {
        // A successful result replaces rows, but does not own tool drafts or
        // recognition choices. Composition is rejected before reaching here.
        const ids = ['captionShiftDelta', 'captionShiftBasis', 'captionChunkSize',
            'captionSource', 'language', 'captionFind', 'captionReplacement',
            'captionExportFormat', 'captionExportScope'];
        const values = new Map(ids.map(id => [id, $('#' + id).value]));
        const pageInput = $('#captionPageNumber');
        if (pageInput.value !== String(page + 1)) values.set('captionPageNumber', pageInput.value);
        const focused = ids.includes(activeElement?.id) || activeElement?.id === 'captionPageNumber'
            ? { id: activeElement.id, start: activeElement.selectionStart, end: activeElement.selectionEnd } : null;
        refresh();
        for (const [id, value] of values) $('#' + id).value = value;
        if (focused) {
            const input = $('#' + focused.id);
            input.focus({ preventScroll: true });
            if (typeof focused.start === 'number') input.setSelectionRange(focused.start, focused.end);
        }
    }
    function shiftTiming() {
        if (composing) return;
        try {
            if (!timingFields.delta.trim()) throw Object.assign(new Error(), message('panels.enterShift'));
            const project = getProject(), basis = timingFields.basis;
            const result = shiftCaptionTiming(project.captions, { basis, delta: Number(timingFields.delta) },
                basis === 'source' ? project.duration : getDuration());
            if (!result.shiftedCaptions) return;
            if (!canTransformRows()) return;
            let applied = false;
            edit(() => { getProject().captions = result.captions; applied = true; }, true);
            if (!applied) return;
            $('#shiftCaptionTiming').focus({ preventScroll: true });
            toast(message('panels.shifted', {count:result.shiftedCaptions}));
        } catch (error) { toast(error.messageKey ? error : formatError(error)); }
    }
    function splitLongCaptions(event) {
        if (composing || event?.isComposing || event?.keyCode === 229) return;
        if (hasPendingEdits()) {
            toast(message('panels.finishTyping'));
            return;
        }
        const limit = Number($('#captionChunkSize').value), captions = [];
        try {
            for (const caption of getProject().captions) {
                const parts = splitCaptionText(caption, limit);
                if (captions.length + parts.length > MAX_CAPTIONS) {
                    toast(message('panels.captionLimit'));
                    return;
                }
                if (parts.some(part => !Number.isFinite(part.start) || !Number.isFinite(part.end) || part.end <= part.start))
                    throw Object.assign(new Error(), message('errors.splitPrecision'));
                captions.push(...parts);
            }
        }
        catch (error) {
            toast(error.messageKey ? error : formatError(error));
            return;
        }
        const original = getProject().captions;
        const unchanged = captions.length === original.length && captions.every((caption, i) =>
            caption === original[i] || JSON.stringify(caption) === JSON.stringify(original[i]));
        if (unchanged) {
            toast(message('panels.nothingToSplit'));
            return;
        }
        let applied = false;
        edit(() => { getProject().captions = captions; applied = true; }, true);
        if (!applied) return;
        $('#splitLongCaptions').focus();
        toast(message('panels.splitComplete'));
    }
    function render(target, status, actions) {
        const generation = ++renderGeneration;
        composing = false; // External replacement detaches the previous composition owner.
        const toolsOpen = target.querySelector('#captionTools')?.open;
        page = Math.min(page, lastPage());
        target.innerHTML = captionsPanelMarkup(getProject(), { toolsOpen, ...status, page });
        renderedRows = rowFields.flatMap(field => $$(`[data-caption-${field}]`).map(input => {
            const index = +input.dataset['caption' + field[0].toUpperCase() + field.slice(1)];
            return { input, field, index, displayed: input.value, model: getProject().captions[index]?.[field] };
        }));
        // Click follows the native blur/change boundary; never replace rows on mousedown.
        for (const [id, delta] of [['previousCaptionPage', -1], ['nextCaptionPage', 1]]) {
            $('#' + id).onclick = () => {
                if (composing) return;
                const next = Math.max(0, Math.min(lastPage(), page + delta));
                if (next === page || !canTransformRows()) return;
                page = next;
                refreshForNavigation();
                const preferred = $('#' + id);
                const alternate = $('#' + (delta > 0 ? 'previousCaptionPage' : 'nextCaptionPage'));
                const focusTarget = getProject().captions.length <= CAPTION_PAGE_SIZE
                    ? ($('#captionRows') || $('#addCaption'))
                    : (!preferred.disabled ? preferred : alternate);
                focusTarget.focus({ preventScroll: true });
            };
        }
        const pageInput = $('#captionPageNumber');
        pageInput.value = String(page + 1);
        const jumpPage = () => {
            if (composing || getProject().captions.length <= CAPTION_PAGE_SIZE) return;
            const value = pageInput.value.trim(), number = Number(value), total = lastPage() + 1;
            if (!value || !Number.isInteger(number) || number < 1 || number > total) {
                setValidity(pageInput, 'panels.pageInvalid', { total });
                pageInput.reportValidity?.();
                pageInput.focus({ preventScroll: true });
                return;
            }
            setValidity(pageInput, '');
            focusCaption((number - 1) * CAPTION_PAGE_SIZE);
        };
        pageInput.oninput = () => setValidity(pageInput, '');
        pageInput.onkeydown = event => {
            if (event.key !== 'Enter' || composing || event.isComposing || event.keyCode === 229 ||
                event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                getProject().captions.length <= CAPTION_PAGE_SIZE) return;
            event.preventDefault();
            jumpPage();
        };
        $('#goCaptionPage').onclick = jumpPage;
        $('#removeCaptionRange').onclick = event => {
            if (!composing && !event?.isComposing && event?.keyCode !== 229 && canTransformRows()) removeRange?.(page * CAPTION_PAGE_SIZE);
        };
        bindComposition(target, () => { if (generation === renderGeneration) composing = true; },
            () => { if (generation === renderGeneration) composing = false; });
        search.bind();
        for (const [id, key] of [['captionShiftBasis', 'basis'], ['captionShiftDelta', 'delta']]) {
            const field = $('#' + id);
            field.value = timingFields[key];
            field.onchange = () => { timingFields[key] = field.value; };
            // Tool text is session UI state, not a project edit. Keep live typing
            // across command-driven remounts without applying a timing shift.
            if (key === 'delta') field.oninput = field.onchange;
        }
        $('#shiftCaptionTiming').onclick = shiftTiming;
        $('#shiftCaptionRange').onclick = event => {
            if (!composing && !event?.isComposing && event?.keyCode !== 229 && canTransformRows()) shiftRange?.(page * CAPTION_PAGE_SIZE);
        };
        $('#assignSpeakerRange').onclick = event => {
            if (!composing && !event?.isComposing && event?.keyCode !== 229 && canTransformRows()) speakerRange?.(page * CAPTION_PAGE_SIZE);
        };
        $('#captionDesignShortcut').onclick = actions.design;
        $('#inspectCaptionOverlaps').onclick = event => { if (!composing && !event?.isComposing && event?.keyCode !== 229) overlaps(); };
        $('#inspectCaptions').onclick = () => { if (!composing) inspect(); };
        $('#splitLongCaptions').onclick = splitLongCaptions;
        const splitRangeButton = $('#splitCaptionRange');
        splitRangeButton.onclick = event => {
            if (!composing && !blocked() && !event?.isComposing && event?.keyCode !== 229 &&
                $('#splitCaptionRange') === splitRangeButton && canTransformRows())
                splitRange?.(page * CAPTION_PAGE_SIZE, Number($('#captionChunkSize').value));
        };
        $('#generateCaptions').onclick = actions.generate;
        $('#addCaption').onclick = () => {
            if (composing) return;
            if (getProject().captions.length >= MAX_CAPTIONS) {
                toast(message('panels.captionLimit'));
                return;
            }
            if (!canTransformRows()) return;
            const project = getProject(), captionIndex = project.captions.length;
            const captionTime = Math.min(sourceTime(), Math.max(0, project.duration - .1));
            const caption = { start: captionTime, end: Math.min(project.duration, captionTime + 3), text: '새로운 자막을 입력하세요' };
            if (execute('captions.insert', { captionIndex, caption })) focusCaption(captionIndex);
        };
        $('#importSrt').onclick = event => {
            if (!composing && !event?.isComposing && event?.keyCode !== 229) importFile?.();
        };
        $('#captionExportFormat').value = exportFormat;
        $('#captionExportFormat').onchange = () => {
            const value = $('#captionExportFormat').value;
            if (['srt', 'vtt', 'txt', 'review-txt'].includes(value)) exportFormat = value;
        };
        $('#captionExportScope').value = exportScope;
        $('#captionExportScope').onchange = () => {
            const value = $('#captionExportScope').value;
            if (['all', 'range'].includes(value)) exportScope = value;
        };
        $('#downloadCaptions').onclick = event => {
            if (exportScope === 'all') return actions.download(exportFormat);
            if (!composing && !event?.isComposing && event?.keyCode !== 229)
                exportRange?.(exportFormat, page * CAPTION_PAGE_SIZE);
        };
        $$('[data-view-caption]').forEach(button => button.onclick = event => {
            if (!composing && !event?.isComposing && event?.keyCode !== 229 &&
                $(`[data-view-caption="${button.dataset.viewCaption}"]`) === button)
                view(+button.dataset.viewCaption);
        });
        $$('[data-split-caption]').forEach(button => button.onclick = () => {
            if (composing) return;
            const index = +button.dataset.splitCaption, input = $(`[data-caption-text="${index}"]`);
            if (!input || input.selectionStart !== input.selectionEnd) {
                toast(message('panels.chooseCaret'));
                return;
            }
            const value = input.value, text = getProject().captions[index]?.text;
            // HTML parsing replaces NUL one-for-one; only CRLF changes offsets.
            if (value !== text && value !== text?.replace(/\r\n?/g, '\n').replace(/\0/g, '\ufffd')) {
                toast(message('panels.finishTyping'));
                return;
            }
            let textOffset = input.selectionStart;
            if (value !== text) {
                if (!Number.isInteger(textOffset) || textOffset < 0 || textOffset > value.length) {
                    toast(message('panels.chooseCaret'));
                    return;
                }
                // Only normalized textarea positions need conversion; raw-value ports keep their offsets.
                let sourceOffset = 0;
                for (let i = 0; i < textOffset; i++)
                    sourceOffset += text[sourceOffset] === '\r' && text[sourceOffset + 1] === '\n' ? 2 : 1;
                textOffset = sourceOffset;
            }
            if (!canTransformRows()) return;
            if (execute('captions.split', { captionIndex: index, textOffset }))
                focusCaption(index + 1);
        });
        $$('[data-merge-caption]').forEach(button => button.onclick = () => {
            if (composing) return;
            if (!canTransformRows()) return;
            const index = +button.dataset.mergeCaption;
            const result = execute('captions.merge', { captionIndex: index });
            if (result) focusCaption(index);
        });
        $$('[data-delete-caption]').forEach(b => b.onclick = () => {
            if (composing) return;
            const index = +b.dataset.deleteCaption;
            if (!canTransformRows(index)) return;
            if (execute('captions.remove', { captionIndex: index }))
                focusCaption(Math.min(index, getProject().captions.length - 1));
        });
        for (const {input, field, index, displayed, model} of renderedRows) {
            input.onchange = event => {
                if (field === 'text' && input.value.length > 2000) {
                    toast(message('errors.cueLength'));
                    return;
                }
                if (composing || event?.isComposing || event?.keyCode === 229) return;
                const caption = getProject().captions[index];
                if (!caption) return;
                if (field === 'start' || field === 'end') {
                    const value = Number(input.value);
                    if (!input.value.trim() || !Number.isFinite(value) || value < 0 || value > 86400 ||
                        value > (caption.basis === 'timeline' ? getDuration() : getProject().duration) ||
                        (field === 'start' ? value >= caption.end : value <= caption.start)) {
                        toast(message('panels.captionTimingInvalid'));
                        input.value = decimalTime(caption[field]);
                        return;
                    }
                    edit(() => caption[field] = value);
                    return;
                }
                // An IME cancellation may send change with the browser's original
                // normalized display. Preserve the authored CR/LF and NUL bytes.
                if (caption[field] === model && input.value === displayed) return;
                edit(() => caption[field] = input.value);
                if (field === 'text') search.update();
            };
        }
        // Detached controls no longer own the rendered row indices or pager state.
        const controls = [
            ...renderedRows.map(row => row.input),
            ...$$('[data-view-caption]'), ...$$('[data-split-caption]'), ...$$('[data-merge-caption]'), ...$$('[data-delete-caption]'),
            ...['captionFind', 'captionReplacement', 'previousCaptionPage', 'nextCaptionPage',
                'captionPageNumber', 'goCaptionPage', 'previousCaptionMatch', 'nextCaptionMatch', 'replaceCaptionMatch', 'replaceAllCaptions', 'replaceCaptionRange', 'splitLongCaptions', 'splitCaptionRange',
                'addCaption', 'removeCaptionRange', 'importSrt', 'captionExportFormat', 'captionExportScope', 'downloadCaptions', 'generateCaptions',
                'inspectCaptionOverlaps', 'inspectCaptions', 'captionDesignShortcut', 'captionShiftBasis', 'captionShiftDelta', 'shiftCaptionTiming', 'shiftCaptionRange', 'assignSpeakerRange'].map(id => $('#' + id)),
        ];
        for (const control of controls) for (const event of ['onclick', 'onchange', 'oninput', 'onkeydown']) {
            const handler = control?.[event];
            if (handler) control[event] = (...args) => {
                if (generation === renderGeneration) return handler(...args);
            };
        }
    }
    function focusCaption(index) {
        if (composing) return;
        index = Math.min(index, getProject().captions.length - 1);
        const next = index < 0 ? 0 : Math.floor(index / CAPTION_PAGE_SIZE);
        if (next !== page) {
            // A rejected blur edit still belongs to its mounted row.
            if (!canTransformRows()) return false;
            page = next;
            refreshForNavigation();
        }
        const field = (index < 0 ? null : $('[data-caption-text="' + index + '"]')) || $('#addCaption');
        field.focus({ preventScroll: true });
        field.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    function releaseView() {
        ++renderGeneration;
        composing = false;
        renderedRows = [];
        // Preserve a live project's search cursor, but never root a replaced project.
        search.sync();
    }
    return { render, releaseView, focus: focusCaption, hasPendingEdits, hasPendingRowEdits, refreshAfterRecognition, refreshForNavigation };
}
