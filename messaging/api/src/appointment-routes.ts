// The endpoints for appointments (ADR 0025) and for the Google Calendars behind them (ADR 0026).
// What they do is in appointments.ts and busy.ts; here is who may ask, at which listing.
import { queueAppointmentAlert, queueDoctorAlert } from './alerts.js';
import {
    BOOKED_LIMIT, askAppointment, bookingInfo, cancelAppointment, clinicAppointments, clinicBooked, clinicDay, clinicMonth, clinicRequest, confirmAppointment, declineAppointment, findAppointments, forgetOpen,
    monthTimes, myAppointments, openChoiceAt, openForBooking, patientAppointments, readSettings, runsAppointments, saveSettings, setsBooking, timesField,
} from './appointments.js';
import { confirmationOf } from './confirmation.js';
import { NO_CALENDAR, busyAt, busyIn, chooseOwn, disconnect, finishConnecting, matchCalendar, readConnection, readOwn, returning, startConnecting, type Asker } from './busy.js';
import { requireBookingConsent } from './consent.js';
import { isUuid, type RequestContext } from './context.js';
import { withContext, type Tx } from './db.js';
import { readDoctorHours, saveDoctorHours } from './doctor-hours.js';
import { HttpError, forbidden, invalid } from './errors.js';
import { intParam, nameField, optionalUuidField, readJson, textField, uuidField, uuidParam } from './http.js';
import { mustTakeMessages, pathId, searchParam, send, signedIn, type App, type Request, type Route } from './routing.js';
import { addDays, addMonths, dayIn, isDay } from './slots.js';

/** A clinic's whole appointment settings: up to 40 types and 200 calendars with their hours, every type with any of them, and 2,000 days off. */
const MAX_SETTINGS_BYTES = 1024 * 1024;
/** What a listing's appointments need from outside: its clock and hours, its doctors, and whose own Google Calendar may be asked. */
async function hoursAndDoctors(app: App, id: string) {
    const [place, doctors, listing] = await Promise.all([app.listings.place(id), app.doctors.list(id), app.listings.check(id)]);
    // A listing that was taken down keeps its team and its appointments, but no longer learns when its doctors are busy.
    return { place, doctors, there: listing === 'ok' ? doctors.map((d) => d.doctorId) : [] };
}
/** A listing (the one in the path), for appointments: it exists and could take them. Only in Mexico, for now. */
export async function bookable(app: App, r: Request, id = pathId(r)) {
    await mustTakeMessages(app, id);
    const found = await hoursAndDoctors(app, id);
    if (!found.place.mexican) throw new HttpError(400, 'not_messageable');
    return { id, ...found };
}
/** Which clinic, for what is one doctor's there. */
function clinicParam(r: Request): string {
    const id = uuidParam(r.url, 'clinic');
    if (!id) throw invalid('clinic');
    return id;
}
/**
 * As bookable(), for a patient's side: only a claimed listing takes appointments, since nobody
 * would answer at any other. Appointments made before stay on both sides' lists and can still
 * be answered or cancelled if a clinic later loses its team.
 */
async function claimedOnly(app: App, r: Request) {
    const [listing, claimed] = await Promise.all([bookable(app, r), app.listings.claimed(pathId(r))]);
    if (!claimed) throw new HttpError(409, 'not_claimed');
    return listing;
}
/** Who is asking about a clinic's Google Calendar, and the check that they keep its settings. */
async function calendarAsker(app: App, r: Request, ctx: RequestContext, listingId = pathId(r)): Promise<Asker> {
    if (!app.calendars) throw new HttpError(404, 'google_off');
    if (!setsBooking(ctx, listingId)) throw forbidden('not_yours');
    const { place, doctors, there } = await hoursAndDoctors(app, listingId);
    return {
        db: app.db, calendars: app.calendars, ctx, requestId: r.requestId, holder: { own: false, id: listingId }, there,
        allowed: (tx: Tx) => readSettings(tx, ctx, listingId, place, doctors),
    };
}
/**
 * The same for a doctor's own calendar: only the doctor (whoever owns that listing as a doctor), never a clinic that
 * manages the listing for them, nor someone at its front desk.
 */
