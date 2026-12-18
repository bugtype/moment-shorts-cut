import { buildTimelineEntries, locateTimelineEntry } from './timeline-index.mjs';
import {createToolFinder} from './tool-finder.mjs';
import { createClipDuplicateDialog } from './clip-duplicate-dialog.mjs';
import { createClipComplementDialog } from './clip-complement-dialog.mjs';
import { createFramingDialog } from './framing-dialog.mjs';
import { downloadBlob } from './download.mjs';
import { createTemplateScene } from './template-scene.mjs';
import { createCaptionWorkspace } from './caption-workspace.mjs';
import { createSessionMedia } from './session-media.mjs';
import { createSessionMediaDialog } from './session-media-dialog.mjs';
import { createClipRange } from './clip-range.mjs';
import { createClipMove } from './clip-move.mjs';
import { createPreviewExport } from './preview-export.mjs';
import { createSpeedDialog } from './speed-dialog.mjs';
import {createShellPresentation} from './shell-presentation.mjs';
import {text, message, formatError, initLocale, getLocale, setLocale, onLocaleChange} from './i18n.mjs';
import { createSeekDialog } from './seek-dialog.mjs';
import { createTextFileWorkflow } from './text-file-workflow.mjs';
import { createMediaSources } from './media-sources.mjs';
import { createProjectPersistence } from './project-persistence.mjs';
import { createCaptionGeneration } from './caption-generation.mjs';
import { createInspectorView } from './inspector-view.mjs';
import { createTemplatePreview } from './template-preview.mjs';
import { createVideoExport } from './video-export.mjs';
import { createAudioRecording } from './audio-recording.mjs';
import { createTranscriptionClient } from './transcription-client.mjs';
import { createDemoProject } from './core/project.mjs';
import { prepareCommand } from './core/commands.mjs';
import { CommandError } from './core/validation.mjs';
import { createEditorService } from './integration/editor-service.mjs';
import { createTimelineView } from './timeline-view.mjs';
import { createInputHistory } from './input-history.mjs';
import { retimeOutputLayers } from './effects.mjs';
import { applyTemplate, visualPreset } from './template-catalog.mjs';
import { createTemplateWorkspace } from './template-workspace.mjs';
import { createCompositionRenderer } from './composition-renderer.mjs';
import { videoFrame } from './typography.mjs';
import { createProjectStore } from './project-store.mjs';
import { createPlayback } from './playback.mjs';
import { createExportFlow } from './export-flow.mjs';
import { createMediaLoader } from './media-loader.mjs';
import { createDesignWorkspace } from './design-workspace.mjs';
import { createWorkspacePanels } from './workspace-panels.mjs';
import { bindUi } from './app-bindings.mjs';
import { createEditingActions } from './editing-actions.mjs';
import { createCaptionFlow } from './caption-flow.mjs';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function icons(root = document) { shellPresentation.icons(root); }

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const initial = () => createDemoProject();

// App-owned mutable session state. The `app` facade below lets extracted modules
// read and update these bindings without sharing module scope.
let state = initial(), current = 0, selected = 0, playing = false, panel = 'templates';
let textLayer = 'title', history = [], future = [], exporting = false, muted = false;
let transcribing = false, transcriptionStatus = '', exportCancelled = false;
let timelineCache = null, frameHandle = 0, paintHandle = 0, lastDrawTime = -Infinity;
let playRequest = 0, loadingMedia = false, lastTick = 0, sampleRaster = null;
let effectTab = 'cards', selectedCard = null, cardPlaybackEnd = null;
let editorReady = false, resolveEditorReady;
// Accessibility preference for this page session, not authored project data.
let characterShortcutsEnabled = true;
const editorReadyPromise = new Promise(resolve => {
    resolveEditorReady = resolve;
});

