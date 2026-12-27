import { validMessageTimeZone } from '../shared/lib/conversationTime';

export interface MemoryOriginAnchor {
    messageId: string;
    sentAt: string;
    timeZone: string;
}

export const MEMORY_TIME_RULES = `Preserve original message sent-at timestamps and known timezones. Resolve relative dates against the ORIGINAL message, never memory creation/access/update time or today's date. Store absolute event, planned deadline and actual completion dates separately in the memory content. For time-sensitive memories, also include the original source sent-at and timezone in the content so the anchor survives independent retrieval. A promise is not completion; importing an old record does not make its event recent. Preserve these distinctions through deduplication and synthesis. Unknown source dates/timezones must remain unknown; do not infer them from memory saved-at.`;

export function validatedMemoryAnchors(value: unknown): MemoryOriginAnchor[] {
    if (!Array.isArray(value)) return [];
    const unique = new Map<string, MemoryOriginAnchor>();
    for (const entry of value) {
        if (!entry || typeof entry !== 'object') continue;
        const row = entry as Record<string, unknown>;
        if (typeof row.messageId !== 'string' || typeof row.sentAt !== 'string' || !Number.isFinite(Date.parse(row.sentAt))) continue;
        const anchor = { messageId: row.messageId, sentAt: new Date(row.sentAt).toISOString(), timeZone: validMessageTimeZone(row.timeZone) || 'unknown' };
        unique.set(JSON.stringify(anchor), anchor);
    }
    return [...unique.values()];
}

export function memoryAnchorsFromMessages(messages: Array<{ id: string; role: string; metadata?: unknown }>): MemoryOriginAnchor[] {
    return validatedMemoryAnchors(
        messages.flatMap(message => {
            if (message.role !== 'user' || !message.metadata || typeof message.metadata !== 'object') return [];
            const metadata = message.metadata as Record<string, unknown>;
            if (metadata.isCompactionSummary) return [];
            return [{ messageId: message.id, sentAt: metadata.sentAt, timeZone: metadata.sentAtTimeZone }];
        })
    );
}

// Caps the source-message anchors a synthesized memory keeps: the earliest
// anchor plus the most recent ones. A cluster merged over many sleep runs
// would otherwise copy every member's anchors into each synthesis, growing
// metadata without bound.
export const MAX_ORIGIN_ANCHORS = 32;

// Bounds the anchor summary rendered into prompts by memoryTemporalContext.
export const MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS = 240;

function compareAnchors(a: MemoryOriginAnchor, b: MemoryOriginAnchor): number {
    if (a.sentAt !== b.sentAt) return a.sentAt < b.sentAt ? -1 : 1;
    if (a.messageId !== b.messageId) return a.messageId < b.messageId ? -1 : 1;
    if (a.timeZone !== b.timeZone) return a.timeZone < b.timeZone ? -1 : 1;
    return 0;
}

export function capOriginAnchors(anchors: MemoryOriginAnchor[]): MemoryOriginAnchor[] {
    if (anchors.length === 0) return anchors;
    const sorted = [...anchors].sort(compareAnchors);
    if (sorted.length <= MAX_ORIGIN_ANCHORS) return sorted;
    return [sorted[0], ...sorted.slice(sorted.length - (MAX_ORIGIN_ANCHORS - 1))];
}

export function temporalAnchorSummary(anchors: MemoryOriginAnchor[]): string {
    if (anchors.length === 0) return '';
    let first = anchors[0];
    let last = anchors[0];
    for (const a of anchors.slice(1)) {
        if (compareAnchors(a, first) < 0) first = a;
        if (compareAnchors(last, a) < 0) last = a;
    }
    let s =
        anchors.length === 1
            ? `1 anchor: ${first.sentAt} (${first.timeZone})`
            : `${anchors.length} anchors: first ${first.sentAt} (${first.timeZone}) ... last ${last.sentAt} (${last.timeZone})`;
    if (s.length > MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS) {
        s = anchors.length === 1 ? `1 anchor: ${first.sentAt}` : `${anchors.length} anchors: first ${first.sentAt} ... last ${last.sentAt}`;
    }
    if (s.length > MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS) s = s.slice(0, MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS);
    return s;
}

export function memoryTemporalContext(memory: { createdAt: string; metadata: unknown }): string {
    const metadata = memory.metadata && typeof memory.metadata === 'object' ? (memory.metadata as Record<string, unknown>) : {};
    const anchors = validatedMemoryAnchors(metadata.originAnchors);
    const savedAt = Number.isFinite(Date.parse(memory.createdAt)) ? new Date(memory.createdAt).toISOString() : 'unknown';
    return `[Memory saved-at: ${savedAt}; ${anchors.length ? `source-message anchors: ${temporalAnchorSummary(anchors)}` : 'original message time/timezone unknown'}; saved-at is NOT event/due/completion time.]`;
}

/** Equal wording with different original dates may describe different events. */
export function temporalDuplicateIdentity(memory: { id: string; metadata: unknown }): string {
    const metadata = memory.metadata && typeof memory.metadata === 'object' ? (memory.metadata as Record<string, unknown>) : {};
    const anchors = validatedMemoryAnchors(metadata.originAnchors);
    if (anchors.length) return JSON.stringify(anchors.map(anchor => JSON.stringify(anchor)).sort());
    return metadata.durability === 'temporary' ? `unknown-source:${memory.id}` : '';
}

export function requiresTemporalMediation(memories: Array<{ metadata: unknown }>): boolean {
    return memories.some(memory => {
        const metadata = memory.metadata && typeof memory.metadata === 'object' ? (memory.metadata as Record<string, unknown>) : {};
        return metadata.durability === 'temporary' || validatedMemoryAnchors(metadata.originAnchors).length > 0;
    });
}
