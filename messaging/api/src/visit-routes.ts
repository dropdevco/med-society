// The endpoints of the clinic's calendar, second version (visits.ts): for its team, and for each doctor there.
import { bookable } from './appointment-routes.js';
import { runsAppointments } from './appointments.js';
import { forbidden } from './errors.js';
import { readJson } from './http.js';
import { pathId, send, signedIn, type App, type Handler, type Request, type Route } from './routing.js';
import {
    bookVisit, cancelVisit, confirmVisit, declineVisit, findPatients, findVisits, letGo, moveVisit, noShow, readCalendar, readHistory, readMonth, readNext, readRequests, readTimes, readVisit, readWeek, readWhoCan,
    type Asked,
} from './visits.js';

/** Somebody who works at the listing in the path. */
function at(work: (q: Asked, body: Record<string, unknown>) => Promise<unknown>): Handler {
    return async (app: App, r: Request) => {
        const ctx = await signedIn(app, r);
        if (!runsAppointments(ctx, pathId(r))) throw forbidden('not_yours');
        const body = r.req.method === 'POST' ? await readJson(r.req) : {};
        return send(r.res, 200, await work({ app, ctx, at: await bookable(app, r), r }, body));
    };
}
const here = (rest: string) => new RegExp(`^/v1/listings/([^/]+)/${rest}$`);

export const visitRoutes: Route[] = [
    ['GET', here('calendar'), at(readCalendar)],
    ['GET', here('calendar/week'), at(readWeek)],
    ['GET', here('calendar/month'), at(readMonth)],
    ['GET', here('calendar/times'), at(readTimes)],
    ['GET', here('calendar/next'), at(readNext)],
    ['GET', here('visits/requests'), at(readRequests)],
    ['GET', here('visits/find'), at(findVisits)],
    ['GET', here('visits/history'), at(readHistory)],
    // Who can be booked for. Not under /patients, which lists conversations.
    ['GET', here('visits/patients'), at(findPatients)],
    ['POST', here('visits'), at(bookVisit)],
    ['GET', here('visits/([^/]+)'), at((q) => readVisit(q, pathId(q.r, 1)))],
    ['GET', here('visits/([^/]+)/free'), at((q) => readWhoCan(q, pathId(q.r, 1)))],
    ['POST', here('visits/([^/]+)/confirm'), at((q, b) => confirmVisit(q, pathId(q.r, 1), b))],
    ['POST', here('visits/([^/]+)/decline'), at((q) => declineVisit(q, pathId(q.r, 1)))],
    ['POST', here('visits/([^/]+)/move'), at((q, b) => moveVisit(q, pathId(q.r, 1), b))],
    ['POST', here('visits/([^/]+)/cancel'), at((q) => cancelVisit(q, pathId(q.r, 1)))],
    ['POST', here('visits/([^/]+)/no-show'), at((q, b) => noShow(q, pathId(q.r, 1), b))],
    ['POST', here('visits/([^/]+)/let-go'), at((q, b) => letGo(q, pathId(q.r, 1), b))],
];