function doctorAsker(app: App, r: Request, ctx: RequestContext, doctorId = pathId(r)): Asker {
    if (!app.calendars) throw new HttpError(404, 'google_off');
    if (!ctx.doctorLinks.some((l) => l.split(':')[1] === doctorId)) throw forbidden('not_yours');
    return { db: app.db, calendars: app.calendars, ctx, requestId: r.requestId, holder: { own: true, id: doctorId }, there: [], allowed: async () => undefined };
}
/** Which of these listings patients can ask for an appointment at now: set up and open, claimed, and in Mexico. */
async function bookableNow(app: App, ids: readonly string[]): Promise<string[]> {
    const open = await openForBooking(app.db, ids);
    const ok = await Promise.all(open.map(async (id) => {
        const [claimed, place] = await Promise.all([app.listings.claimed(id), app.listings.place(id)]);
        return claimed && place.mexican;
    }));
    return open.filter((_, i) => ok[i]);
}

/** Requests with who is busy in Google Calendar at each of their times. It is told, never decided on: the clinic may have put this same patient there. */
async function withGoogle<T extends { times: string[]; minutes: number; choices: { ref: string }[] }>(app: App, ctx: RequestContext, id: string, at: Awaited<ReturnType<typeof hoursAndDoctors>>, requests: readonly T[]) {
    const google = await busyIn(app, ctx, { id, zone: at.place.timeZone, there: at.there }, requests.flatMap((q) => q.times.map((t) => Date.parse(t))), { refs: requests.flatMap((q) => q.choices.map((c) => c.ref)) });
    return { requests: requests.map((q) => ({ ...q, googleBusy: busyAt(google, q.times, q.choices.map((c) => c.ref), q.minutes) })) };
}

