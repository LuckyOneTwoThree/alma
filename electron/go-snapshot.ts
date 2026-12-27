/**
 * Turn begin S2: a turn's pre-generation workspace snapshot
 * (snapshotService.createSnapshot) is made by the Go server
 * (server-go/internal/snapshots, threadshttp/snapshot.go).
 *
 * Wire: POST /__alma_go/turn/snapshot {workspacePath, message} answers
 * {snapshot: {id, timestamp, parentId}}, {error} (Go's createSnapshot
 * failed: the caller logs it as its own failure) or {fallback: reason}
 * (nothing was done; the caller snapshots itself). No answer in time counts
 * as a failure too.
 *
 * A bridge timeout is not "Go is unavailable": Go's handler is wedged on the
 * same path Node would walk, so the caller must not fall back to Node's
 * snapshot (issue #585).
 */
import { goBridgeFetch } from './go-call-frame';

export const GO_SNAPSHOT_TIMEOUT_MS = 120_000;

export class GoSnapshotTimeoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'GoSnapshotTimeoutError';
    }
}

let goServer: { base: string; secret: string } | null = null;

export function useGoSnapshot(base: string, secret: string): void {
    goServer = base && secret ? { base, secret } : null;
}

function isTimeoutError(error: unknown): boolean {
    if (error instanceof GoSnapshotTimeoutError) return true;
    if (!(error instanceof Error)) return false;
    return error.name === 'TimeoutError' || error.name === 'AbortError' || error.message.includes('no answer from Go');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(onTimeout()), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The snapshot Go made; undefined when the caller snapshots itself. Throws Go's failure or a timeout. */
export async function createSnapshotInGo(workspacePath: string, message: string, timeoutMs = GO_SNAPSHOT_TIMEOUT_MS): Promise<{ id: string } | undefined> {
    const server = goServer;
    if (!server) return undefined;
    let out: { snapshot?: { id?: unknown }; error?: unknown; fallback?: unknown };
    try {
        const body = JSON.stringify({ workspacePath, message });
        out = await withTimeout(
            (async () => {
                const res = await goBridgeFetch('/__alma_go/turn/snapshot', body, () =>
                    fetch(server.base + '/__alma_go/turn/snapshot', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'X-Alma-Go-Secret': server.secret },
                        body,
                        signal: AbortSignal.timeout(timeoutMs),
                    })
                );
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return (await res.json()) as typeof out;
            })(),
            timeoutMs,
            () => new GoSnapshotTimeoutError(`Go snapshot timed out after ${timeoutMs}ms`)
        );
    } catch (error) {
        // Go took the call and is still reading the folder: a second walk here
        // would wait on the same files, without a limit (postmortem 691, #585).
        if (isTimeoutError(error)) {
            console.warn('[GoSnapshot] Go snapshot timed out; skipping Node fallback:', error);
            throw error instanceof GoSnapshotTimeoutError ? error : new GoSnapshotTimeoutError(error instanceof Error ? error.message : String(error));
        }
        console.warn('[GoSnapshot] bridge failed, snapshotting here:', error);
        return undefined;
    }
    if (out.snapshot && typeof out.snapshot.id === 'string') return { id: out.snapshot.id };
    if (typeof out.error === 'string') throw new Error(out.error);
    if (out.fallback) console.log('[GoSnapshot] fallback:', out.fallback);
    return undefined;
}
