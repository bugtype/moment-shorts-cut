import { message as msg, formatError } from './i18n.mjs';
import { createDemoProject, readProjectDocument } from './core/project.mjs';
import { identifyMedia, takeLocalMedia, withLocalMedia } from './media-identity.mjs';

// Session-only guard: failed restores must never overwrite the stored project/media.
export function createProjectPersistence({ store, sources, getProject, replaceProject, saveStatus, toast, pause }, {
    readSettings = key => localStorage.getItem(key),
    writeSettings = (key, value) => localStorage.setItem(key, value),
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = timer => clearTimeout(timer),
} = {}) {
    let restoreNotice = msg('errors.restoring'), savedSettings, savedVideo, savedAudio, pendingMediaWrite = false;
    let mediaReference = null;
    const persistence = {
        restorePhase: 'restoring',
        get restoreMessage() { return formatError(restoreNotice); },
        get mediaReference() { return mediaReference; },
        set restoreMessage(value) { restoreNotice = value; },
        recoveryValid: false, recoveryBaseline: '', saveTimer: undefined, pendingSave: Promise.resolve(),
        recoveryBlocked, settingsUnavailable, hasUnsavedChanges, scheduleSave, saveProject, persistMedia, restore,
    };
    function recoveryBlocked(show = true) {
        if (persistence.restorePhase === 'ready')
            return false;
        saveStatus(restoreNotice, false);
        if (show)
            toast(restoreNotice);
        return true;
    }
    function settingsUnavailable() {
        if (persistence.restorePhase === 'ready' || (persistence.restorePhase === 'failed' && persistence.recoveryValid))
            return false;
        recoveryBlocked();
        return true;
    }
    function rememberSave(settings, video, audio) {
        savedSettings = settings;
        // A replacement can have identical project JSON. Don't retain the retired files.
        savedVideo = video ? new WeakSet([video]) : null;
        savedAudio = audio ? new WeakSet([audio]) : null;
    }
    function changedFile(saved, file) {
        return saved ? !saved.has(file) : !!file;
    }
    function hasUnsavedChanges() {
        if (persistence.restorePhase === 'failed')
            return JSON.stringify(getProject()) !== persistence.recoveryBaseline;
        return persistence.restorePhase === 'ready' &&
            (pendingMediaWrite || changedFile(savedVideo, sources.videoFile) || changedFile(savedAudio, sources.audioFile) ||
                JSON.stringify(getProject()) !== savedSettings ||
                store.hasStoredMedia?.(sources.videoFile, sources.audioFile) === false);
    }
    function scheduleSave() {
        clearTimer(persistence.saveTimer);
        if (recoveryBlocked(false))
            return;
        saveStatus(msg('errors.saving'));
        persistence.saveTimer = setTimer(() => saveProject(), 500);
    }
    async function saveProject(show = false) {
        clearTimer(persistence.saveTimer);
        if (recoveryBlocked(show))
            return;
        try {
            if (show && (sources.videoFile || sources.audioFile || pendingMediaWrite))
                persistMedia();
            let saving, videoFile, audioFile, files;
            const current = () => saving === persistence.pendingSave &&
                videoFile === sources.videoFile && audioFile === sources.audioFile;
            do {
                saving = persistence.pendingSave;
                ({ videoFile, audioFile } = sources);
                try {
                    await saving;
                    if (recoveryBlocked(show)) return;
                    if (current()) files = await identifyMedia(videoFile, audioFile);
                } catch (error) {
                    // The queue can recover from a failed write with a newer selection.
                    if (current()) throw error;
                }
                if (recoveryBlocked(show))
                    return;
            } while (!current());
            const project = getProject(), settings = JSON.stringify(project);
            const local = withLocalMedia(project, files);
            writeSettings('moment-state-v1', local === project ? settings : JSON.stringify(local));
            // Remember the exact successful write, not a later in-memory edit.
            rememberSave(settings, videoFile, audioFile);
            // Keep metadata autosave, but never repopulate invalidated media implicitly.
            if (store.hasStoredMedia?.(sources.videoFile, sources.audioFile) === false) {
                saveStatus(msg('errors.checkStorage'), false);
                if (show)
                    toast(msg('errors.checkStorage'));
                return;
            }
            saveStatus(msg('errors.saved'));
            if (show)
                toast(msg('errors.savedNotice'));
        }
        catch (e) {
            if (recoveryBlocked(show))
                return;
            saveStatus(msg('errors.checkStorage'), false);
            if (show)
                toast(msg('errors.storageBlocked'));
        }
    }
    function persistMedia() {
        if (recoveryBlocked(false))
            return;
        // A requested deletion still needs a retry when no files remain attached.
        pendingMediaWrite = true;
        const saving = persistence.pendingSave = store.setMedia(sources.videoFile, sources.audioFile);
        saving.then(() => {
            if (persistence.pendingSave === saving) pendingMediaWrite = false;
        }, () => {
            if (persistence.pendingSave === saving && !recoveryBlocked(false))
                saveStatus(msg('errors.mediaSave'), false);
        });
    }
    async function restore() {
        persistence.restorePhase = 'restoring';
        persistence.restoreMessage = msg('errors.restoring');
        persistence.recoveryValid = false;
        mediaReference = null;
        clearTimer(persistence.saveTimer);
        let recovered = null, cause = msg('errors.restoreFailed');
        try {
            const raw = readSettings('moment-state-v1');
            if (raw !== null) {
                cause = msg('errors.settingsRead');
                const saved = JSON.parse(raw);
                if (!saved || typeof saved !== 'object' || Array.isArray(saved) || !Array.isArray(saved.clips) || !saved.clips.length)
                    throw new Error('Invalid saved project');
                mediaReference = takeLocalMedia(saved);
                recovered = readProjectDocument({
                    format: 'moment-project',
                    formatVersion: 1,
                    project: { ...saved, schemaVersion: saved.schemaVersion ?? 1 } });
                replaceProject(recovered);
                await sources.restore(getProject(), key => store.get(key), message => { cause = message; }, mediaReference);
            }
            rememberSave(JSON.stringify(getProject()), sources.videoFile, sources.audioFile);
            persistence.restorePhase = 'ready';
            saveStatus(raw === null ? msg('errors.saveInBrowser') : msg('errors.projectRestored'));
        }
        catch (e) {
            replaceProject(recovered || createDemoProject());
            persistence.restorePhase = 'failed';
            persistence.recoveryValid = !!recovered;
            persistence.restoreMessage = msg(persistence.recoveryValid ? 'errors.restoreWithBackup' : 'errors.restoreWithoutBackup', {cause});
            persistence.recoveryBaseline = JSON.stringify(getProject());
            clearTimer(persistence.saveTimer);
            pause();
            recoveryBlocked();
        }
    }
    return persistence;
}
