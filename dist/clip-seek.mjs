import { buildTimelineEntries, locateTimelineEntry } from './timeline-index.mjs';

// A rounded pointer target can fall outside a very short occurrence.
export function clipSeekTime(clips, index, preferred) {
    if (!Number.isInteger(index) || index < 0 || index >= clips.length) return null;
    const { entries, total } = buildTimelineEntries(clips);
    const entry = entries[index], clip = entry.clip;
    const valid = time => {
        if (!Number.isFinite(time) || time < 0 || time >= total) return false;
        const position = locateTimelineEntry(entries, time);
        return position.index === index && position.source >= clip.start && position.source < clip.end;
    };
    if (valid(preferred)) return preferred;
    return valid(entry.offset) ? entry.offset : null;
}