const video = $('#sourceVideo'), audio = $('#sourceAudio'), canvas = $('#preview');
const ctx = canvas.getContext('2d'), sample = new Image(), modal = $('#modal');
const shellPresentation = createShellPresentation({
    findTools: () => toolFinder.open(),
    getCharacterShortcuts: () => characterShortcutsEnabled,
    setCharacterShortcuts: enabled => { characterShortcutsEnabled = enabled; },
    query: $, queryAll: $$, document, modal, openDialog: (...args) => modalOpen(...args),
    downloadSettings: () => downloadProjectSettings(),
    downloadGraphicsText: () => downloadGraphicsText(),
    canRelink: () => persistence.restorePhase === 'failed' && persistence.recoveryValid,
    relink: () => sessionMediaDialog.open(),
    filesBlocked: () => !editorReady || exporting,
    setTimer: (callback, delay) => setTimeout(callback, delay), clearTimer: timer => clearTimeout(timer),
});
const composition = createCompositionRenderer(() => document.createElement('canvas'), { getFonts: () => document.fonts, onFontsReady: () => requestDraw() });
const projectStore = createProjectStore();
const sources = createMediaSources({ video, audio });
const inspectorView = createInspectorView($, $$);
const timelineView = createTimelineView($, () => performance.now());
const videoExport = createVideoExport({
    createCanvas: () => document.createElement('canvas'),
    createRecorder: (stream, options) => new MediaRecorder(stream, options),
    onRelease: () => {
        exporting = false;
        document.body.classList.remove('exporting');
    },
});
const transcription = createTranscriptionClient(() => new Worker('./transcribe-worker.js', { type: 'module' }));
const captionGeneration = createCaptionGeneration({
    transcription,
    getProject: () => state,
    getFile: source => source === 'audio' ? sources.audioFile : sources.videoFile,
    getDuration: () => duration(),
});
const audioRecording = createAudioRecording({
    prepare: () => pause(),
    onReady: (file, recorder) => loadAudio(file, recorder),
    onError: message => toast(message),
    onIdle: () => {
        if (panel === 'audio')
            renderPanel();
    },
    onProgress: () => workspacePanels.syncRecordingControl(),
    onStateChange: () => workspacePanels.syncRecordingControl(),
});
const persistence = createProjectPersistence({
    store: projectStore, sources,
    confirmOverwrite: save => shellPresentation.confirmOverwrite(save),
    getProject: () => state,
    replaceProject: project => { state = project; timelineCache = null; },
    saveStatus: (text, ok) => saveStatus(text, ok),
    toast: message => toast(message),
    pause: () => pause(),
});
const sessionMedia = createSessionMedia({
    getProject: () => state, persistence, sources, video, audio,
    blocked: () => !editorReady || exporting || loadingMedia || transcribing || audioRecording.requesting || audioRecording.current,
    toast: value => toast(value),
});
const sessionMediaDialog = createSessionMediaDialog({
    getProject: () => state, persistence, controller: sessionMedia, query: $, modal,
    openModal: (...args) => modalOpen(...args), pause,
    refresh: () => { seekTo(current); renderPanel(); requestDraw(); }, toast: value => toast(value),
    blocked: () => !editorReady || exporting || loadingMedia || transcribing || audioRecording.requesting || audioRecording.current,
});

