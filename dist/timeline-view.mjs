import {text, attrs, setText, setAttr, formatError, getLocale} from './i18n.mjs';
import { captionOccurrences } from './captions.mjs';
import { esc, fmt } from './ui-format.mjs';

// Cut navigation uses edited seconds before speed, independent of source order.
// Null means there is no strictly earlier/later boundary: do not interrupt playback.
export function adjacentCut(clips, current, direction) {
  if (!Number.isFinite(current) || ![-1, 1].includes(direction)) return null;
  const boundaries = [0];
  let offset = 0;
  for (const clip of clips) {
    const length = clip.end - clip.start;
    if (!Number.isFinite(length) || length <= 0) return null;
    offset += length;
    boundaries.push(offset);
  }
  const candidates = direction < 0 ? boundaries.reverse() : boundaries;
  return candidates.find(boundary => {
    const tolerance = Number.EPSILON * Math.max(Math.abs(current), Math.abs(boundary)) * 8;
    return direction * (boundary - current) > tolerance;
  }) ?? null;
}

function clockLabel(seconds, decimals) {
    if (!decimals) return fmt(seconds);
    const [whole, fraction] = Math.max(0, seconds).toFixed(decimals).split('.');
    return fmt(Number(whole)) + '.' + fraction;
}

const markup = new WeakMap();
const thumbnails = new WeakMap();
export function updateTimelineMarkup(track, html) {
  if (markup.get(track) === html) return;
  track.innerHTML = html;
  markup.set(track, html);
}

function updateLayerTrack(track, html, blocks) {
  if (markup.get(track) === html) return;
  // Keep both the button and its localized prefix alive across a field commit.
  // Structural changes, nonfinite geometry and unusual text keep the HTML path.
  const sameShape = blocks.length > 0 && track.childElementCount === blocks.length &&
    track.childNodes.length === blocks.length && blocks.every(block =>
      Number.isFinite(block.left) && Number.isFinite(block.width) && !/[\r\0]/.test(block.content));
  const buttons = sameShape ? [...track.children] : [];
  const reusable = sameShape && blocks.every((block, index) => {
    const button = buttons[index], key = block.layer ? 'trackLayer' : 'trackCard';
    if (button.tagName !== 'BUTTON' || button.dataset[key] !== (block.layer || block.id) ||
        Object.hasOwn(button.dataset, block.layer ? 'trackCard' : 'trackLayer') ||
        button.childNodes.length !== (block.layer ? 2 : 1) || button.lastChild.nodeType !== 3) return false;
    if (!block.layer) return true;
    const prefix = button.firstChild;
    return prefix.tagName === 'SPAN' && prefix.getAttribute('data-i18n') === block.label &&
      prefix.getAttribute('data-i18n-params') === '{}' && prefix.childNodes.length === 1 &&
      prefix.firstChild.nodeType === 3;
  });
  if (!reusable) {
    updateTimelineMarkup(track, html);
    return;
  }
  blocks.forEach((block, index) => {
    const button = buttons[index];
    button.style.left = `${block.left}%`;
    button.style.width = `${block.width}%`;
    if (block.layer) setText(button.firstChild, block.label);
    button.lastChild.data = (block.layer ? ' · ' : '') + block.content;
  });
  markup.set(track, html);
}

// Occurrences are rebuilt on each edit and callers may also mutate them in place.
// Keep only the values last painted on each button, never the project or cue.
const captionPaint = new WeakMap();
function paintCaption(button, key, caption, duration, speed, locale) {
  const {captionIndex, start, end, text} = caption;
  const last = captionPaint.get(button);
  if (!last || last.key !== key) {
    button.className = 'caption-block';
    button.dataset.captionKey = key;
    button.dataset.captionIndex = String(captionIndex);
  }
  const moved = !last || last.start !== start;
  const labelChanged = moved || last.key !== key || last.speed !== speed || last.locale !== locale || last.text !== text;
  const resized = moved || last.end !== end || last.duration !== duration;
  if (moved) button.dataset.captionTime = String(start);
  if (labelChanged)
    setAttr(button, 'aria-label', 'shell.captionA11y', {index: captionIndex + 1, seconds: (start / speed).toFixed(1), caption: text});
  // Equal textContent assignments still replace Text children. Reuse only the
  // canonical nonempty leaf; the setter keeps repairing all other shapes.
  const child = button.firstChild;
  if (!text || !child || child.nodeType !== 3 || button.childNodes.length !== 1 || child.data !== text)
    button.textContent = text;
  if (resized) {
    button.style.left = `${start / duration * 100}%`;
    button.style.width = `${(end - start) / duration * 100}%`;
  }
  if (labelChanged || resized)
    captionPaint.set(button, {key, start, end, text, duration, speed, locale});
}

