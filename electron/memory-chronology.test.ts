import { describe, expect, it } from 'vitest';
import { buildEffectiveMessages } from './compaction-view';
import {
    MAX_ORIGIN_ANCHORS,
    MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS,
    memoryAnchorsFromMessages,
    memoryTemporalContext,
    temporalAnchorSummary,
    validatedMemoryAnchors,
    temporalDuplicateIdentity,
    requiresTemporalMediation,
} from './memory-chronology';
import { buildSynthesisMetadata } from './memory-sleep-helpers';
import type { Memory } from './database-schema';

describe('memory original-date provenance', () => {
    it('does not automatically collapse equal wording across different original dates or unknown temporary sources', () => {
        const a = { id: 'a', metadata: { originAnchors: [{ messageId: 'source-a', sentAt: '2026-09-01T02:00:00Z', timeZone: 'Asia/Shanghai' }] } };
        const b = { id: 'b', metadata: { originAnchors: [{ messageId: 'source-b', sentAt: '2026-09-08T02:00:00Z', timeZone: 'Asia/Shanghai' }] } };
        expect(temporalDuplicateIdentity(a)).not.toBe(temporalDuplicateIdentity(b));
        expect(requiresTemporalMediation([a, b])).toBe(true);
        expect(temporalDuplicateIdentity({ id: 'old-a', metadata: { durability: 'temporary' } })).not.toBe(
            temporalDuplicateIdentity({ id: 'old-b', metadata: { durability: 'temporary' } })
        );
        expect(requiresTemporalMediation([{ metadata: { durability: 'temporary' } }])).toBe(true);
        expect(requiresTemporalMediation([{ metadata: { durability: 'permanent' } }])).toBe(false);
    });
    it('carries stored user send time into extraction without re-dating summaries or stored text', () => {
        const original = { id: 'human', role: 'user' as const, parts: [{ type: 'text' as const, text: '明天交付，尚未完成。' }] };
        const messages = buildEffectiveMessages([
            { id: 'human', message: original, createdAt: '2026-09-01T02:00:00Z', metadata: { sentAtTimeZone: 'Asia/Shanghai' } },
            {
                id: 'summary',
                message: { id: 'summary', role: 'assistant', parts: [] },
                createdAt: '2026-09-13T02:00:00Z',
                metadata: { isCompactionIndicator: true, compactionSummary: 'Older plan remains uncompleted.' },
            },
        ]);
        expect(memoryAnchorsFromMessages(messages)).toEqual([{ messageId: 'human', sentAt: '2026-09-01T02:00:00.000Z', timeZone: 'Asia/Shanghai' }]);
        expect(messages[0].parts[0]).toMatchObject({ text: expect.stringContaining('2026-09-01T02:00:00.000Z') });
        expect(original.parts[0].text).toBe('明天交付，尚未完成。');
    });
    it('retains known zones and explicitly unknown provenance instead of substituting memory save time', () => {
        const memory = {
            createdAt: '2026-09-13T02:00:00Z',
            metadata: { originAnchors: [{ messageId: 'past', sentAt: '2026-09-01T02:00:00Z', timeZone: 'Asia/Shanghai' }] },
        };
        expect(memoryTemporalContext(memory)).toContain('2026-09-01T02:00:00.000Z');
        expect(memoryTemporalContext(memory)).toContain('Asia/Shanghai');
        expect(memoryTemporalContext({ createdAt: memory.createdAt, metadata: {} })).toContain('original message time/timezone unknown');
        expect(memoryTemporalContext({ createdAt: 'invalid', metadata: null })).toContain('saved-at: unknown');
        expect(validatedMemoryAnchors([{ messageId: 'old', sentAt: '2026-09-01T02:00:00Z', timeZone: 'fake-zone' }])[0].timeZone).toBe('unknown');
    });
    it('preserves all distinct source anchors across synthesis and drops malformed or duplicate anchors', () => {
        const one = { messageId: 'a', sentAt: '2026-09-01T02:00:00.000Z', timeZone: 'Asia/Shanghai' };
        const two = { messageId: 'b', sentAt: '2026-08-31T23:00:00.000Z', timeZone: 'America/New_York' };
        const base: Omit<Memory, 'metadata'> = {
            id: 'fixture',
            content: 'Planned, not completed',
            createdAt: '2026-09-13T02:00:00Z',
            updatedAt: '2026-09-13T02:00:00Z',
            threadId: null,
            messageId: null,
            userId: null,
        };
        const cluster: Memory[] = [
            { ...base, metadata: { originAnchors: [one, { ...one }, { messageId: 'bad', sentAt: 'invalid' }] } },
            { ...base, id: 'fixture2', metadata: { originAnchors: [two] } },
        ];
        const metadata = buildSynthesisMetadata(cluster, cluster[0], 'temporary');
        expect(metadata.originAnchors).toEqual([two, one]);
        expect(memoryTemporalContext({ createdAt: '2026-09-13T02:00:00Z', metadata })).toContain('America/New_York');
    });
    it('caps originAnchors across synthesis, keeping the earliest and most recent anchors in time order', () => {
        const base = Date.parse('2026-01-01T00:00:00.000Z');
        const anchors = Array.from({ length: 300 }, (_, i) => ({
            messageId: `m-${String(i).padStart(4, '0')}`,
            sentAt: new Date(base + i * 3600_000).toISOString(),
            timeZone: 'Asia/Shanghai',
        }));
        const baseMemory: Omit<Memory, 'metadata'> = {
            id: 'fixture',
            content: 'Planned, not completed',
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-01T00:00:00Z',
            threadId: null,
            messageId: null,
            userId: null,
        };
        const cluster: Memory[] = [
            { ...baseMemory, id: 'a', metadata: { originAnchors: anchors.slice(150) } },
            { ...baseMemory, id: 'b', metadata: { originAnchors: anchors.slice(0, 150) } },
        ];
        const metadata = buildSynthesisMetadata(cluster, cluster[0], 'permanent');
        const kept = validatedMemoryAnchors(metadata.originAnchors);
        expect(kept).toHaveLength(MAX_ORIGIN_ANCHORS);
        expect(kept[0]).toEqual(anchors[0]);
        expect(kept.slice(1)).toEqual(anchors.slice(anchors.length - (MAX_ORIGIN_ANCHORS - 1)));
        for (let i = 1; i < kept.length; i++) {
            expect(kept[i].sentAt >= kept[i - 1].sentAt).toBe(true);
        }
    });
    it('renders a bounded temporal summary instead of the full anchor JSON', () => {
        const base = Date.parse('2026-01-01T00:00:00.000Z');
        const anchors = Array.from({ length: 400 }, (_, i) => ({
            messageId: `m-${String(i).padStart(4, '0')}`,
            sentAt: new Date(base + i * 3600_000).toISOString(),
            timeZone: 'Asia/Shanghai',
        }));
        const context = memoryTemporalContext({ createdAt: '2026-12-01T00:00:00Z', metadata: { originAnchors: anchors } });
        expect(context.length).toBeLessThanOrEqual(MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS + 200);
        expect(context).toContain(anchors[0].sentAt);
        expect(context).toContain(anchors[anchors.length - 1].sentAt);
        expect(context).toContain('400 anchors');
        expect(context).not.toContain('"messageId"');
        const long = anchors.map(a => ({ ...a, timeZone: 'A'.repeat(100) }));
        const summary = temporalAnchorSummary(long);
        expect(summary.length).toBeLessThanOrEqual(MAX_TEMPORAL_ANCHOR_SUMMARY_CHARS);
        expect(summary).toContain(long[0].sentAt);
        expect(summary).toContain(long[long.length - 1].sentAt);
        expect(summary).not.toContain('AAAA');
    });
    it('still accepts legacy anchor lists and keeps full stored anchors for duplicate identity', () => {
        const base = Date.parse('2026-01-01T00:00:00.000Z');
        const anchors = Array.from({ length: 300 }, (_, i) => ({
            messageId: `m-${String(i).padStart(4, '0')}`,
            sentAt: new Date(base + i * 3600_000).toISOString(),
            timeZone: 'Asia/Shanghai',
        }));
        expect(validatedMemoryAnchors(anchors)).toHaveLength(300);
        const changedMiddle = anchors.map((a, i) => (i === 150 ? { ...a, messageId: 'other' } : a));
        expect(temporalDuplicateIdentity({ id: 'a', metadata: { originAnchors: anchors } })).not.toBe(
            temporalDuplicateIdentity({ id: 'b', metadata: { originAnchors: changedMiddle } })
        );
    });
});