const templatePreview = createTemplatePreview({
    composition, scene: () => createTemplateScene(app),
    getMedia: () => ({ source: sampleRaster || sample, ready: sample.complete && !!sampleRaster }),
    modal,
    openModal: (title, body, foot) => modalOpen(title, body, foot),
    query: $,
    onApply: (template, withContent) => {
        const active = document.activeElement, preview = $('#templateDemo');
        const returnFocus = panel === 'templates' && document.hasFocus?.() && modal.contains?.(active)
            ? templateWorkspace.captureFocusReturn(template.id) : null;
        if (template.custom)
            edit(() => applyTemplate(state, template, withContent));
        else if (!runEditorCommand('template.apply', { templateId: template.id, withContent }))
            return;
        modal.close();
        selectedCard = state.overlays[0]?.id;
        if (template.custom || panel !== 'templates') renderPanel();
        seekTo(0);
        toast(message(withContent ? 'shell.templateContent' : 'shell.templateStyle'));
        if (panel === 'templates' && document.hasFocus?.() && $('#templateDemo') === preview &&
            (document.activeElement === active || document.activeElement === document.body))
            returnFocus?.();
    },
});
const templateWorkspace = createTemplateWorkspace({
    getProject: () => state,
    query: $, modal,
    openModal: (title, body, foot) => modalOpen(title, body, foot),
    thumbnail: templatePreview.draw,
    preview: template => { pause(); templatePreview.open(template); },
    refresh: () => { if (panel === 'templates') renderPanel(); },
    navigate: next => switchPanel(next),
    download: (blob, name) => download(blob, name),
    toast: message => toast(message),
});
const savePreview = createPreviewExport({
    getProject: () => state, getMedia: () => [sources.videoFile, sources.audioFile],
    getCanvas: () => canvas, createCanvas: () => document.createElement('canvas'),
    blocked: () => !editorReady || exporting || loadingMedia || transcribing || !sessionMedia.mediaReady() || audioRecording.requesting || audioRecording.current,
    download: (blob, name) => download(blob, name), toast: value => toast(value),
});
const seekDialog = createSeekDialog({
    getProject: () => state, getCurrent: () => current, getDuration: () => duration(),
    getMedia: () => [sources.videoFile, sources.audioFile], query: $, modal,
    openModal: (...args) => modalOpen(...args),
    blocked: () => !editorReady || exporting || loadingMedia || transcribing || !sessionMedia.mediaReady() || audioRecording.requesting || audioRecording.current,
    pause, seek: time => seekTo(time), toast: message => toast(message),
});
const speedDialog = createSpeedDialog({
    getProject: () => state, getMedia: () => [sources.videoFile, sources.audioFile], query: $, modal,
    openModal: (...args) => modalOpen(...args),
    blocked: () => !editorReady || exporting || loadingMedia || transcribing || (persistence.restorePhase !== 'ready' && !(persistence.restorePhase === 'failed' && persistence.recoveryValid)) || audioRecording.requesting || audioRecording.current,
    execute: runEditorCommand, toast: message => toast(message),
});
const inputHistory = createInputHistory(snapshot, () => exporting || persistence.restorePhase === 'restoring');

function timelineIndex() {
    if (timelineCache?.clips === state.clips)
        return timelineCache;
    const { entries, total } = buildTimelineEntries(state.clips);
    return timelineCache = { clips: state.clips, entries, total };
}
const duration = () => timelineIndex().total;
function locate(t) {
    const { entries } = timelineIndex();
    return locateTimelineEntry(entries, t);
}

const editorService = createEditorService({
    getProject() {
        if (!editorReady)
            throw new CommandError('BUSY', message('shell.editorLoading'));
        if (persistence.restorePhase === 'failed' && !persistence.recoveryValid)
            throw new CommandError('RECOVERY_REQUIRED', persistence.restoreMessage);
        return structuredClone(state);
    },
    commitProject: commitCommandProject,
    formatErrorMessage: formatError,
});
const { importProjectSettings, downloadProjectSettings, downloadGraphicsText, importSrt, downloadSrt, downloadSubtitles } = createTextFileWorkflow({
    getProject: () => state,
    execute: (...args) => editorService.execute(...args),
    query: $,
    closeModal: () => {}, // Programmatic imports do not own a dialog.
    focusImportedCaption: () => { if (panel === 'captions') focusCaption(0); },
    settingsUnavailable: () => settingsUnavailable(),
    download: (blob, name) => download(blob, name),
    toast: message => toast(message),
});

