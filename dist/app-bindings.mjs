import { adjacentCut } from './timeline-view.mjs';
import { cardSelectionTime } from './effects.mjs';
import { clipSeekTime } from './clip-seek.mjs';
import { metadataEditBlocked } from './metadata-edit-availability.mjs';
import {t, message, setAttr} from './i18n.mjs';
import { bindPreviewDrag, bindEditorKeyboard, bindTimelinePinch } from './editor-interactions.mjs';
import { icon } from './ui-format.mjs';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Wires static DOM controls and global shortcuts to the app's editing actions.
// No project state or media resources are owned here.
export function bindUi(app) {
    const { query: $, queryAll: $$ } = app;
    app.icons();
    $('#uiLocale').onchange = event => app.setUiLocale(event.target.value);
    $$('[data-panel]').forEach(button => button.onclick = event => {
        if (button.dataset.panel === app.panel)
            app.togglePanelSheet();
        else
            app.switchPanel(button.dataset.panel, {focusSheet: event?.detail === 0});
    });
    $('.editor-area').addEventListener('focusin', event => app.closePanelSheet({ifCovering: event.target}));
    $('#panelClose')?.addEventListener('click', () => app.closePanelSheet());
    app.document.addEventListener('keydown', event => {
        // Modal dialogs and composition own Escape before the underlying sheet.
        if (event.key === 'Escape' && !app.modal.open && !event.defaultPrevented &&
            !event.isComposing && event.keyCode !== 229)
            app.closePanelSheet();
    });
    app.document.addEventListener('click', event => {
        const ratio = event.target.closest('[data-ratio]'), fit = event.target.closest('[data-fit]'), style = event.target.closest('[data-style]');
        if (ratio)
            app.setRatio(ratio.dataset.ratio);
        if (fit && fit.dataset.fit !== app.state.fit)
            app.edit(() => app.state.fit = fit.dataset.fit);
        if (style)
            app.edit(() => {
                app.state.style = style.dataset.style;
                app.state.captionItalic = app.state.style === 'impact';
                app.state.captionStroke = app.state.style === 'minimal' ? 2 : 3;
            }, app.panel === 'text');
    });
    $('#videoInput').onchange = event => {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = ''; // A refused import must allow the same file to be selected again.
        return app.loadVideo(file);
    };
    $('#audioInput').onchange = event => {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = ''; // A refused import must allow the same file to be selected again.
        return app.loadAudio(file);
    };
    $('#srtInput').onchange = event => event.target.files[0] && app.importSrt(event.target.files[0]);
    $('#projectInput').onchange = event => event.target.files[0] && app.importProjectSettings(event.target.files[0], app.captureSettingsImportClose());
    $('#projectInput').oncancel = () => { app.captureSettingsImportClose(); };
    const nameInput = $('#projectName');
    nameInput.oncompositionstart = () => app.inspectorView.setNameComposing(nameInput, true);
    nameInput.oncompositionend = () => app.inspectorView.setNameComposing(nameInput, false);
    $('#projectName').onchange = event => {
        const name = event.target.value.trim() || t('shell.untitled');
        if (name === app.state.name) {
            // Display normalization alone must not consume Undo or discard Redo.
            event.target.value = name;
            return;
        }
        app.edit(() => {
            app.state.name = name;
            event.target.value = name;
        });
    };
    $('#saveButton').onclick = () => app.saveProject(true);
    $('#projectFilesButton').onclick = () => app.showProjectFiles();
    $('#playButton').onclick = () => app.playing ? app.pause() : app.play();
    $('#timeDisplay').onclick = () => app.openSeek();
    const navigateCut = direction => {
        if (!app.editorReady || app.modal.open || app.exporting || app.loadingMedia || app.transcribing ||
            !app.mediaReady() || app.audioRecording.requesting || app.audioRecording.current) return false;
        const next = adjacentCut(app.state.clips, app.current, direction);
        if (next == null) return false;
        app.pause();
        app.seekTo(next);
        return true;
    };
    $('#previousCutButton').onclick = () => navigateCut(-1);
    $('#nextCutButton').onclick = () => navigateCut(1);
    $('#startButton').onclick = () => {
        app.pause();
        app.seekTo(0);
    };
    const seek = $('#seek');
    const seekFromSlider = time => {
        app.pause();
        app.seekTo(time);
    };
    seek.oninput = event => seekFromSlider(+event.target.value);
    seek.onkeydown = event => {
        // step="any" uses percentage increments in browsers. Keep fine
        // keyboard control on longer timelines with a fractional endpoint.
        if (seek.step !== 'any' || +seek.max < 1 || event.defaultPrevented ||
            event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey ||
            event.ctrlKey || event.metaKey || app.exporting || app.modal.open) return;
        const key = event.key;
        const delta = key === 'ArrowRight' || key === 'ArrowUp' ? .01 :
            key === 'ArrowLeft' || key === 'ArrowDown' ? -.01 : 0;
        if (!delta) return;
        event.preventDefault();
        seekFromSlider(app.current + delta);
    };
    $('#muteButton').onclick = () => {
        app.muted = !app.muted;
        $('#muteButton').innerHTML = icon(app.muted ? 'mute' : 'volume');
        setAttr($('#muteButton'), 'aria-label', app.muted ? 'shell.unmute' : 'shell.mute');
        app.renderInspector();
    };
    $('#speed').onchange = event => app.changeSpeed(event.target.value);
    const gaps = $('#keepGapsButton');
    gaps.onclick = event => {
        if ($('#keepGapsButton') === gaps && !event?.isComposing && event?.keyCode !== 229) app.openKeepGaps('keepGapsButton');
    };
    const framing = $('#openFraming');
    framing.onclick = event => {
        if ($('#openFraming') === framing && !event?.isComposing && event?.keyCode !== 229) app.openFraming('openFraming');
    };
    app.inputHistory.bind($('#zoom'), () => app.state.zoom, value => {
        app.state.zoom = value;
        app.draw();
        app.renderInspector();
        app.scheduleSave();
    });
    app.inputHistory.bind($('#volume'), () => app.state.volume, value => {
        app.state.volume = value;
        app.renderInspector();
        app.scheduleSave();
    });
    const hasPendingDesktopTrim = app.bindTrimDrafts({ start: '#trimStart', end: '#trimEnd',
        startButton: '#trimStartPlayhead', endButton: '#trimEndPlayhead',
        current: () => app.inspectorView.hasTrimTarget(app.state.clips[app.selected]),
    });
    $('#trimButton').onclick = () => app.trim($('#trimStart').valueAsNumber, $('#trimEnd').valueAsNumber);
    $('#splitButton').onclick = app.split;
    $('#duplicateClipButton').onclick = app.duplicate;
    const duplicateRangeButton = $('#duplicateClipRangeButton');
    duplicateRangeButton.onclick = event => app.openClipDuplicate(duplicateRangeButton, event);
    const timelineBody = $('#timelineBody'), zoomLevels = app.timelineView.zoomLevels();
    // In short landscape, the expanded track replaces the canvas. Prefer the
    // preview on first entry and remember explicit choices separately on rotation.
    const collapsedByLayout = { regular: app.timelineView.isCollapsed(), landscape: true };
    let timelineLayout;
    function syncTimelineLayout() {
        const next = app.window.matchMedia?.('(max-height: 560px) and (orientation: landscape)')?.matches
            ? 'landscape' : 'regular';
        if (next === timelineLayout) return;
        timelineLayout = next;
        const focused = app.document.activeElement;
        let collapsed = collapsedByLayout[next];
        if (timelineBody.contains?.(focused)) collapsed = false;
        else if (next === 'landscape' && $('#stage').contains?.(focused)) collapsed = true;
        app.timelineView.setCollapsed(collapsed);
    }
    syncTimelineLayout();
    $('#timelineToggle').onclick = () => {
        const collapsed = !app.timelineView.isCollapsed();
        collapsedByLayout[timelineLayout] = collapsed;
        app.timelineView.setCollapsed(collapsed);
        app.resizePreview();
        app.timelineView.resize(app.current, app.duration(), app.state.speed);
    };
    const refreshTimelineZoom = () => {
        // Bindings precede restore; until the first full render, keep that route.
        if (!app.editorReady) return app.renderTimeline();
        app.timelineView.resize(app.current, app.duration(), app.state.speed);
        app.updateTime(); // Retain playhead following and export/time feedback.
    };
    $('#timelineZoom').onclick = () => {
        app.timelineView.cycleZoom();
        refreshTimelineZoom();
    };
    bindTimelinePinch(timelineBody, {
        zoomLevels,
        getTracksRect: () => $('#tracksArea').getBoundingClientRect(),
        getZoom: () => app.timelineView.getZoom(),
        setZoom: value => app.timelineView.setZoom(value),
        render: refreshTimelineZoom,
    });
    $('#deleteButton').onclick = event => {
        if (app.state.clips.length <= 1 || !app.state.clips[app.selected] || metadataEditBlocked(app) ||
            app.modal.open || event?.isComposing || event?.keyCode === 229)
            return;
        app.pause();
        app.edit(() => {
            app.state.clips.splice(app.selected, 1);
            app.selected = Math.min(app.selected, app.state.clips.length - 1);
        }, app.panel === 'settings');
        const time = clipSeekTime(app.state.clips, app.selected);
        if (time !== null) app.seekTo(time);
    };
    $('#removeClipRangeButton').onclick = event => { if (!event?.isComposing) app.openClipRange($('#removeClipRangeButton')); };
    $('#moveClipButton').onclick = event => { if (!event?.isComposing) app.openClipMove($('#moveClipButton')); };
    for (const [id, delta] of [['moveLeft', -1], ['moveRight', 1]])
        $('#' + id).onclick = event => {
            if (!app.modal.open && !event?.isComposing && event?.keyCode !== 229) app.moveClip(app.selected + delta);
        };
    $('#undoButton').onclick = () => app.undo();
    $('#redoButton').onclick = () => app.undo(true);
    $('#videoTrack').onclick = event => {
        const clip = event.target.closest('[data-clip]');
        if (!clip)
            return;
        app.pause();
        const previous = app.selected;
        app.selected = +clip.dataset.clip;
        const current = app.state.clips[app.selected], rect = clip.getBoundingClientRect();
        const offset = app.state.clips.slice(0, app.selected).reduce((sum, item) => sum + (item.end - item.start), 0);
        const fraction = event.detail === 0 ? 0 : clamp((event.clientX - rect.left) / rect.width, 0, .999);
        const time = clipSeekTime(app.state.clips, app.selected, offset + fraction * (current.end - current.start));
        if (time !== null) app.seekTo(time);
        app.renderInspector();
        app.timelineView.selectClip(app.selected, previous);
        app.openInspector('clip');
        if (app.panel === 'settings' && app.selected !== previous)
            app.renderPanel();
    };
    $('#ruler').onclick = event => {
        app.pause();
        const rect = event.currentTarget.getBoundingClientRect();
        app.seekTo((event.clientX - rect.left) / rect.width * app.duration());
    };
    $('#captionTrack').onclick = app.navigateCaption;
    $('#audioTrack').onclick = () => app.switchPanel('audio');
    $('#ratioShortcut').onclick = () => app.switchPanel('settings');
    $('#titleTrack').onclick = event => {
        const id = event.target.closest('[data-track-card]')?.dataset.trackCard;
        if (id) {
            app.selectedCard = id;
            app.effectTab = 'cards';
            const card = app.state.overlays.find(item => item.id === id);
            app.pause();
            if (card) app.seekTo(cardSelectionTime(app.state, card));
            app.switchPanel('effects');
        }
        else {
            app.textLayer = event.target.closest('[data-track-layer]')?.dataset.trackLayer || 'title';
            app.switchPanel('text');
        }
    };
    $('#safeButton').onclick = () => {
        const button = $('#safeButton');
        $('#safeGuide').hidden = !$('#safeGuide').hidden;
        button.setAttribute('aria-pressed', !$('#safeGuide').hidden);
    };
    $('#resetButton').onclick = app.confirmReset;
    $('#exportButton').onclick = app.exportDialog;
    $('#helpButton').onclick = app.showHelp;
    app.modal.addEventListener('cancel', event => {
        if (app.exporting)
            event.preventDefault();
    });
    app.canvas.addEventListener('contextrestored', app.requestDraw);
    bindPreviewDrag(app.canvas, {
        getProject: () => app.state,
        videoRegion: app.videoRegion,
        blocked: () => app.exporting || app.persistence.restorePhase === 'restoring',
        pause: () => app.pause(),
        selection: () => {
            const scene = app.selectedSceneLayer();
            return { scene, mode: scene ? 'scene' : app.panel === 'text' && app.textLayer !== 'frame' ? app.textLayer : 'video' };
        },
        snapshot: () => {
            const project = app.state, history = app.history;
            const previousHistory = history.slice(), previousFuture = app.future;
            app.snapshot();
            const ownedFuture = app.future, length = history.length, entry = history.at(-1);
            // Every later snapshot replaces future, even identical snapshots at the history cap.
            return () => {
                if (app.state !== project || app.history !== history || app.future !== ownedFuture ||
                    ownedFuture.length || history.length !== length || history.at(-1) !== entry)
                    return false;
                try {
                    if (JSON.stringify(project) !== entry)
                        return false;
                } catch { return false; }
                history.splice(0, history.length, ...previousHistory);
                app.future = previousFuture;
                $('#undoButton').disabled = !history.length;
                $('#redoButton').disabled = !previousFuture.length;
                return true;
            };
        },
        preview: () => {
            app.updateLayerGuide();
            app.requestDraw();
        },
        commit: () => {
            app.changed();
            if (app.panel === 'text' || app.panel === 'effects')
                app.renderPanel();
        },
    });
    bindEditorKeyboard(app.document, {
        blocked: () => app.modal.open || app.exporting,
        characterShortcutsEnabled: () => app.characterShortcutsEnabled !== false,
        stepBlocked: () => !app.mediaReady() || app.loadingMedia ||
            app.transcribing || app.audioRecording.requesting || app.audioRecording.current,
        stepOutput: direction => {
            app.pause();
            app.seekTo(app.current + direction * app.state.speed / 30);
        },
        navigateCut,
        togglePlayback: () => app.playing ? app.pause() : app.play(),
        undo: redo => app.undo(redo),
        save: () => app.saveProject(true),
        seekBy: delta => {
            app.pause();
            app.seekTo(app.current + delta);
        },
    });
    app.window.addEventListener('resize', () => {
        syncTimelineLayout();
        app.resizePreview();
        app.syncPanelSheet();
        app.timelineView.resize(app.current, app.duration(), app.state.speed);
    });
    app.document.addEventListener('visibilitychange', () => {
        if (app.document.hidden) {
            if (app.exporting) {
                app.stopExport(true);
                app.toast(message('shell.hiddenExport'));
            }
            else
                app.pause();
        }
    });
    app.window.addEventListener('storage', event => {
        if (event.storageArea === app.window.localStorage) app.persistence.storageChanged(event.key);
    });
    app.window.addEventListener('beforeunload', event => {
        if (app.exporting || app.audioRecording.current || app.persistence.hasUnsavedChanges() ||
            app.hasPendingProjectInput() || hasPendingDesktopTrim()) {
            event.preventDefault();
            event.returnValue = true;
        }
    });
    app.video.addEventListener('seeked', app.requestDraw);
    app.video.addEventListener('error', () => app.playback.handleVideoError());
}
