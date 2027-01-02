/**
 * Live updates: this tab keeps one connection to the messaging API (GET /v1/live), which says that
 * something changed, as ids only. Whoever shows it then asks for it the usual way.
 *
 * While the tab is in view and connected, nothing is asked on a timer. A hidden tab has no connection and
 * asks nothing (nobody is looking, and that is what lets alerts through); back in view, everything shown is
 * asked for once. If the connection drops, it is made again after a few seconds, at random so that not
 * everyone returns at once. The API then repeats its last seconds; after longer than that, everything shown
 * is asked for once. While it can't be made, every 30 seconds.
 *
 * It is read with fetch and not EventSource, which can't send the sign-in.
 */

/** What the API says (messaging/api/src/live.ts). */
export type News =
    | { kind: 'thread' | 'read' | 'typing'; thread: string }
    | { kind: 'appointment'; listing: string; patient: string }
    | { kind: 'visit'; listing: string; visit: string };

export interface Listener {
    /** Asks for what it shows. */
    ask: () => void;
    /** Which news that is for. */
    wants: (news: News) => boolean;
    /** News comes in bunches (a message, then that it was read): asked once for all that come within this long. */
    gatherMs: number;
}

/** Not connected: how often everything shown is asked for. */
const APART_MS = 30_000;
/** Connected: the same, for what changes with time alone, and in case something was ever missed. */
const ANYWAY_MS = 5 * 60_000;
/** The API sends an empty line every 5 seconds: with nothing for this long the connection is dead (a laptop that slept, a lost network). */
const SILENCE_MS = 20_000;
/** What happened this long before connecting is told again (the API keeps 10 seconds, to allow for slow networks). */
const COVERED_MS = 8_000;
const LONGEST_PAUSE_MS = 60_000;

export interface LiveOptions {
    /** GET /v1/live, naming the conversation open here. Throws when it can't be asked. */
    connect: (thread: string | null, signal: AbortSignal) => Promise<Response>;
    /** Calls back when somebody else has signed in (who shows something for them asks anew); returns how to stop. */
    watchPerson: (other: () => void) => () => void;
}

export function createLiveUpdates({ connect, watchPerson }: LiveOptions) {
    const listeners = new Map<Listener, number | null>();
    let stop: (() => void) | null = null;
    let thread: string | null = null;
    let connection: AbortController | null = null;
    let connected = false;
    let next = 0;
    let tries = 0;
    /** When everything shown was last asked for; and until when nothing can have been missed: then, or the last sign of life since. */
    let askedAt = 0;
    let currentAt = 0;

    const inView = () => document.visibilityState === 'visible';

    function askNow(l: Listener): void {
        window.clearTimeout(listeners.get(l) ?? undefined);
        if (listeners.has(l)) listeners.set(l, null);
        l.ask();
    }
    function askAll(): void {
        askedAt = currentAt = Date.now();
        for (const l of [...listeners.keys()]) askNow(l);
    }
    function tell(news: News): void {
        for (const [l, waiting] of [...listeners]) {
            if (waiting === null && l.wants(news)) listeners.set(l, window.setTimeout(() => askNow(l), l.gatherMs));
        }
    }

    function read(block: string): void {
        if (block.startsWith('event: ready')) {
            connected = true;
            tries = 0;
            if (Date.now() - currentAt > COVERED_MS) askAll();
        } else if (block.startsWith('data: ')) {
            try { tell(JSON.parse(block.slice(6)) as News); } catch { /* not ours */ }
        }
        if (connected) currentAt = Date.now();
    }

    async function open(): Promise<void> {
        close();
        const mine = connection = new AbortController();
        let silence = 0;
        const heard = () => { window.clearTimeout(silence); silence = window.setTimeout(() => mine.abort(), SILENCE_MS); };
        heard();
        try {
            const res = await connect(thread, mine.signal);
            if (res.ok && res.body && res.headers.get('content-type')?.startsWith('text/event-stream')) {
                const reader = res.body.getReader();
                const text = new TextDecoder();
                let rest = '';
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    heard();
                    const blocks = (rest + text.decode(value, { stream: true })).split('\n\n');
                    rest = blocks.pop()!;
                    if (mine === connection) for (const b of blocks) read(b);
                }
            }
        } catch { /* no answer, or it dropped */ } finally {
            window.clearTimeout(silence);
        }
        // Closed on purpose, or another has taken its place.
        if (mine !== connection) return;
        connection = null;
        connected = false;
        tries += 1;
        const pause = Math.min(LONGEST_PAUSE_MS, 5_000 * 2 ** (tries - 1));
        openIn(1_000 + Math.random() * (pause - 1_000));
    }
    function openIn(ms: number): void {
        window.clearTimeout(next);
        if (inView()) next = window.setTimeout(() => void open(), ms);
    }
    function close(): void {
        window.clearTimeout(next);
        const was = connection;
        connection = null;
        connected = false;
        was?.abort();
    }

    function start(): () => void {
        askedAt = currentAt = Date.now();
        tries = 0;
        openIn(0);
        const timer = window.setInterval(() => {
            if (inView() && (!connected || Date.now() - askedAt > ANYWAY_MS)) askAll();
        }, APART_MS);
        const view = () => {
            if (!inView()) return close();
            askAll();
            tries = 0;
            openIn(0);
        };
        const online = () => { if (!connected) openIn(0); };
        document.addEventListener('visibilitychange', view);
        window.addEventListener('online', online);
        const forget = watchPerson(() => { close(); openIn(0); });
        return () => {
            close();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', view);
            window.removeEventListener('online', online);
            forget();
        };
    }

    return {
        /** Somebody shows something: their `ask` runs when it changes. Returns how to leave; with nobody left the connection is closed. */
        listen(l: Listener): () => void {
            listeners.set(l, null);
            stop ??= start();
            return () => {
                window.clearTimeout(listeners.get(l) ?? undefined);
                listeners.delete(l);
                // Not at once: a screen that changes leaves and comes back in the same moment.
                window.setTimeout(() => { if (listeners.size === 0) { stop?.(); stop = null; } });
            };
        },
        /** The conversation open here (null: none), which the API is told. The new connection takes over from the last without a gap. */
        show(id: string | null): void {
            if (thread === id) return;
            thread = id;
            if (stop) openIn(150);
        },
        /** An answer was lost: everything is asked for again at the next turn, in up to 30 seconds. */
        missed(): void { askedAt = 0; },
    };
}
