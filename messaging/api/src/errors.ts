// An error the API turns into an HTTP answer: {"error": code, ...extra}. `code` is a
// short machine-readable reason. Neither the code, the extra fields nor the message ever
// contain a token, message text or summary text.
export class HttpError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message?: string,
        readonly extra: Record<string, unknown> = {},
        readonly headers: Record<string, string> = {},
    ) {
        super(message ?? code);
    }
}

export const unauthorized = () => new HttpError(401, 'unauthorized');
export const notFound = () => new HttpError(404, 'not_found');
/** `why` is for the log only (which service, how it failed): it is never sent, and holds no id or token. */
export const unavailable = (what: string, why?: string) => new HttpError(503, 'unavailable', `${what} is unreachable${why ? ` (${why})` : ''}`);
/** A field in the request is missing or wrong. `field` names it. */
export const invalid = (field: string) => new HttpError(400, 'invalid_request', `invalid ${field}`, { field });
export const forbidden = (code: string) => new HttpError(403, code);
export const rateLimited = (retryAfterSeconds: number) =>
    new HttpError(429, 'rate_limited', undefined, { retryAfter: retryAfterSeconds }, { 'retry-after': String(retryAfterSeconds) });