// The facade is the single integration point between app-owned state and the
// extracted playback, export, media, workspace and binding modules.
const app = {
    get state() { return state; }, set state(value) { state = value; },
    get current() { return current; }, set current(value) { current = value; },
    get selected() { return selected; }, set selected(value) { selected = value; },
    get playing() { return playing; }, set playing(value) { playing = value; },
    get panel() { return panel; }, set panel(value) { panel = value; },
    get textLayer() { return textLayer; }, set textLayer(value) { textLayer = value; },
    get history() { return history; }, set history(value) { history = value; },
    get future() { return future; }, set future(value) { future = value; },
    get exporting() { return exporting; }, set exporting(value) { exporting = value; },
    get exportCancelled() { return exportCancelled; }, set exportCancelled(value) { exportCancelled = value; },
    get muted() { return muted; }, set muted(value) { muted = value; },
    get characterShortcutsEnabled() { return characterShortcutsEnabled; },
    get transcribing() { return transcribing; }, set transcribing(value) { transcribing = value; },
    get transcriptionStatus() { return transcriptionStatus; }, set transcriptionStatus(value) { transcriptionStatus = value; },
    get timelineCache() { return timelineCache; }, set timelineCache(value) { timelineCache = value; },
    get frameHandle() { return frameHandle; }, set frameHandle(value) { frameHandle = value; },
    get paintHandle() { return paintHandle; }, set paintHandle(value) { paintHandle = value; },
    get lastDrawTime() { return lastDrawTime; }, set lastDrawTime(value) { lastDrawTime = value; },
    get lastTick() { return lastTick; }, set lastTick(value) { lastTick = value; },
    get playRequest() { return playRequest; }, set playRequest(value) { playRequest = value; },
    get loadingMedia() { return loadingMedia; }, set loadingMedia(value) { loadingMedia = value; },
    get sampleRaster() { return sampleRaster; }, set sampleRaster(value) { sampleRaster = value; },
    get effectTab() { return effectTab; }, set effectTab(value) { effectTab = value; },
    get selectedCard() { return selectedCard; }, set selectedCard(value) { selectedCard = value; },
    get cardPlaybackEnd() { return cardPlaybackEnd; }, set cardPlaybackEnd(value) { cardPlaybackEnd = value; },
    get editorReady() { return editorReady; }, set editorReady(value) { editorReady = value; },
    get panelRevision() { return workspacePanels.revision(); },

    query: $, queryAll: $$, document, window, canvas, ctx, video, audio, sample, modal, savePreview,
    composition, templateWorkspace,
    videoRegion: (project, rect) => videoFrame(project.design, rect.width, rect.height),
    get captionPanel() { return captionWorkspace; },
    hasPendingProjectInput: () => captionWorkspace.hasPendingRowEdits() ||
        inspectorView.hasPendingName(state) || workspacePanels.hasPendingTrim() ||
        workspacePanels.hasPendingAudio() || designWorkspace.hasPendingInput(),
    sources, persistence, videoExport, captionGeneration, audioRecording,
    inspectorView, timelineView, inputHistory,
    initial, icons, visualSettings,
    setUiLocale: value => setLocale(value),
    duration: () => duration(), locate: t => locate(t),
    updateTime: force => updateTime(force),
    updateLayerGuide: () => updateLayerGuide(),
    renderPanel: () => renderPanel(), renderInspector: () => renderInspector(),
    renderTimeline: () => renderTimeline(), resizePreview: () => resizePreview(),
    openInspector: section => openInspector(section), setRatio: value => setRatio(value),
    edit: (change, refresh) => edit(change, refresh), snapshot: () => snapshot(),
    changed: () => changed(), scheduleSave: () => scheduleSave(),
    persistMedia: () => persistMedia(), saveProject: show => saveProject(show),
    mediaReady: () => sessionMedia.mediaReady(), mediaBlocked: (show = true) => sessionMedia.mediaBlocked(show),
    recoveryBlocked: (show = true) => recoveryBlocked(show),
    runEditorCommand: (name, args) => runEditorCommand(name, args),
    showProjectFiles: () => shellPresentation.showProjectFiles(),
    openKeepGaps: trigger => clipComplementDialog.open(trigger),
    openFraming: trigger => framingDialog.open(trigger),
    changeSpeed: value => speedDialog.change(value), openSeek: () => seekDialog.open(), showHelp: () => showHelp(), toast: message => toast(message),
    modalOpen: (title, body, footer) => modalOpen(title, body, footer),
    confirmReset: () => confirmReset(), download: (blob, name) => download(blob, name),
    openClipRange: trigger => clipRange.open(trigger),
    openClipDuplicate: (trigger, event) => clipDuplicate.open(trigger, event),
    openClipMove: trigger => clipMove.open(trigger), moveClip: index => clipMove.move(index),
    bindTrimDrafts: options => editingActions.bindTrimDrafts(options),
    trim: (start, end) => trim(start, end), split: () => split(), duplicate: () => editingActions.duplicate(), undo: redo => undo(redo),
    generateCaptions: () => generateCaptions(), downloadSubtitles: (format, range) => downloadSubtitles(format, range),
    importSrt: (file, options) => importSrt(file, options),
    importProjectSettings: (file, closeOwnedDialog) => importProjectSettings(file, closeOwnedDialog),
    captureSettingsImportClose: () => shellPresentation.captureImportClose(),
    exportDialog: () => exportDialog(),
    stopExport: cancelled => stopExport(cancelled),
    get loopPreview() { return playback.loopPreview; }, setLoopPreview: value => playback.setLoopPreview(value),
    play: () => play(), pause: () => pause(), seekTo: t => seekTo(t),
    draw: () => draw(), requestDraw: () => requestDraw(),
    ensureAudio: () => ensureAudio(), seekVideo: time => seekVideo(time),
    loadVideo: file => loadVideo(file), loadAudio: (file, recording) => loadAudio(file, recording),
    toggleRecording: () => toggleRecording(), switchPanel: (next, options) => switchPanel(next, options),
    closePanelSheet: options => workspacePanels.closePanelSheet(options),
    togglePanelSheet: () => workspacePanels.togglePanelSheet(),
    syncPanelSheet: () => workspacePanels.syncPanelSheet(),
    navigateCaption: event => navigateCaption(event), focusCaption: index => focusCaption(index),
    releaseDesignView: () => designWorkspace.releaseView(),
    renderDesignPanel: target => renderDesignPanel(target),
    renderEffects: target => renderEffects(target),
    selectedSceneLayer: () => selectedSceneLayer(),
    revokeObjectURL: url => URL.revokeObjectURL(url),
};

