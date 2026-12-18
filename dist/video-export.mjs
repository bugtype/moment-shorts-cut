import { outputDimensions } from './core/aspect-ratio.mjs';

// Owns export generations and native resources; preparation, playback and UI stay in the app.
export function createVideoExport({ createCanvas, createRecorder, onRelease }) {
    let request = 0, canvas = null, context = null, recorder = null, pausedCapture = null;
    let releaseContextListener = null, ownedTracks = [];
    let renderOptions = Object.freeze({ includeCaptions: true, includeAudio: true });
    const owns = token => token === request;

    function begin({ includeCaptions = true, includeAudio = true } = {}) {
        renderOptions = Object.freeze({ includeCaptions: includeCaptions !== false, includeAudio: includeAudio !== false });
        return ++request;
    }

    function createSurface(ratio, quality) {
        const { width, height } = outputDimensions(ratio, quality);
        canvas = createCanvas();
        canvas.width = width;
        canvas.height = height;
        context = canvas.getContext('2d');
        if (!context || context.isContextLost?.()) throw new Error('Video rendering context unavailable');
    }

    function capture(token, type, quality, audioStream, { onError, onStop }) {
        // Seeking may yield after allocation; verify the surface before acquiring tracks.
        if (!context || context.isContextLost?.()) throw new Error('Video rendering context unavailable');
        const stream = canvas.captureStream(30);
        ownedTracks = [...stream.getTracks()];
        if (renderOptions.includeAudio) {
            for (const track of audioStream.getAudioTracks()) {
                // The clone belongs to this export even if adding it to the stream fails.
                const clone = track.clone();
                ownedTracks.push(clone);
                stream.addTrack(clone);
            }
        }
        const chunks = [], active = recorder = createRecorder(stream, {
            mimeType: type.mime,
            videoBitsPerSecond: quality === 1080 ? 8000000 : 4500000,
            audioBitsPerSecond: 128000,
        });
        releaseContextListener?.();
        const surface = canvas;
        const lost = () => {
            // Recording can silently stop receiving frames, including during a cut hold.
            if (owns(token) && recorder === active && ['recording', 'paused'].includes(active.state))
                onError();
        };
        releaseContextListener = () => surface.removeEventListener?.('contextlost', lost);
        surface.addEventListener?.('contextlost', lost);
        active.ondataavailable = event => {
            if (owns(token) && event.data.size)
                chunks.push(event.data);
        };
        active.onerror = () => {
            if (owns(token))
                onError();
        };
        active.onstop = () => {
            if (owns(token))
                onStop(new Blob(chunks, { type: active.mimeType }));
        };
        return active;
    }

    // Only a pause owned by this export may be resumed after an asynchronous cut.
    function pauseCapture(token) {
        if (!owns(token) || !recorder || recorder.state === 'inactive') return false;
        if (pausedCapture === recorder && recorder.state === 'paused') return true;
        if (recorder.state !== 'recording') return false;
        const active = recorder;
        active.pause();
        if (!owns(token) || recorder !== active) return false;
        pausedCapture = active;
        return true;
    }

    function resumeCapture(token) {
        if (!owns(token) || !recorder || pausedCapture !== recorder || recorder.state !== 'paused') return false;
        const active = recorder;
        active.resume();
        if (!owns(token) || recorder !== active) return false;
        pausedCapture = null;
        return true;
    }

    function release(token) {
        if (!owns(token))
            return;
        const active = recorder, tracks = ownedTracks, detach = releaseContextListener;
        ++request;
        renderOptions = Object.freeze({ includeCaptions: true, includeAudio: true });
        releaseContextListener = null;
        ownedTracks = [];
        recorder = null;
        pausedCapture = null;
        context = null;
        canvas = null;
        // Retire this generation before notifying the app, which may start another.
        if (active) active.ondataavailable = active.onerror = active.onstop = null;
        try { detach?.(); } catch { /* Late listeners are already invalidated. */ }
        for (const track of tracks) {
            try { track.stop(); } catch { /* Attempt every owned track independently. */ }
        }
        onRelease();
    }

    return {
        begin,
        owns,
        createSurface,
        capture,
        pauseCapture,
        resumeCapture,
        release,
        get renderOptions() { return renderOptions; },
        get request() { return request; },
        get recorder() { return recorder; },
        get canvas() { return canvas; },
        get context() { return context; },
    };
}
