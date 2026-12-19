import { LocalizedError } from './core/validation.mjs';
import { message as msg } from './i18n.mjs';
import { matchesMedia } from './media-identity.mjs';

// An audio-only container can fire loadeddata on a video element with a valid duration.
export function missingVideoTrack(video) {
    return video.videoWidth === 0 && video.videoHeight === 0;
}

export function createMediaSources({ video, audio }, {
    createURL = file => URL.createObjectURL(file),
    revokeURL = url => URL.revokeObjectURL(url),
    createCanvas = () => document.createElement('canvas'),
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = timer => clearTimeout(timer),
} = {}) {
    const sources = {
        videoFile: null, audioFile: null, sourceURL: '', audioURL: '', thumbnail: '',
        waitForMedia, setVideoFile, restore, reset,
    };
    function waitForMedia(element, event, message, sourceURL) {
        return new Promise((resolve, reject) => {
            const expected = sourceURL ?? element.src;
            const cleanup = () => {
                clearTimer(timer);
                element.removeEventListener(event, loaded);
                element.removeEventListener('error', failed);
            };
            const loaded = () => {
                // A late notification can still describe the previous source.
                // Keep the listener until this URL has the requested data.
                if (element.error) return failed();
                if (expected && element.currentSrc !== undefined && element.currentSrc !== expected) return;
                if (event === 'loadeddata' && element.readyState < 2) return;
                cleanup();
                resolve();
            }, failed = () => {
                cleanup();
                reject(new LocalizedError(message));
            };
            const timer = setTimer(() => {
                cleanup();
                reject(new LocalizedError(msg('errors.fileTimeout')));
            }, 20000);
            // Register before assignment so even an immediate event is observed.
            // A rejected assignment must settle this waiter and remove its timeout.
            try {
                element.addEventListener(event, loaded);
                element.addEventListener('error', failed, { once: true });
                if (sourceURL !== undefined) element.src = sourceURL;
            } catch { failed(); }
        });
    }
    async function setVideoFile(file, { retainPrevious = false } = {}) {
        const url = createURL(file);
        if (sources.sourceURL && !retainPrevious)
            revokeURL(sources.sourceURL);
        sources.sourceURL = url;
        await waitForMedia(video, 'loadeddata', msg('errors.videoFormat'), sources.sourceURL);
        if (!Number.isFinite(video.duration) || video.duration <= 0)
            throw new LocalizedError(msg('errors.videoDurationRead'));
        if (missingVideoTrack(video))
            throw new LocalizedError(msg('errors.videoTrackMissing'));
        const thumb = createCanvas();
        const width = video.videoWidth, height = video.videoHeight;
        const scale = Math.min(320 / width, 180 / height);
        const sized = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 &&
            Number.isFinite(scale) && scale > 0;
        thumb.width = sized ? Math.max(1, Math.round(width * scale)) : 320;
        thumb.height = sized ? Math.max(1, Math.round(height * scale)) : 180;
        thumb.getContext('2d').drawImage(video, 0, 0, thumb.width, thumb.height);
        sources.thumbnail = thumb.toDataURL('image/jpeg', .7);
    }

    async function restore(project, readMedia, stage, expected = null) {
        stage(msg('errors.storedMedia'));
        const [videoFile, audioFile] = await Promise.all([readMedia('video'), readMedia('audio')]);
        if (project.kind === 'video') {
            stage(msg('errors.storedVideoMissing'));
            if (!videoFile)
                throw new Error('Missing video');
        }
        if (project.audioName && !audioFile) {
            stage(msg('errors.storedAudioMissing'));
            throw new Error('Missing audio');
        }
        // Media and settings use separate stores; a partial save can leave different projects.
        if ((project.kind === 'video' ? videoFile.name !== project.fileName : videoFile) ||
            (project.audioName ? audioFile.name !== project.audioName : audioFile)) {
            stage(msg('errors.storedMediaMismatch'));
            throw new Error('Stored media does not match saved settings');
        }
        if (!await matchesMedia(expected, videoFile, audioFile)) {
            stage(msg('errors.storedMediaMismatch'));
            throw new Error('Stored media content changed');
        }
        try {
            await attachStoredMedia(project, videoFile, audioFile, stage);
            sources.videoFile = videoFile ?? null;
            sources.audioFile = audioFile ?? null;
        } catch (error) {
            // A failed second attachment must also retire the first source and thumbnail.
            reset();
            throw error;
        }
    }
    async function attachStoredMedia(project, videoFile, audioFile, stage) {
        if (project.kind === 'video') {
            stage(msg('errors.storedVideoOpen'));
            await sources.setVideoFile(videoFile);
            // Imported metadata can differ; every authored cut still needs actual source media.
            if (project.clips.some(clip => clip.end > video.duration)) {
                stage(msg('errors.storedMediaMismatch'));
                throw new Error('Stored video duration does not match saved settings');
            }
        }
        if (audioFile) {
            const message = msg('errors.storedAudioOpen');
            stage(message);
            sources.audioURL = createURL(audioFile);
            await sources.waitForMedia(audio, 'loadeddata', message, sources.audioURL);
            if (!(audio.duration > 0))
                throw new Error('Invalid audio duration');
        }
    }
    function reset() {
        const urls = [sources.sourceURL, sources.audioURL];
        sources.videoFile = null;
        sources.audioFile = null;
        sources.thumbnail = '';
        sources.sourceURL = '';
        sources.audioURL = '';
        for (const element of [video, audio]) {
            // Removing src alone does not reset the retired native media resource.
            try { element.removeAttribute('src'); element.load?.(); } catch { /* Continue with the other source. */ }
        }
        for (const url of urls) {
            if (!url) continue;
            try { revokeURL(url); } catch { /* Keep cleanup independent of the restore result. */ }
        }
    }
    return sources;
}