const playback = createPlayback(app, {
    requestFrame: callback => requestAnimationFrame(callback),
    cancelFrame: id => cancelAnimationFrame(id),
    createAudioContext: () => new AudioContext(),
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: timer => clearTimeout(timer),
    clock: () => performance.now(),
});
app.playback = playback;

const mediaLoader = createMediaLoader(app, {
    createObjectURL: file => URL.createObjectURL(file),
    revokeObjectURL: url => URL.revokeObjectURL(url),
    createAudio: () => new Audio(),
});
const captionWorkspace = createCaptionWorkspace(app);
const designWorkspace = createDesignWorkspace(app);
const clipComplementDialog = createClipComplementDialog(app);
const framingDialog = createFramingDialog(app);
const workspacePanels = createWorkspacePanels(app);
const toolFinder = createToolFinder(app);
const exportFlow = createExportFlow(app, {
    isTypeSupported: mime => MediaRecorder.isTypeSupported(mime),
    hasMediaRecorder: () => typeof MediaRecorder !== 'undefined',
    body: () => document.body,
    fontsReady: () => document.fonts.ready,
});
const editingActions = createEditingActions(app);
const clipMove = createClipMove(app);
const clipRange = createClipRange(app);
const clipDuplicate = createClipDuplicateDialog(app);
const captionFlow = createCaptionFlow(app);

sample.onload = () => {
    const raster = document.createElement('canvas');
    raster.width = 540;
    raster.height = 960;
    raster.getContext('2d').drawImage(sample, 0, 0, 540, 960);
    raster.addEventListener('contextrestored', () => {
        if (sampleRaster !== raster) return;
        raster.getContext('2d').drawImage(sample, 0, 0, 540, 960);
        requestDraw();
    });
    // complete also includes failed images; publish only successfully drawn pixels.
    sampleRaster = raster;
    requestDraw();
    if (panel === 'templates')
        renderPanel();
};
sample.src = './sample.svg';

function snapshot() {
    inputHistory.reset();
    history.push(JSON.stringify(state));
    if (history.length > 40)
        history.shift();
    future = [];
}
function changed() {
    // Commands and undo can remove the selected card; keep panel and preview targets aligned.
    if (!state.overlays.some(card => card.id === selectedCard))
        selectedCard = state.overlays[0]?.id || null;
    timelineCache = null;
    renderTimeline();
    renderInspector();
    updateLayerGuide();
    requestDraw();
    scheduleSave();
}
function edit(change, refresh = false) {
    if (exporting || persistence.restorePhase === 'restoring')
        return;
    const previousDuration = duration() / state.speed;
    snapshot();
    change();
    timelineCache = null;
    retimeOutputLayers(state, previousDuration, duration() / state.speed);
    current = clamp(current, 0, duration());
    changed();
    if (refresh)
        renderPanel();
}

