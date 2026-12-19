import { message as msg } from './i18n.mjs';
import { LocalizedError } from './core/validation.mjs';
import { validateProject } from './core/project.mjs';
import { retimeOutputLayers } from './effects.mjs';

// Owns guarded video/audio imports and recording hand-off. Project replacement and
// persistence remain explicit app callbacks so no partial media state is committed.
export function createMediaLoader(app, {
    createObjectURL = file => URL.createObjectURL(file),
    revokeObjectURL = url => URL.revokeObjectURL(url),
    createAudio = () => new Audio(),
} = {}) {
    function releaseURL(url) {
        if (!url) return;
        try { revokeObjectURL(url); } catch { /* Cleanup must not interrupt adoption or retry. */ }
    }

    async function restoreVideo(previousURL, thumbnail) {
        const rejectedURL = app.sources.sourceURL;
        if (previousURL === rejectedURL) return; // Allocation failed before touching the player.
        app.sources.sourceURL = previousURL;
        app.sources.thumbnail = thumbnail;
        try {
            if (previousURL) {
                await app.sources.waitForMedia(app.video, 'loadeddata', msg('errors.videoFormat'), previousURL);
                app.video.playbackRate = app.state.speed;
                app.video.currentTime = app.locate(app.current).source;
            } else {
                app.video.removeAttribute('src');
                app.video.load();
            }
        } catch { /* Keep the original rejected-import diagnostic. */ }
        releaseURL(rejectedURL);
    }

    async function loadVideo(file) {
        if (app.recoveryBlocked())
            return;
        if (app.loadingMedia || app.exporting || app.transcribing || app.audioRecording.requesting || app.audioRecording.current) {
            app.toast(msg('errors.busy'));
            return;
        }
        if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
            app.toast(msg('errors.chooseVideo'));
            return;
        }
        if (file.size > 500 * 1024 * 1024) {
            app.toast(msg('errors.videoBytes'));
            return;
        }
        app.loadingMedia = true;
        app.pause();
        const previousURL = app.sources.sourceURL, oldThumbnail = app.sources.thumbnail;
        let adopted = false;
        app.toast(msg('errors.loadingVideo'));
        try {
            // Keep the working URL until the replacement and its project both validate.
            await app.sources.setVideoFile(file, { retainPrevious: true });
            if (app.recoveryBlocked())
                return;
            const previousOutput = app.duration() / app.state.speed;
            const next = {
                ...app.initial(),
                ...app.visualSettings(),
                kind: 'video',
                name: file.name.replace(/\.[^.]+$/, ''),
                fileName: file.name,
                duration: app.video.duration,
                clips: [{ start: 0, end: app.video.duration }],
                captions: []
            };
            retimeOutputLayers(next, previousOutput, next.duration);
            validateProject(next);
            app.sources.videoFile = file;
            app.state = next;
            app.current = 0;
            app.selected = 0;
            adopted = true;
            releaseURL(previousURL);
            app.sources.audioFile = null;
            app.audio.pause();
            app.audio.removeAttribute('src');
            // The validated replacement no longer needs the old added-audio resource.
            try { app.audio.load(); } catch { /* Keep committed replacement cleanup independent. */ }
            releaseURL(app.sources.audioURL);
            app.sources.audioURL = '';
            app.history = [];
            app.future = [];
            app.inputHistory.reset();
            app.persistMedia();
            try {
                app.changed();
                app.renderPanel();
                app.resizePreview();
                app.toast(msg('errors.videoLoaded'));
            } catch {
                // The validated video is already adopted. View failure must not
                // restore old media underneath the new metadata and saved files.
                try { app.scheduleSave(); } catch { /* Keep the accepted source and project together. */ }
                try { app.toast(msg('shell.changeAppliedViewFailed')); } catch { /* Preserve the committed outcome. */ }
            }
        }
        catch (e) {
            app.toast(e.code === 'INVALID_ARGUMENT' && e.path === 'project.duration'
                ? msg('errors.videoDurationLimit') : e.messageKey ? e : e.message);
        }
        finally {
            if (!adopted) await restoreVideo(previousURL, oldThumbnail);
            app.loadingMedia = false;
            app.query('#videoInput').value = '';
        }
    }

    async function loadAudio(file, recording = null) {
        if (app.recoveryBlocked())
            return;
        if (app.loadingMedia || app.exporting || app.transcribing || app.audioRecording.requesting || (app.audioRecording.current && app.audioRecording.current !== recording))
            return;
        if (file.size > 100 * 1024 * 1024) {
            app.toast(msg('errors.audioBytes'));
            return;
        }
        app.loadingMedia = true;
        let nextURL, probe, previousURL, attached = false, adopted = false;
        const attach = async url => {
            app.audio.src = url;
            // Native media events are queued after src assignment. A ready
            // element needs no second event; otherwise wait for decoded data.
            if (app.audio.readyState < 2 || (app.audio.currentSrc !== undefined && app.audio.currentSrc !== url))
                await app.sources.waitForMedia(app.audio, 'loadeddata', msg('errors.audioFormat'));
            if (!(app.audio.duration > 0) || app.audio.error)
                throw new LocalizedError(msg('errors.audioFormat'));
        };
        try {
            nextURL = createObjectURL(file);
            probe = createAudio();
            await app.sources.waitForMedia(probe, 'loadedmetadata', msg('errors.audioFormat'), nextURL);
            if (app.recoveryBlocked() || (recording && app.audioRecording.current !== recording))
                return;
            // Match normal restore without rejecting indefinite-duration recordings.
            if (!(probe.duration > 0))
                throw new LocalizedError(msg('errors.audioFormat'));
            app.pause();
            // Removed audio may leave a retired URL string, not a source we still own.
            previousURL = app.sources.audioFile ? app.sources.audioURL : '';
            attached = true;
            await attach(nextURL);
            if (app.recoveryBlocked() || (recording && app.audioRecording.current !== recording))
                return;
            // Probe readiness belongs to another element. Adopt only after the
            // actual playback source is ready, retaining the old URL for rollback.
            app.sources.audioURL = nextURL;
            app.sources.audioFile = file;
            app.state.audioName = file.name;
            app.state.audioOffset = 0;
            adopted = true;
            releaseURL(previousURL);
            app.persistMedia();
            app.changed();
            // Added audio does not change these controls or own their input drafts.
            if (!['text', 'effects', 'templates', 'settings'].includes(app.panel))
                app.renderPanel();
            app.toast(msg('errors.audioLoaded'));
        }
        catch (e) {
            app.toast(e.messageKey ? e : e.message);
        }
        finally {
            if (!adopted) {
                if (attached) {
                    try {
                        if (previousURL) {
                            await attach(previousURL);
                            // A seek or Undo during attachment owns the latest offset.
                            app.audio.playbackRate = app.state.speed;
                            app.playback.syncAudio(true);
                        }
                        else {
                            app.audio.removeAttribute('src');
                            app.audio.load();
                            app.audio.playbackRate = app.state.speed;
                        }
                    } catch { /* Preserve the original import failure and old registry. */ }
                }
                releaseURL(nextURL);
            }
            app.loadingMedia = false;
            try { probe?.removeAttribute('src'); } catch { /* Detached probe cleanup. */ }
            try { probe?.load(); } catch { /* Keep the import result and retry available. */ }
            app.query('#audioInput').value = '';
        }
    }

    async function toggleRecording() {
        if (app.recoveryBlocked())
            return;
        const recording = app.audioRecording;
        if (recording.current?.state === 'recording') {
            recording.stop();
            return;
        }
        if (recording.current || app.loadingMedia || app.exporting || app.transcribing || recording.requesting)
            return;
        const project = app.state;
        await recording.start(() => app.persistence.restorePhase === 'ready' && app.state === project && app.panel === 'audio' && !app.loadingMedia && !app.exporting && !app.transcribing);
    }

    return { loadVideo, loadAudio, toggleRecording };
}
