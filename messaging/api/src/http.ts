// Reading requests: JSON bodies, fields and query parameters, each checked before use.
import type { IncomingMessage } from 'node:http';
import { isUuid } from './context.js';
import { HttpError, invalid } from './errors.js';

const MAX_BODY_BYTES = 16 * 1024;

/** The request body as a JSON object. 415 if not JSON, 413 if over the limit (16 KB unless said), 400 if malformed. */
export async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
        throw new HttpError(415, 'unsupported_media_type', 'send Content-Type: application/json');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBytes) throw new HttpError(413, 'too_large');
        chunks.push(chunk);
    }
    let value: unknown;
    try {
        value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new HttpError(400, 'invalid_json');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'invalid_json');
    return value as Record<string, unknown>;
}

/** A required UUID field. */
export function uuidField(body: Record<string, unknown>, key: string): string {
    const v = body[key];
    if (!isUuid(v)) throw invalid(key);
    return v.toLowerCase();
}

/** An optional UUID field: absent or null gives null. */
export function optionalUuidField(body: Record<string, unknown>, key: string): string | null {
    return body[key] === undefined || body[key] === null ? null : uuidField(body, key);
}

/** Control characters other than line breaks and tabs (NUL among them): never part of what a person writes. */
// eslint-disable-next-line no-control-regex -- finding control characters is the point
export const hasControlChars = (s: string) => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s);

/**
 * A name or label, as it will be shown: one line, no control characters (line breaks, tabs and
 * C1 included, which a message may have but a name may not), invisible and reordering
 * characters removed (a soft hyphen pasted from a page is dropped, not refused), in NFC, then
 * trimmed and measured, so what is stored is what was checked.
 */
export function nameField(body: Record<string, unknown>, key: string, min: number, max: number): string {
    const v = body[key];
    // eslint-disable-next-line no-control-regex -- finding control characters is the point
    if (typeof v !== 'string' || /[\u0000-\u001F\u007F-\u009F]/.test(v)) throw invalid(key);
    const t = v.replace(/[\p{Cf}\u2028\u2029]/gu, '').normalize('NFC').trim();
    const n = [...t].length;
    if (n < min || n > max) throw invalid(key);
    return t;
}

/** A required text field, trimmed, between min and max characters, with no control characters. */
export function textField(body: Record<string, unknown>, key: string, min: number, max: number): string {
    const v = body[key];
    if (typeof v !== 'string' || hasControlChars(v)) throw invalid(key);
    const t = v.trim();
    if ([...t].length < min || [...t].length > max) throw invalid(key);
    return t;
}

/** An optional whole-number query parameter within [min, max]. */
export function intParam(url: URL, key: string, fallback: number | null, min: number, max: number): number | null {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === '') return fallback;
    if (!/^\d+$/.test(raw)) throw invalid(key);
    const n = Number(raw);
    if (n < min || n > max) throw invalid(key);
    return n;
}

/** An optional query parameter limited to a fixed set of values. */
export function choiceParam<T extends string>(url: URL, key: string, choices: readonly T[], fallback: T): T {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === '') return fallback;
    if (!(choices as readonly string[]).includes(raw)) throw invalid(key);
    return raw as T;
}

/** An optional UUID query parameter. */
export function uuidParam(url: URL, key: string): string | null {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === '') return null;
    if (!isUuid(raw)) throw invalid(key);
    return raw.toLowerCase();
}

/** An optional ISO 8601 timestamp query parameter. */
export function timeParam(url: URL, key: string): string | null {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === '') return null;
    const t = Date.parse(raw);
    // Years 2000 to 9999 only: others are no time this API has, and some the database can't read.
    if (Number.isNaN(t) || t < Date.UTC(2000, 0, 1) || t >= Date.UTC(10000, 0, 1)) throw invalid(key);
    return new Date(t).toISOString();
}