export const appointmentRoutes: Route[] = [
    // Appointments (ADR 0025): on their own, no conversation needed.
    ['GET', /^\/v1\/me\/appointments$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => myAppointments(tx, r.requestId)));
    }],
    // For a clinic's public page, before anyone signs in: which of up to 20 listings take requests. Nothing else about them.
    ['GET', /^\/v1\/booking\/open$/, async (app, r) => {
        const ids = [...new Set((r.url.searchParams.get('ids') ?? '').toLowerCase().split(','))];
        if (ids.length > 20 || !ids.every(isUuid)) throw invalid('ids');
        return send(r.res, 200, { open: await bookableNow(app, ids) });
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/booking$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const { id, place, doctors } = await claimedOnly(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => bookingInfo(tx, ctx, id, place, doctors)));
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/booking\/times$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const month = r.url.searchParams.get('month') ?? '';
        if (!isDay(`${month}-01`)) throw invalid('month');
        const typeId = uuidParam(r.url, 'type');
        if (!typeId) throw invalid('type');
        const q = { typeId, calendar: uuidParam(r.url, 'calendar'), month, except: uuidParam(r.url, 'moves') };
        const { id, place, doctors, there } = await claimedOnly(app, r);
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, there }, [Date.parse(`${month}-02T12:00:00Z`)], q.calendar ? { refs: [q.calendar] } : { typeId });
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => monthTimes(tx, id, place, doctors, q, google.taken)));
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/booking\/settings$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const { id, place, doctors } = await bookable(app, r);
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readSettings(tx, ctx, id, place, doctors)));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/booking\/settings$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req, MAX_SETTINGS_BYTES);
        const { id, place, doctors } = await bookable(app, r);
        const saved = await withContext(app.db, ctx, (tx) => saveSettings(tx, ctx, r.requestId, id, place, doctors, body));
        forgetOpen(app.db);
        return send(r.res, 200, saved);
    }],
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const patientId = uuidParam(r.url, 'patient');
        if (!runsAppointments(ctx, id)) throw forbidden('not_yours');
        const at = await hoursAndDoctors(app, id);
        if (patientId) {
            const theirs = await withContext(app.db, ctx, (tx) => patientAppointments(tx, ctx, r.requestId, id, at.place, at.doctors, patientId));
            return send(r.res, 200, { ...theirs, requests: (await withGoogle(app, ctx, id, at, theirs.requests)).requests });
        }
        const { out, refs } = await withContext(app.db, ctx, (tx) => clinicAppointments(tx, ctx, r.requestId, id, at.place, at.doctors));
        const google = await busyIn(app, ctx, { id, zone: at.place.timeZone, there: at.there }, out.requests.flatMap((v) => v.times.map((t) => Date.parse(t))), { refs });
        return send(r.res, 200, { ...out, googleCalendar: google.state });
    }],
    // The next days of what is booked.
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments\/booked$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const q = { calendar: uuidParam(r.url, 'calendar'), count: intParam(r.url, 'count', 30, 1, BOOKED_LIMIT)! };
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => clinicBooked(tx, ctx, r.requestId, pathId(r), q)));
    }],
    // One request, as it is opened to answer.
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments\/request$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const [id, request] = [pathId(r), uuidParam(r.url, 'id')];
        if (!request) throw invalid('id');
        if (!runsAppointments(ctx, id)) throw forbidden('not_yours');
        const at = await hoursAndDoctors(app, id);
        const found = await withContext(app.db, ctx, (tx) => clinicRequest(tx, ctx, r.requestId, id, at.place, at.doctors, request));
        return send(r.res, 200, { request: found && (await withGoogle(app, ctx, id, at, [found])).requests[0]! });
    }],
    // How many are booked each day of a month, and one day's own.
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments\/month$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const [month, day] = [r.url.searchParams.get('month') ?? '', r.url.searchParams.get('day')];
        if (!isDay(`${month}-01`)) throw invalid('month');
        if (!isDay(day)) throw invalid('day');
        const q = { month, day, calendar: uuidParam(r.url, 'calendar') };
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => clinicMonth(tx, ctx, r.requestId, pathId(r), q)));
    }],
    // By part of a patient's name (searchParam: in a header), among all there are.
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments\/find$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const search = searchParam(r);
        if (!search) throw invalid('q');
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => findAppointments(tx, ctx, r.requestId, pathId(r), search)));
    }],
    // The rest of one person's day: their hours, when they are busy in Google Calendar, and what is free.
    ['GET', /^\/v1\/listings\/([^/]+)\/appointments\/day$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const [calendar, day] = [uuidParam(r.url, 'calendar'), r.url.searchParams.get('day')];
        if (!calendar) throw invalid('calendar');
        // As far as anything can be booked, and a day back for a clock that is a little off.
        const today = dayIn(Date.now(), 'UTC');
        if (!isDay(day) || day < addDays(today, -2) || day > addMonths(today, 13)) throw invalid('day');
        if (!runsAppointments(ctx, id)) throw forbidden('not_yours');
        const { place, doctors, there } = await hoursAndDoctors(app, id);
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, there }, [Date.parse(`${day}T18:00:00Z`)], { refs: [calendar] });
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => clinicDay(tx, ctx, id, place, doctors, { calendar, day }, google)));
    }],
    // The clinic's Google Calendar (ADR 0026): connected and matched by whoever keeps its settings.
    ['GET', /^\/v1\/listings\/([^/]+)\/google-calendar$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await readConnection(await calendarAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/google-calendar\/connect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await startConnecting(await calendarAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/google-calendar\/finish$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const [state, code] = [textField(body, 'state', 20, 4096), textField(body, 'code', 1, 2048)];
        if (!app.calendars) throw new HttpError(404, 'google_off');
        const { holder, verifier } = returning(app.calendars, ctx, state);
        return send(r.res, 200, await finishConnecting(holder.own ? doctorAsker(app, r, ctx, holder.id) : await calendarAsker(app, r, ctx, holder.id), code, verifier));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/google-calendar\/match$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const googleId = body.googleId === null ? null : textField(body, 'googleId', 1, 320);
        return send(r.res, 200, await matchCalendar(await calendarAsker(app, r, ctx), uuidField(body, 'ref'), googleId));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/google-calendar\/disconnect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const asker = await calendarAsker(app, r, ctx);
        await disconnect(asker);
        return send(r.res, 200, await readConnection(asker));
    }],
    // A doctor's own hours at one clinic they work at (?clinic=): theirs to change, and nobody else's here.
    ['GET', /^\/v1\/doctors\/([^/]+)\/hours$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const at = await bookable(app, r, clinicParam(r));
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => readDoctorHours(tx, ctx, at, pathId(r))));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/hours$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req, MAX_SETTINGS_BYTES);
        const at = await bookable(app, r, clinicParam(r));
        return send(r.res, 200, await withContext(app.db, ctx, (tx) => saveDoctorHours(tx, ctx, r.requestId, at, pathId(r), body)));
    }],
    // A doctor's own Google Calendar, used at every clinic they take appointments at.
    ['GET', /^\/v1\/doctors\/([^/]+)\/google-calendar$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await readOwn(doctorAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/google-calendar\/connect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        return send(r.res, 200, await startConnecting(doctorAsker(app, r, ctx)));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/google-calendar\/choose$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        if (typeof body.on !== 'boolean') throw invalid('on');
        return send(r.res, 200, await chooseOwn(doctorAsker(app, r, ctx), textField(body, 'googleId', 1, 320), body.on));
    }],
    ['POST', /^\/v1\/doctors\/([^/]+)\/google-calendar\/disconnect$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const asker = doctorAsker(app, r, ctx);
        await disconnect(asker);
        return send(r.res, 200, await readOwn(asker));
    }],
    ['POST', /^\/v1\/listings\/([^/]+)\/appointments$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const body = await readJson(r.req);
        const input = {
            typeId: uuidField(body, 'typeId'),
            calendar: optionalUuidField(body, 'calendar'),
            times: timesField(body),
            movesId: optionalUuidField(body, 'movesId'),
            displayName: nameField(body, 'displayName', 1, 120),
            clientId: uuidField(body, 'clientId'),
        };
        const { id, place, doctors, there } = await claimedOnly(app, r);
        if (runsAppointments(ctx, id)) throw new HttpError(400, 'own_listing');
        // Asked first, so a request refused for want of the agreement uses up none of the person's allowance.
        await withContext(app.db, ctx, (tx) => requireBookingConsent(tx));
        app.askLimiter.take(ctx.userId);
        const google = await busyIn(app, ctx, { id, zone: place.timeZone, there }, input.times.map((t) => Date.parse(t)), { ...(input.calendar ? { refs: [input.calendar] } : { typeId: input.typeId }), deciding: true });
        const out = await withContext(app.db, ctx, (tx) => askAppointment(tx, ctx, r.requestId, id, place, doctors, input, google.taken));
        if (out.created) await queueAppointmentAlert(app, ctx, r.requestId, out.appointment.id, true);
        return send(r.res, out.created ? 201 : 200, { appointment: out.appointment });
    }],
    ['POST', /^\/v1\/appointments\/([^/]+)\/confirm$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const body = await readJson(r.req);
        const [time] = timesField({ times: [body.time] });
        const calendar = optionalUuidField(body, 'calendar');
        const listingId = await withContext(app.db, ctx, (tx) => openChoiceAt(tx, ctx, id));
        const at = listingId ? { id: listingId, ...await hoursAndDoctors(app, listingId) } : null;
        // Nobody named: somebody not busy in Google Calendar first.
        const google = at && !calendar ? await busyIn(app, ctx, { id: at.id, zone: at.place.timeZone, there: at.there }, [Date.parse(time!)]) : NO_CALENDAR;
        const out = await withContext(app.db, ctx, (tx) => confirmAppointment(tx, ctx, r.requestId, id, time!, calendar, at, google.taken));
        if (out.changed) {
            await queueAppointmentAlert(app, ctx, r.requestId, id, false, () => confirmationOf(app, ctx, out.appointment));
            await queueDoctorAlert(app, ctx, r.requestId, id);
            // It took the place of one that may have been with somebody else: they are free then again.
            if (out.appointment.moves) await queueDoctorAlert(app, ctx, r.requestId, out.appointment.moves.id);
        }
        return send(r.res, 200, { appointment: out.appointment });
    }],
    ['POST', /^\/v1\/appointments\/([^/]+)\/decline$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const { closeDays = [] } = await readJson(r.req);
        if (!Array.isArray(closeDays) || closeDays.length > 3 || !closeDays.every(isDay)) throw invalid('closeDays');
        const out = await withContext(app.db, ctx, (tx) => declineAppointment(tx, ctx, r.requestId, id, closeDays));
        if (out.changed) await queueAppointmentAlert(app, ctx, r.requestId, id, false);
        return send(r.res, 200, { appointment: out.appointment });
    }],
    ['POST', /^\/v1\/appointments\/([^/]+)\/cancel$/, async (app, r) => {
        const ctx = await signedIn(app, r);
        const id = pathId(r);
        const out = await withContext(app.db, ctx, (tx) => cancelAppointment(tx, ctx, r.requestId, id));
        // A request taken back before it was answered needs no alert: it just leaves the clinic's list.
        if (out.changed && out.appointment.startsAt) {
            await queueAppointmentAlert(app, ctx, r.requestId, id, out.appointment.cancelledBy === 'patient');
            await queueDoctorAlert(app, ctx, r.requestId, id);
        }
        return send(r.res, 200, { appointment: out.appointment });
    }],
];