const captionKey = caption => `${caption.captionIndex}:${caption.clipIndex ?? 'audio'}`;

// Only index the suffix after a structural change. Drop obsolete buttons
// first so trimming the first cue doesn't move every remaining target.
function survivingCaptions(children, occurrences, from) {
  const remaining = new Map();
  for (let i = from; i < occurrences.length; i++)
    remaining.set(captionKey(occurrences[i]), null);
  for (let i = children.length - 1; i >= from; i--) {
    const button = children[i], key = button.dataset.captionKey;
    if (remaining.has(key)) remaining.set(key, button);
    else button.remove();
  }
  return remaining;
}

function placeCaption(track, button, before) {
  // Native same-parent moves preserve focus. Older browsers need the
  // insertBefore fallback and the guarded focus repair below.
  if (button.parentNode === track && typeof track.moveBefore === 'function')
    track.moveBefore(button, before);
  else track.insertBefore(button, before);
}

// The map iterates in the requested order. If a single delayed cue now
// follows a run of its former neighbors, move it once instead of moving
// every neighbor ahead of it. Other changes use the normal reconciliation.
function moveDelayedCaption(track, remaining, from) {
  const children = track.children, first = children[from];
  let end = from;
  for (const next of remaining.values()) {
    if (!next) return;
    if (next === first) {
      if (end <= from + 1) return;
      placeCaption(track, first, children[end + 1] || null);
      return first;
    }
    end++;
    if (children[end] !== next) return;
  }
}

export function renderCaptionTrack(track, occurrences, duration, speed) {
  const document = track.ownerDocument, focused = document.activeElement;
  const locale = getLocale(), children = track.children;
  let movedFocus = false, previous;
  occurrences.forEach((caption, index) => {
    const key = captionKey(caption);
    let current = children[index];
    if (!previous && current && current.dataset.captionKey !== key) {
      previous = survivingCaptions(children, occurrences, index);
      const moved = moveDelayedCaption(track, previous, index);
      if (moved && moved === focused) movedFocus = true;
      current = children[index];
    }
    const button = (previous ? previous.get(key) : current) || document.createElement('button');
    previous?.delete(key);
    paintCaption(button, key, caption, duration, speed, locale);
    // Keep the pointer/keyboard target alive while a field commits on blur.
    if (current !== button) {
      if (button === focused) movedFocus = true;
      placeCaption(track, button, current || null);
    }
  });
  for (let i = children.length - 1; i >= occurrences.length; i--) children[i].remove();
  // insertBefore removes/reinserts an existing button. Keep a surviving
  // keyboard target after reordering, but never override newly assigned focus.
  if (movedFocus && track.isConnected !== false && document.hasFocus?.() !== false &&
      [...track.children].includes(focused) && !focused.disabled && !focused.hidden &&
      !focused.closest?.('[hidden], [inert]') &&
      (document.activeElement === document.body || document.activeElement === document.documentElement))
    focused.focus({preventScroll: true});
}

// Replace all occurrence targets on failure; never leave a partial or stale lane.
export function renderCaptionTrackError(track, message) {
  const focused = [...track.children].includes(track.ownerDocument.activeElement);
  for (const node of [...track.children]) node.remove();
  const error = track.ownerDocument.createElement('span');
  error.className = 'caption-track-error';
  error.setAttribute('role', 'status');
  if (message?.messageKey) setText(error, message.messageKey, message.messageParams);
  else error.textContent = formatError(message);
  track.insertBefore(error, null);
  if (focused) {
    track.setAttribute('tabindex', '-1');
    track.focus({preventScroll:true});
  }
}

