// The app owns cache identity and invalidation. Calculate each length before
// adding it so a listed endpoint is also a valid edit and template boundary.
const addClip = (offset, clip) => offset + (clip.end - clip.start);
export const timelineDuration = project => project.clips.reduce(addClip, 0);
export const outputDuration = project => timelineDuration(project) / project.speed;

// Inverting an output clock by multiplication can move an exact cut into the
// preceding clip. Only match the actual clock exposed by timeline.list.
export function createOutputClock({ clips, speed }) {
    const cuts = new Map();
    let offset = 0;
    for (const clip of clips) {
        offset = addClip(offset, clip);
        cuts.set(offset / speed, offset);
    }
    // Imports can convert thousands of cues using one snapshot of the cuts.
    return { duration: offset / speed, toTimeline: seconds => cuts.get(seconds) ?? seconds * speed };
}

export function timelineAtOutput(project, seconds) {
    return createOutputClock(project).toTimeline(seconds);
}

// Index entries retain authored clip references and pre-speed offsets.
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function buildTimelineEntries(clips) {
    let total = 0;
    const entries = clips.map((clip, index) => {
        const entry = { clip, index, offset: total };
        total = addClip(total, clip);
        return entry;
    });
    return { entries, total };
}

export function locateTimelineEntry(entries, t) {
    let low = 0, high = entries.length - 1;
    while (low < high) {
        const middle = (low + high) >> 1;
        // Use the very offset that timeline.list and cut navigation expose.
        if (t < entries[middle + 1].offset)
            high = middle;
        else
            low = middle + 1;
    }
    const entry = entries[low];
    return {
        index: entry.index,
        source: t >= addClip(entry.offset, entry.clip) ? entry.clip.end :
            entry.clip.start + clamp(t - entry.offset, 0, entry.clip.end - entry.clip.start),
        offset: entry.offset,
    };
}