function commitCommandProject(next, { command } = {}) {
    if (!editorReady || exporting || loadingMedia || transcribing || audioRecording.requesting || audioRecording.current)
        throw new CommandError('BUSY', message('shell.operationBusy'));
    if (command === 'project.import' && (next.kind !== state.kind || (next.kind === 'video' && (next.fileName !== state.fileName || Math.abs(next.duration - state.duration) > .05)) || next.audioName !== state.audioName))
        throw new CommandError('MEDIA_RELINK_REQUIRED', message('shell.mediaRelink'));
    if (next.kind === 'video' && sessionMedia.mediaReady() && Number.isFinite(video.duration)) {
        // Imported duration metadata does not extend the media actually available in this tab.
        const index = next.clips.findIndex(clip => clip.end > video.duration);
        if (index !== -1)
            throw new CommandError('INVALID_ARGUMENT', message('errors.clipRange'), `project.clips[${index}]`);
    }
    // Non-timeline commands clone clips without changing the trim draft's target.
    const preserveTrim = ['project.update', 'effects.update', 'overlays.update', 'overlays.move', 'overlays.add', 'overlays.remove', 'title.update', 'credit.update', 'captions.replace', 'captions.append', 'captions.update', 'captions.insert', 'captions.remove', 'captions.merge', 'captions.split', 'captions.split.long', 'captions.import', 'captions.timing.shift', 'captions.text.replace', 'captions.style.update', 'captions.speaker.assign'].includes(command) && inspectorView.hasTrimTarget(state.clips[selected]);
    pause();
    snapshot();
    state = next;
    timelineCache = null;
    selected = clamp(selected, 0, state.clips.length - 1);
    current = clamp(current, 0, duration());
    if (!state.overlays.some(card => card.id === selectedCard))
        selectedCard = state.overlays[0]?.id || null;
    // The command is already applied. A fallible view refresh must not report a
    // rejected edit and invite a duplicate retry of a non-idempotent command.
    try {
        if (preserveTrim)
            inspectorView.retargetTrim(state.clips[selected]);
        changed();
        renderPanel();
        resizePreview();
        seekTo(current);
    } catch {
        // changed() may have failed before reaching the existing guarded save path.
        try { scheduleSave(); } catch { /* Saving status can also be unavailable. */ }
        try { toast(message('shell.changeAppliedViewFailed')); } catch { /* Keep the committed outcome. */ }
    }
}
function runEditorCommand(name, args) {
    try {
        const result = prepareCommand(state, name, args);
        if (result.project)
            commitCommandProject(result.project, { command: name });
        return true;
    }
    catch (error) {
        toast(error?.messageKey ? error : error.message || message('shell.changeFailed'));
        return false;
    }
}

function showHelp() { shellPresentation.showHelp(); }
function toast(value) { shellPresentation.toast(value); }
function saveStatus(value, ok = true) { shellPresentation.saveStatus(value, ok); }
function setRatio(value) {
    // Re-selecting the current ratio is not an edit; preserve playback and Redo.
    if (value === state.ratio)
        return;
    runEditorCommand('project.update', { patch: { ratio: value } });
}
function openInspector(section) {
    inspectorView.open(section);
}
function renderInspector() {
    inspectorView.render(state, selected, history.length, future.length);
    playback.applyVolumes(muted);
    video.playbackRate = state.speed;
    audio.playbackRate = state.speed;
}
function renderTimeline() {
    timelineView.render(state, duration(), { selected, thumbnail: sources.thumbnail, hasAudio: !!sources.audioFile });
    updateTime();
}
function updateTime(force = true) {
    timelineView.updateTime(state, current, duration, exporting, force);
}
function visualSettings() {
    return visualPreset(state);
}