// The app owns editing and playback; this view only caches and updates DOM presentation.
export function createTimelineView($, clock = () => performance.now()) {
    let lastUiTime = 0, lastTimeLabel = '', collapsed = false;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const ZOOM_LEVELS = [1, 2, 4, 8], LABEL_WIDTH = 73;
    let zoom = 1, lastCurrent = 0, lastLen = 0;
    // Zoom is presentation only: the tracks keep their true percentages while the
    // lane grows past the viewport, so clips and captions regain readable width.
    function setZoom(next) {
        const value = Number(next);
        if (!Number.isFinite(value)) return zoom;
        zoom = clamp(Math.round(value), ZOOM_LEVELS[0], ZOOM_LEVELS[ZOOM_LEVELS.length - 1]);
        $('#timelineBody').style.setProperty('--timeline-zoom', String(zoom));
        const label = $('#timelineZoomLabel');
        if (label) label.textContent = `${zoom}×`;
        const button = $('#timelineZoom');
        if (button) {
            setAttr(button, 'aria-label', 'shell.zoomTimelineA11y', {zoom});
            setAttr(button, 'title', 'shell.zoomTimeline', {levels: ZOOM_LEVELS.join('× → ') + '×'});
        }
        return zoom;
    }
    function cycleZoom() {
        return setZoom(ZOOM_LEVELS[(ZOOM_LEVELS.indexOf(zoom) + 1) % ZOOM_LEVELS.length]);
    }
    // Sticky labels cover the first column, so only the remainder is visible track.
    function keepPlayheadVisible() {
        const body = $('#timelineBody'), area = $('#tracksArea');
        if (!body || !area || !lastLen) return;
        const view = body.clientWidth - LABEL_WIDTH;
        if (view <= 0) return;
        const x = lastCurrent / lastLen * area.clientWidth;
        const margin = Math.min(24, view / 3);
        let left = body.scrollLeft || 0;
        if (x < left + margin) left = Math.max(0, x - margin);
        else if (x > left + view - margin) left = Math.max(0, x - view + margin);
        const content = Number.isFinite(body.scrollWidth) && body.scrollWidth > 0 ? body.scrollWidth : area.clientWidth + LABEL_WIDTH;
        body.scrollLeft = Math.min(left, Math.max(0, content - body.clientWidth));
    }
    // Collapsing hands the timeline's height back to the preview. The state lives
    // here so the control, its accessible name and the layout stay in sync.
    function setCollapsed(next) {
        collapsed = !!next;
        $('#timeline').classList.toggle('collapsed', collapsed);
        const toggle = $('#timelineToggle'), label = collapsed ? 'shell.expandTimeline' : 'shell.collapseTimeline';
        toggle.setAttribute('aria-expanded', String(!collapsed));
        setAttr(toggle, 'aria-label', label);
        setAttr(toggle, 'title', label);
    }
    function renderCaptions(state, len) {
        try {
            renderCaptionTrack($('#captionTrack'), captionOccurrences(state.captions, state.clips), len, state.speed);
        }
        catch (error) {
            if (error.code !== 'CAPTION_OUTPUT_LIMIT')
                throw error;
            renderCaptionTrackError($('#captionTrack'), error);
        }
    }

    function renderLayers(state, len) {
        const total = len / state.speed, d = state.design;
        const blocks = [];
        let html = [['title', d.title, 'shell.title'], ['credit', d.credit, 'shell.credit']]
            .filter(([, layer]) => layer.enabled).map(([key, layer, label]) => {
                const start = clamp(layer.start, 0, total);
                const end = clamp(layer.end ?? total, start, total);
                const left = start / total * 100, width = (end - start) / total * 100;
                const content = key === 'title' ? layer.lines.filter(Boolean).join(' / ') : layer.text;
                blocks.push({layer: key, label, content, left, width});
                return `<button class="title-track-block ${key}" data-track-layer="${key}" ` +
                    `style="left:${left}%;width:${width}%">` +
                    `${text(label)} · ${esc(content)}</button>`;
            }).join('');
        html += (state.overlays || []).filter(card => card.start < total).map(card => {
            const left = clamp(card.start / total * 100, 0, 100);
            const width = clamp((Math.min(total, card.end) - card.start) / total * 100, 0, 100);
            const content = `${card.label} · ${card.text}`;
            blocks.push({id: card.id, content, left, width});
            return `<button class="title-track-block scene" data-track-card="${esc(card.id)}" ` +
                `style="left:${left}%;width:${width}%">${esc(card.label)} · ${esc(card.text)}</button>`;
        }).join('');
        updateLayerTrack($('#titleTrack'), html || `<span class="empty-layer-track">${text('shell.addLayers')}</span>`, blocks);
    }

    function renderRuler(total) {
        // Aim for a label roughly every 90px; zooming then reveals finer marks,
        // including sub-second steps once a whole second becomes too coarse.
        const width = $('#tracksArea').clientWidth || 600;
        // A 1ms cut at 4x lasts just 0.25ms. Fractional and long-minute
        // labels need extra space at the narrowest viewport widths.
        const target = clamp(Math.round(width / 90), total < 1 || total >= 6000 ? 3 : 4, 12);
        let step = [.0001, .0002, .0005, .001, .002, .005, .01, .02, .05,
            .1, .2, .5, 1, 2, 3, 5, 10, 15, 30, 60, 120, 300, 600].find(value => total / value <= target);
        if (!step) {
            // Long/repeated clips still need only a viewport-sized set of labels.
            // Extend the ladder in whole-minute 1/2/5 decades, never one mark per 600s.
            const minutes = total / target / 60;
            const magnitude = 10 ** Math.floor(Math.log10(minutes));
            step = [1, 2, 5, 10].find(factor => factor * magnitude >= minutes) * magnitude * 60;
        }
        const decimals = (String(step).split('.')[1] || '').length;
        const rulerLabel = at => {
            if (!decimals) return fmt(at);
            const frac = at.toFixed(decimals).split('.')[1].replace(/0+$/, '');
            return frac ? `${fmt(Math.floor(at + 1e-9))}.${frac}` : fmt(at);
        };
        const marks = [];
        const count = Math.floor(total / step + 1e-9);
        for (let i = 0; i < count; i++)
            marks.push(i * step);
        // Center interior labels on their marks. When only one interval
        // fits, show its time rather than leaving the origin alone.
        const endsOnMark = total > 0 && Math.abs(total - count * step) < Math.min(1, step) * 1e-6;
        if (endsOnMark || count === 1)
            marks.push(count * step);
        if (!marks.length)
            marks.push(0);
        // Minor ticks subdivide each label by a whole-number factor so they mark
        // real times instead of an arbitrary grid, and thin out when space is tight.
        const spacing = total > 0 ? width * step / total : 0;
        const subdivisions = [10, 5, 4, 2].find(n => spacing / n >= 24) || 1;
        $('#ruler').style.setProperty('--ruler-tick', `${total > 0 ? step / subdivisions / total * 100 : 100}%`);
        $('#ruler').innerHTML = marks.map(at =>
            `<span${endsOnMark && at === count * step ? ' class="ruler-end"' : ''} style="left:${total > 0 ? Number((at / total * 100).toFixed(4)) : 0}%">${rulerLabel(at)}</span>`
        ).join('');
    }

    function setClipPressed(button, active) {
        button.classList.toggle('active', active);
        if (button.getAttribute('aria-pressed') !== String(active))
            button.setAttribute('aria-pressed', String(active));
    }

    function selectClip(selected, previous) {
        const track = $('#videoTrack');
        // The lane has one direct button per occurrence in edited order.
        if (track.children?.[previous] && track.children[selected]) {
            if (selected !== previous) setClipPressed(track.children[previous], false);
            setClipPressed(track.children[selected], true);
            return;
        }
        for (const button of track.querySelectorAll('[data-clip]'))
            setClipPressed(button, +button.dataset.clip === selected);
    }

    function render(state, len, { selected, thumbnail, hasAudio }) {
        renderLayers(state, len);
        const seek = $('#seek');
        // A native centisecond grid can exclude the endpoint or even leave
        // zero as its only valid value. Preserve the exact timeline range.
        seek.step = len < 1 || Math.round(len * 100) / 100 !== len ? 'any' : '0.01';
        seek.max = len;
        const videoTrack = $('#videoTrack');
        videoTrack.classList.toggle('demo-track', state.kind === 'demo' && !thumbnail);
        // One canvas JPEG can otherwise be repeated in the markup of 1,000 clips.
        if (thumbnail && thumbnails.get(videoTrack) !== thumbnail) {
            videoTrack.style.setProperty('--clip-thumbnail', `url("${thumbnail}")`);
            thumbnails.set(videoTrack, thumbnail);
        } else if (!thumbnail && thumbnails.has(videoTrack)) {
            videoTrack.style.removeProperty('--clip-thumbnail');
            thumbnails.delete(videoTrack);
        }
        // Fixed percentages share the same scale as captions, layers and the playhead.
        const clips = state.clips.map((clip, index) =>
            `<button class="clip" data-clip="${index}" style="flex:0 0 ${(clip.end - clip.start) / len * 100}%;" ` +
            `${attrs("title", "shell.clipRange", {index: index + 1, start: fmt(clip.start), end: fmt(clip.end)})}>` +
            `<span>${index === 0 ? esc(state.fileName) : text('shell.clip', {index: index + 1})}</span></button>`
        ).join('');
        updateTimelineMarkup(videoTrack, clips);
        selectClip(selected);
        renderCaptions(state, len);
        const total = len / state.speed;
        renderRuler(total);
        $('#audioTrack').classList.toggle('has-audio', hasAudio);
        setText($('#audioTrack'), hasAudio ? 'shell.audioFrom' : 'shell.addAudio', {name: state.audioName, seconds: (state.audioOffset / state.speed).toFixed(1)});
    }

    function positionPlayhead(current, len) {
        $('#playhead').style.transform = `translateX(${len ? current / len * $('#tracksArea').clientWidth : 0}px)`;
    }

    // Width changes affect geometry only; retain track nodes, drafts and manual scrolling.
    function resize(current, len, speed) {
        renderRuler(len / speed);
        positionPlayhead(current, len);
    }

    function updateTime(state, current, duration, exporting, force = true) {
        const now = clock();
        if (!force && now - lastUiTime < 100)
            return;
        lastUiTime = now;
        const len = duration(), total = len / state.speed;
        // Use a stable precision throughout short edits, including the shortest
        // valid cut (1 ms) at 4x. Keep whole-second feedback for longer output.
        const decimals = total > 0 && total < 1 ? clamp(2 - Math.floor(Math.log10(total)), 3, 6) : 0;
        const time = clockLabel(current / state.speed, decimals), end = clockLabel(total, decimals);
        const label = `${time} <span>/ ${end}</span>`;
        if (label !== lastTimeLabel) {
            $('#timeDisplay').innerHTML = label;
            setAttr($('#timeDisplay'), 'aria-label', 'shell.seekA11y', {current:time, total:end});
            // Keep the native range in timeline seconds, but describe the visible output clock.
            setAttr($('#seek'), 'aria-valuetext', 'shell.playheadValue', {current:time, total:end});
            lastTimeLabel = label;
        }
        $('#seek').value = current;
        lastCurrent = current;
        lastLen = len;
        positionPlayhead(current, len);
        if (zoom > 1)
            keepPlayheadVisible();
        if (exporting) {
            const progress = Math.round(current / len * 100), bar = $('#exportProgress'), label = $('#exportPercent');
            if (bar)
                bar.style.width = progress + '%';
            if (label)
                label.textContent = progress + '%';
            const status = $('#exportProgressStatus');
            if (status) {
                if (Number.isFinite(progress))
                    status.setAttribute('aria-valuenow', String(clamp(progress, 0, 100)));
                else
                    status.removeAttribute('aria-valuenow');
            }
        }
    }
    return { render, renderLayers, selectClip, resize, updateTime, setCollapsed, isCollapsed: () => collapsed, setZoom, cycleZoom, getZoom: () => zoom, zoomLevels: () => [...ZOOM_LEVELS] };
}
