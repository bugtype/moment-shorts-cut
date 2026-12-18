import {message, setAttr} from './i18n.mjs';
import { icon } from './ui-format.mjs';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Owns the preview clock, media-element synchronization, audio graph and canvas painting.
// Project state and UI actions stay in the app through the `app` accessors.
export function createPlayback(app, {
    requestFrame = callback => requestAnimationFrame(callback),
    cancelFrame = id => cancelAnimationFrame(id),
    createAudioContext = () => new AudioContext(),
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = timer => clearTimeout(timer),
    clock = () => performance.now(),
} = {}) {
    let audioCtx, videoNode, audioNode, videoGain, audioGain, monitorGain, destination;
    let audioGraphReady = false;
    let audioPlayRequest = 0;
    let loopPreview = false, pendingRestart = null;
    const canLoop = owner => loopPreview && app.editorReady && !app.exporting && !app.loadingMedia &&
        !app.transcribing && !app.document.hidden && !app.modal.open && app.mediaReady() &&
        !app.audioRecording.requesting && !app.audioRecording.current && (!owner ||
            (app.state === owner.project && app.sources.videoFile === owner.video && app.sources.audioFile === owner.audio &&
             app.state.speed === owner.speed && JSON.stringify(app.state.clips) === owner.clips));
    function setLoopPreview(value) {
        loopPreview = !!value;
        if (!loopPreview && pendingRestart) pause();
    }

    function paint(target, width, height, options) {
        const state = app.state, current = app.current;
        const pos = app.locate(current), clip = state.clips[pos.index];
        app.composition.draw(target, width, height, state, {
            source: state.kind === 'demo' ? (app.sampleRaster || app.sample) : app.video,
            sw: state.kind === 'demo' ? 540 : app.video.videoWidth,
            sh: state.kind === 'demo' ? 960 : app.video.videoHeight,
            ready: state.kind === 'demo' ? app.sample.complete && !!app.sampleRaster : app.mediaReady() && app.video.readyState >= 2,
            sourceTime: pos.source,
            timelineTime: current,
            time: current / state.speed,
            total: app.duration() / state.speed,
            elapsed: (pos.source - clip.start) / state.speed,
            remaining: (clip.end - pos.source) / state.speed,
            progress: (pos.source - clip.start) / (clip.end - clip.start)
        }, options);
    }

    function draw() {
        if (app.exporting && app.videoExport.context) {
            const context = app.videoExport.context;
            // Loss can precede its event; drawing to a lost context may silently do nothing.
            if (context.isContextLost?.()) throw new Error('Video rendering context lost');
            paint(context, app.videoExport.canvas.width, app.videoExport.canvas.height, app.videoExport.renderOptions);
            if (context.isContextLost?.()) throw new Error('Video rendering context lost');
            // Copy the complete alpha-capable frame, not a layer over the last preview.
            if (app.state.design.background.length === 9) app.ctx.clearRect(0, 0, app.canvas.width, app.canvas.height);
            app.ctx.drawImage(app.videoExport.canvas, 0, 0, app.canvas.width, app.canvas.height);
        }
        else
            paint(app.ctx, app.canvas.width, app.canvas.height);
    }

    function requestDraw() {
        if (app.playing || app.paintHandle)
            return;
        app.paintHandle = requestFrame(() => {
            app.paintHandle = 0;
            app.draw();
        });
    }

    async function ensureAudio() {
        // Cold silent demos need no graph; partial setup and exports still do.
        if (!audioGraphReady && (audioCtx || app.state.kind !== 'demo' || app.sources.audioFile || app.exporting)) {
            // Retry only unfinished setup: a media element cannot acquire a second source node.
            audioCtx ||= createAudioContext();
            destination ||= audioCtx.createMediaStreamDestination();
            videoNode ||= audioCtx.createMediaElementSource(app.video);
            audioNode ||= audioCtx.createMediaElementSource(app.audio);
            videoGain ||= audioCtx.createGain();
            audioGain ||= audioCtx.createGain();
            monitorGain ||= audioCtx.createGain();
            // Set the mix and speaker mute before exposing any newly connected audio path.
            applyVolumes(app.muted);
            videoNode.connect(videoGain);
            audioNode.connect(audioGain);
            videoGain.connect(monitorGain);
            audioGain.connect(monitorGain);
            monitorGain.connect(audioCtx.destination);
            videoGain.connect(destination);
            audioGain.connect(destination);
            audioGraphReady = true;
        }
        applyVolumes(app.muted);
        await audioCtx?.resume();
        app.renderInspector();
    }

    function applyVolumes(muted) {
        if (videoGain) videoGain.gain.value = app.state.volume;
        if (audioGain) audioGain.gain.value = app.state.audioVolume;
        if (monitorGain) monitorGain.gain.value = muted ? 0 : 1;
    }

    function syncAudio(force = false) {
        if (!app.mediaReady() || !app.sources.audioFile)
            return;
        const t = app.current - app.state.audioOffset;
        if (t >= 0 && t < app.audio.duration) {
            if (force || Math.abs(app.audio.currentTime - t) > .25)
                app.audio.currentTime = t;
            if (app.playing && app.audio.paused) {
                const request = app.playRequest, audioRequest = ++audioPlayRequest;
                app.audio.play().catch(() => {
                    if (request !== app.playRequest || audioRequest !== audioPlayRequest ||
                        (app.exporting && !app.videoExport.renderOptions.includeAudio))
                        return;
                    stopAndReportPlaybackError();
                });
            }
        }
        else
            pauseAudio();
    }

    function pauseAudio() {
        // Seeking and offset waits can intentionally reject a pending native play.
        ++audioPlayRequest;
        app.audio.pause();
    }

    function seekTo(t, automatic = false) {
        if (pendingRestart && !automatic) pause();
        app.current = clamp(t, 0, app.duration());
        const pos = app.locate(app.current);
        if (app.mediaReady() && app.state.kind === 'video' && Number.isFinite(app.video.duration))
            app.video.currentTime = Math.min(app.video.duration - .001, pos.source);
        syncAudio(true);
        app.updateTime();
        app.updateLayerGuide();
        app.draw();
        if (app.panel === 'text' && !automatic)
            app.renderPanel();
    }

    function stopAndReportPlaybackError() {
        if (app.exporting)
            app.stopExport(true);
        else
            pause();
        app.toast(message('shell.playError'));
    }

    function stopForAudioError() {
        if (!app.sources.audioFile || !app.audio.error ||
            (app.exporting && !app.videoExport.renderOptions.includeAudio))
            return false;
        const end = app.exporting || app.cardPlaybackEnd == null ? app.duration() :
            Math.min(app.duration(), app.cardPlaybackEnd * app.state.speed);
        // A known failure with unavailable duration has no trustworthy natural tail.
        const length = app.audio.duration > 0 ? app.audio.duration : Infinity;
        if (!(Math.max(app.current, app.state.audioOffset) < Math.min(end, app.state.audioOffset + length)))
            return false;
        stopAndReportPlaybackError();
        return true;
    }

    async function play(automatic = null) {
        if (app.loadingMedia || app.mediaBlocked() || app.playing)
            return;
        if (!automatic) pendingRestart = null; // A manual Play now owns its own async request.
        const request = ++app.playRequest;
        const owns = () => request === app.playRequest && (!automatic || (pendingRestart === automatic && canLoop(automatic)));
        const stale = () => { if (automatic && request === app.playRequest) pause(); };
        try {
            if (!owns()) { stale(); return; }
            // A card range keeps its explicit start; only full playback uses the end tolerance.
            if (app.current >= app.duration() - (app.cardPlaybackEnd == null ? .03 : 0)) seekTo(0, !!automatic);
            if (stopForVideoError() || stopForAudioError()) return;
            await app.ensureAudio();
            if (!owns()) { stale(); return; }
            if (app.mediaBlocked()) {
                if (app.exporting) app.stopExport(true);
                else pause();
                return;
            }
            if (stopForVideoError()) return;
            if (app.state.kind === 'video') {
                const pos = app.locate(app.current);
                if (Math.abs(app.video.currentTime - pos.source) > .08 || (automatic && app.video.seeking))
                    await app.seekVideo(pos.source);
                if (!owns()) { stale(); return; }
                if (app.mediaBlocked()) {
                    if (app.exporting) app.stopExport(true);
                    else pause();
                    return;
                }
                if (stopForVideoError()) return;
                app.video.playbackRate = app.state.speed;
                await app.video.play();
            }
            if (!owns()) { stale(); return; }
            if (app.mediaBlocked()) {
                if (app.exporting) app.stopExport(true);
                else pause();
                return;
            }
            if (stopForVideoError() || stopForAudioError()) return;
            app.playing = true;
            app.lastTick = clock();
            app.lastDrawTime = -Infinity;
            syncAudio(true);
            app.query('#playButton').innerHTML = icon('pause');
            setAttr(app.query('#playButton'), 'aria-label', 'shell.pause');
            if (app.frameHandle)
                cancelFrame(app.frameHandle);
            app.frameHandle = requestFrame(tick);
            pendingRestart = null;
        }
        catch {
            if (!owns()) { stale(); return; }
            // A synchronous failure can happen after native playback starts but
            // before the frame loop is scheduled. Stop both elements for a clean retry.
            stopAndReportPlaybackError();
        }
    }

    function pause() {
        pendingRestart = null;
        ++app.playRequest;
        app.playing = false;
        app.cardPlaybackEnd = null;
        if (app.frameHandle)
            cancelFrame(app.frameHandle);
        app.frameHandle = 0;
        app.video.pause();
        pauseAudio();
        app.query('#playButton').innerHTML = icon('play');
        setAttr(app.query('#playButton'), 'aria-label', 'shell.play');
    }

    function handleVideoError() {
        if (app.playing) stopForVideoError();
    }

    function stopForVideoError() {
        if (app.state.kind !== 'video' || !app.video.error)
            return false;
        stopAndReportPlaybackError();
        return true;
    }

    async function advanceExportCut(sourceTime) {
        const exportRequest = app.videoExport.request, playRequest = app.playRequest;
        const project = app.state, recorder = app.videoExport.recorder;
        const owns = () => app.exporting && app.playing && app.state === project &&
            app.playRequest === playRequest && app.videoExport.request === exportRequest &&
            app.videoExport.recorder === recorder;
        try {
            if (!app.videoExport.pauseCapture(exportRequest)) throw new Error('Export capture unavailable');
            app.video.pause();
            pauseAudio();
            app.updateTime(false);
            await app.seekVideo(sourceTime);
            if (!owns()) return;
            if (!app.mediaReady()) throw new Error('Export media unavailable');
            if (stopForVideoError() || stopForAudioError()) return;
            await app.video.play();
            if (!owns()) return;
            if (!app.mediaReady()) throw new Error('Export media unavailable');
            if (stopForVideoError() || stopForAudioError()) return;
            // Resume collection only after the new clip's first frame replaces
            // the previous frame. Preview cuts retain their existing fast path.
            app.draw();
            if (!owns()) return;
            syncAudio(true);
            if (!app.videoExport.resumeCapture(exportRequest)) throw new Error('Export capture unavailable');
            if (!owns()) return;
            app.lastTick = clock();
            app.lastDrawTime = app.lastTick;
            app.frameHandle = requestFrame(tick);
        }
        catch {
            if (owns()) stopAndReportPlaybackError();
        }
    }

    function tick(now) {
        app.frameHandle = 0;
        if (!app.playing)
            return;
        const request = app.playRequest, state = app.state, exporting = app.exporting,
            exportRequest = app.videoExport?.request, recorder = app.videoExport?.recorder;
        const owns = () => request === app.playRequest && state === app.state && exporting === app.exporting &&
            (!exporting || (exportRequest === app.videoExport?.request && recorder === app.videoExport?.recorder));
        // A failed seek, audio sync, paint or frame request must not strand a
        // recorder. A synchronous cancellation or replacement owns its own loop.
        try { advanceFrame(now, state, owns); }
        catch {
            if (owns()) stopAndReportPlaybackError();
        }
    }

    function advanceFrame(now, state, owns) {
        // Check remaining pre-speed overlap before a delayed frame can skip short audio.
        if (stopForAudioError()) return;
        if (!app.mediaReady()) { app.pause(); if (app.exporting) app.stopExport(true); return; }
        const old = app.locate(app.current);
        if (state.kind === 'video') {
            if (!app.video.seeking) {
                const clip = state.clips[old.index];
                const boundary = old.offset + (clip.end - clip.start);
                app.current = clamp(old.offset + (app.video.currentTime - clip.start), old.offset, boundary);
                // Do not discard an authored tail before the observed source reaches its end.
                if (app.video.currentTime >= clip.end || app.video.ended) {
                    if (old.index + 1 < state.clips.length) {
                        app.current = boundary;
                        if (app.exporting) {
                            // No further playback frame runs until this owned seek
                            // and native play settle; cancellation invalidates both.
                            void advanceExportCut(state.clips[old.index + 1].start);
                            return;
                        }
                        app.video.currentTime = state.clips[old.index + 1].start;
                        const request = app.playRequest;
                        app.video.play().catch(() => {
                            // A cancelled cut must not stop a newer preview or export.
                            if (request !== app.playRequest)
                                return;
                            stopAndReportPlaybackError();
                        });
                    }
                    else
                        app.current = app.duration();
                }
            }
        }
        else
            app.current = Math.min(app.duration(), app.current + (now - app.lastTick) / 1000 * state.speed);
        app.lastTick = now;
        if (state.kind === 'video' && (app.video.seeking || app.video.readyState < 3))
            pauseAudio();
        else
            syncAudio();
        app.updateTime(false);
        if (!owns()) return;
        const frameInterval = 1000 / 30, elapsed = now - app.lastDrawTime;
        if ((state.kind === 'demo' || !app.video.seeking) && (elapsed >= frameInterval - .1 || app.current >= app.duration())) {
            app.draw();
            if (!owns()) return;
            // Keep the cadence's remainder instead of losing it on every display refresh.
            app.lastDrawTime = Number.isFinite(app.lastDrawTime) ? app.lastDrawTime + Math.floor((elapsed + .1) / frameInterval) * frameInterval : now;
        }
        if (app.cardPlaybackEnd != null && app.current / state.speed >= app.cardPlaybackEnd) {
            pause();
            app.updateTime();
            return;
        }
        if (app.current >= app.duration()) {
            const repeat = canLoop();
            pause();
            app.updateTime();
            if (app.exporting) app.stopExport(false);
            else if (repeat) {
                pendingRestart = { project: app.state, video: app.sources.videoFile, audio: app.sources.audioFile,
                    speed: app.state.speed, clips: JSON.stringify(app.state.clips) };
                // play catches seek/audio failures; every continuation rechecks this owner.
                void play(pendingRestart);
            }
        }
        else
            app.frameHandle = requestFrame(tick);
    }

    function seekVideo(time) {
        return new Promise((resolve, reject) => {
            const timeout = setTimer(() => {
                app.video.removeEventListener('seeked', done);
                reject(Object.assign(new Error(), message('shell.seekTimeout')));
            }, 10000);
            function done() {
                clearTimer(timeout);
                app.video.removeEventListener('seeked', done);
                resolve();
            }
            try {
                if (Math.abs(app.video.currentTime - time) < .001 && app.video.readyState >= 2 && !app.video.seeking) {
                    clearTimer(timeout);
                    resolve();
                    return;
                }
                app.video.addEventListener('seeked', done, { once: true });
                app.video.currentTime = clamp(time, 0, Math.max(0, app.video.duration - .001));
            }
            catch (error) {
                // A rejected setup no longer owns a useful listener or timeout.
                try { clearTimer(timeout); } catch { /* Keep the original setup error. */ }
                try { app.video.removeEventListener('seeked', done); } catch { /* Independent best-effort cleanup. */ }
                reject(error);
            }
        });
    }

    function resizePreview() {
        const state = app.state;
        const [w, h] = state.ratio.split(':').map(Number);
        const width = w / h >= 1 ? 960 : 540;
        if (app.canvas.width !== width)
            app.canvas.width = width;
        // Retain one unconditional reset of the bitmap and drawing context.
        app.canvas.height = Math.round(app.canvas.width * h / w);
        const wrap = app.query('#canvasWrap'), stage = app.query('#stage');
        wrap.style.aspectRatio = `${w}/${h}`;
        const maxH = stage.clientHeight - 53, maxW = stage.clientWidth - 50;
        // Forcing a minimum height on a narrow stage adds letterboxing inside
        // the canvas and shifts pointer coordinates for text edits.
        const fitted = Math.min(maxH, maxW * h / w, 570);
        wrap.style.height = `${fitted > 0 ? fitted : 100}px`;
        wrap.style.width = 'auto';
        draw();
        // A ratio change moves the preview edge the open sheet sits below.
        app.syncPanelSheet?.();
    }

    return {
        paint, draw, requestDraw, ensureAudio, applyVolumes, syncAudio, seekTo,
        play, pause, handleVideoError, tick, seekVideo, resizePreview,
        get destination() { return destination; },
        get loopPreview() { return loopPreview; }, setLoopPreview,
    };
}