// Thin wrappers keep the public editor surface (and test harness hooks) stable
// while the implementations live in their responsibility modules.
function draw() { playback.draw(); }
function requestDraw() { playback.requestDraw(); }
function ensureAudio() { return playback.ensureAudio(); }
function seekTo(t) { playback.seekTo(t); }
function play() { return playback.play(); }
function pause() { playback.pause(); }
function tick(now) { playback.tick(now); }
function seekVideo(time) { return playback.seekVideo(time); }
function resizePreview() { playback.resizePreview(); workspacePanels.syncPreviewExportLabel(); }
function loadVideo(file) { return mediaLoader.loadVideo(file); }
function loadAudio(file, recording) { return mediaLoader.loadAudio(file, recording); }
function toggleRecording() { return mediaLoader.toggleRecording(); }
function renderPanel() { workspacePanels.renderPanel(); }
function switchPanel(next, options) { workspacePanels.switchPanel(next, options); }
function navigateCaption(event) { workspacePanels.navigateCaption(event); }
function focusCaption(index) { workspacePanels.focusCaption(index); }
function renderDesignPanel(target) { designWorkspace.renderDesignPanel(target); }
function renderEffects(target) { designWorkspace.renderEffects(target); }
function updateLayerGuide() { designWorkspace.updateLayerGuide(); }
function selectedSceneLayer() { return designWorkspace.selectedSceneLayer(); }
function exportDialog() { exportFlow.exportDialog(); }
function startExport(type, quality) { return exportFlow.startExport(type, quality); }
function stopExport(cancelled) { exportFlow.stopExport(cancelled); }
function bind() { bindUi(app); }

function trim(start, end) { return editingActions.trim(start, end); }
function split() { return editingActions.split(); }
function undo(redo = false) { return editingActions.undo(redo); }
function modalOpen(title, body, footer = '') { shellPresentation.modalOpen(title, body, footer); }
function confirmReset() { return editingActions.confirmReset(); }
function download(blob, name) {
    downloadBlob(blob, name, {document, URL, setTimer: setTimeout});
}
function generateCaptions() { return captionFlow.generateCaptions(); }
function recoveryBlocked(show = true) { return persistence.recoveryBlocked(show); }
function settingsUnavailable() { return persistence.settingsUnavailable(); }
function scheduleSave() { persistence.scheduleSave(); }
function saveProject(show = false) { return persistence.saveProject(show); }
function persistMedia() { persistence.persistMedia(); }

async function init() {
    sessionMedia.invalidate();
    let preferenceStorage;
    try { preferenceStorage = localStorage; } catch { /* Language works without storage. */ }
    initLocale({storage: preferenceStorage, languages: globalThis.navigator?.languages || [], document});
    $('#uiLocale').value = getLocale();
    onLocaleChange(value => { $('#uiLocale').value = value; });
    bind();
    editorReady = false;
    await persistence.restore();
    document.body.classList.toggle('restore-failed', persistence.restorePhase === 'failed');
    renderInspector();
    renderTimeline();
    resizePreview();
    switchPanel(panel, { openSheet: false });
    document.fonts.ready.then(() => {
        composition.clear();
        requestDraw();
        if (panel === 'templates')
            renderPanel();
    });
    editorReady = true;
    resolveEditorReady();
}
window.moment = Object.freeze({
    apiVersion: 1,
    ready: editorReadyPromise,
    execute(name, args, beforeCommit) {
        // Keep the service's validation of caller hooks; local UI/file replacements
        // use their existing paths and do not implicitly commit or discard drafts here.
        if (beforeCommit !== undefined && typeof beforeCommit !== 'function')
            return editorService.execute(name, args, beforeCommit);
        return editorService.execute(name, args, () => {
            if (panel === 'captions' && captionWorkspace.hasPendingEdits())
                throw new CommandError('CONFLICT', message('errors.captionDraftConflict'));
            if (inspectorView.hasPendingName(state))
                throw new CommandError('CONFLICT', message('errors.projectNameDraftConflict'));
            if (workspacePanels.hasPendingTrim())
                throw new CommandError('CONFLICT', message('errors.trimDraftConflict'));
            if (workspacePanels.hasPendingAudio())
                throw new CommandError('CONFLICT', message('errors.audioDraftConflict'));
            if (designWorkspace.hasPendingInput())
                throw new CommandError('CONFLICT', message('errors.designDraftConflict'));
            return beforeCommit?.();
        });
    },
    describe: editorService.describe,
    capabilities: editorService.capabilities,
    downloadProject: downloadProjectSettings,
    importProject: importProjectSettings
});
init();
