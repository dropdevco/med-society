// The endpoints for what a clinic sets up, second version (setup.ts): for its team, and for each doctor there.
import { runsAppointments } from './appointments.js';
import { bookable } from './appointment-routes.js';
import type { RequestContext } from './context.js';
import { withContext, type Tx } from './db.js';
import { forbidden } from './errors.js';
import { readJson } from './http.js';
import { pathId, send, signedIn, type App, type Handler, type Request, type Route } from './routing.js';
import { addDayOff, bookedThen, readPerson, readSetup2, removeDayOff, removeService, saveHours, saveOnline, saveService, type SetupAt } from './setup.js';

/** A year of dates with hours of their own, at most. */
const MAX_BYTES = 256 * 1024;

/** Somebody who works at the listing in the path, and what they asked, in one transaction. */
function at(work: (tx: Tx, ctx: RequestContext, at: SetupAt, r: Request, body: Record<string, unknown>) => Promise<unknown>): Handler {
    return async (app: App, r: Request) => {
        const ctx = await signedIn(app, r);
        if (!runsAppointments(ctx, pathId(r))) throw forbidden('not_yours');
        const body = r.req.method === 'POST' ? await readJson(r.req, MAX_BYTES) : {};
        const listing = await bookable(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => work(tx, ctx, listing, r, body)));
    };
}

export const setupRoutes: Route[] = [
    ['GET', /^\/v1\/listings\/([^/]+)\/setup$/, at((tx, ctx, l) => readSetup2(tx, ctx, l))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/online$/, at((tx, ctx, l, r, b) => saveOnline(tx, ctx, r.requestId, l, b))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/services$/, at((tx, ctx, l, r, b) => saveService(tx, ctx, r.requestId, l, b))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/services\/([^/]+)\/remove$/, at((tx, ctx, l, r, b) => removeService(tx, ctx, r.requestId, l, pathId(r, 1), b))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/booked$/, at((tx, ctx, l, _r, b) => bookedThen(tx, ctx, l, b))],
    ['GET', /^\/v1\/listings\/([^/]+)\/setup\/people\/([^/]+)$/, at((tx, ctx, l, r) => readPerson(tx, ctx, l, pathId(r, 1)))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/people\/([^/]+)\/hours$/, at((tx, ctx, l, r, b) => saveHours(tx, ctx, r.requestId, l, pathId(r, 1), b))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/people\/([^/]+)\/days-off$/, at((tx, ctx, l, r, b) => addDayOff(tx, ctx, r.requestId, l, pathId(r, 1), b))],
    ['POST', /^\/v1\/listings\/([^/]+)\/setup\/people\/([^/]+)\/days-off\/remove$/, at((tx, ctx, l, r, b) => removeDayOff(tx, ctx, r.requestId, l, pathId(r, 1), b))],
];
