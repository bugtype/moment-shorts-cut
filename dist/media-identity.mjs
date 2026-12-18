// Local consistency check, never part of a portable project. v1 hashes ordered
// SHA-256 chunk digests so a 500 MiB video never needs a 500 MiB ArrayBuffer.
const CHUNK_BYTES = 4 * 1024 * 1024;
const identities = new WeakMap();
const key = '__momentLocalMediaV1';

async function fingerprint(file, signal) {
    const chunks = new Uint8Array(32 * Math.ceil(file.size / CHUNK_BYTES));
    for (let offset = 0, index = 0; offset < file.size; offset += CHUNK_BYTES, index += 32) {
        signal?.throwIfAborted();
        const bytes = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
        signal?.throwIfAborted();
        chunks.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), index);
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', chunks));
    return file.size + ':' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function identify(file, signal) {
    if (!file || !globalThis.crypto?.subtle || !(file instanceof Blob)) return null;
    // A cancelled relink must not reject an unrelated shared save.
    if (signal) return fingerprint(file, signal);
    // File contents are immutable. Share in-flight reads and retry transient errors.
    if (!identities.has(file)) identities.set(file, fingerprint(file).catch(error => {
        identities.delete(file);
        throw error;
    }));
    return identities.get(file);
}

export async function identifyMedia(videoFile, audioFile, signal) {
    const [video, audio] = await Promise.all([identify(videoFile, signal), identify(audioFile, signal)]);
    signal?.throwIfAborted();
    return video || audio ? { video, audio } : null;
}

function canMatch(reference, file) {
    if (!file) return reference === null;
    return typeof reference === 'string' && reference.startsWith(file.size + ':') &&
        /^\d+:[a-f0-9]{64}$/.test(reference);
}

export async function matchesMedia(expected, videoFile, audioFile, signal) {
    if (expected === null) return true; // A legacy save has no content reference.
    signal?.throwIfAborted();
    // A mismatched sidecar must not make us read a full 500 MiB video first.
    if (!canMatch(expected?.video, videoFile) || !canMatch(expected?.audio, audioFile)) return false;
    const actual = await identifyMedia(videoFile, audioFile, signal);
    return !!actual && actual.video === expected?.video && actual.audio === expected?.audio;
}

// Keep the raw project shape readable by earlier versions. Preserve an extension
// with the same name without letting an imported document supply our reference.
export function withLocalMedia(project, files) {
    if (!files && !Object.hasOwn(project, key)) return project;
    return { ...project, [key]: { files, original: project[key] } };
}

export function takeLocalMedia(saved) {
    if (!Object.hasOwn(saved, key) || !Object.hasOwn(saved[key] ?? {}, 'files')) return null;
    const entry = saved[key];
    if (Object.hasOwn(entry, 'original')) saved[key] = entry.original;
    else delete saved[key];
    return entry.files;
}
