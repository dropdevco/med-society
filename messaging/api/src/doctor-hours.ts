// My hours (ADR 0025): a doctor's own hours, days off and extra days at one clinic they work at,
// for that doctor to change, and at which of those hours each kind of appointment is offered. What the clinic takes appointments for, with whom and how many at once
// stays the clinic's (appointments.ts), which still changes everyone's hours too. Who may, and the
// list of what was changed, are the database's (0005_doctor_hours.sql).
import { hoursOf, parseClosures, parseHoursField, parseOpenings, parseTypeHours, readChanges, readSetup, refusal, typeHoursOf } from './appointments.js';
import { audit } from './audit.js';
import { isUuid, type RequestContext } from './context.js';
import type { Tx } from './db.js';
import type { ClinicDoctor } from './doctors.js';
import { HttpError, forbidden } from './errors.js';
import { textField } from './http.js';
import type { ListingPlace } from './listings.js';
import { isIn, wallTime } from './slots.js';

/** The clinic, as appointment-routes.ts found it. */
interface At { id: string; place: ListingPlace; doctors: readonly ClinicDoctor[] }

/** Only the doctor themself, at a clinic they work at; their own listing has a settings page of its own. */
function mustBeTheirs(ctx: RequestContext, clinicId: string, doctorId: string): void {
    if (clinicId === doctorId || !ctx.doctorLinks.includes(`${clinicId}:${doctorId}`)) throw forbidden('not_yours');
}

export async function readDoctorHours(tx: Tx, ctx: RequestContext, at: At, doctorId: string) {
    mustBeTheirs(ctx, at.id, doctorId);
    const setup = await readSetup(tx, at.id, at.place, at.doctors);
    const mine = setup.calendars.find((c) => c.ref === doctorId);
    const { stamp } = (await tx.query<{ stamp: string }>('select messaging.doctor_hours_stamp($1, $2) as stamp', [at.id, doctorId])).rows[0]!;
    // Theirs, and everyone's: a day the clinic is closed is a day off for them too.
    const theirs = <T extends { ref: string | null }>(all: T[]) => all.filter((x) => x.ref === null || x.ref === doctorId);
    const [closures, openings] = [theirs(setup.closures), theirs(setup.openings)];
    const does = setup.types.filter((t) => t.calendars.includes(doctorId));
    const booked = (await tx.query<{ starts_at: Date; minutes: number; type_id: string }>(
        `select v.starts_at, v.minutes, v.type_id from messaging.appointments v
          where v.provider_id = $1 and v.calendar = $2 and v.status = 'confirmed' and v.starts_at > now()`, [at.id, doctorId])).rows;
    const isOutside = (v: (typeof booked)[number]) => {
        const hours = typeHoursOf(setup, at.id, doctorId, v.type_id, at.place);
        return hours !== null && !isIn({ ref: doctorId, hours }, wallTime(v.starts_at.getTime(), setup.zone), v.minutes, closures, openings);
    };
    return {
        clinicId: at.id, ref: doctorId, stamp, timeZone: setup.zone,
        /** The clinic has set its appointments up; until then there is nothing to keep hours for. */
        ready: setup.version > 0,
        /** Patients can come to them for something here: the clinic decides that. */
        bookable: does.length > 0,
        /** What they do here, the clinic's to decide; `hours` null: offered in all of their hours. */
        types: does.map((t) => ({ id: t.id, kind: t.kind, name: t.name, minutes: t.minutes, needsAppointment: t.needsAppointment, hours: mine?.typeHours[t.id] ?? null })),
        /** null: the clinic's. */
        hours: mine?.hours ?? null,
        clinicHours: hoursOf(setup, at.id, at.id, at.place),
        closures, openings,
        changes: await readChanges(tx, at.id, doctorId),
        /** Booked with them outside the hours they keep now. They stand until somebody cancels or moves them. */
        bookedOutside: booked.filter(isOutside).length,
    };
}

export async function saveDoctorHours(tx: Tx, ctx: RequestContext, requestId: string, at: At, doctorId: string, body: Record<string, unknown>) {
    mustBeTheirs(ctx, at.id, doctorId);
    const stamp = textField(body, 'stamp', 1, 64);
    const only = new Set([doctorId]);
    // Everyone's are the clinic's to change: sent back or not, they are left as they are.
    const own = <T extends { ref: string | null }>(all: T[]) => all.filter((x) => x.ref !== null);
    // Which kinds they do is the database's to check, as it is now: one taken away since is a change, not a mistake.
    const types = parseTypeHours(body.typeHours ?? {}, 'typeHours', new Set(Object.keys((body.typeHours ?? {}) as object).filter(isUuid)));
    const config = { hours: parseHoursField(body.hours), types, closures: own(parseClosures(body.closures, only)), openings: own(parseOpenings(body.openings, only)) };
    let changed: boolean;
    try {
        changed = (await tx.query<{ changed: boolean }>('select messaging.save_doctor_hours($1, $2, $3, $4::jsonb) as changed', [at.id, doctorId, stamp, JSON.stringify(config)])).rows[0]!.changed;
    } catch (err) {
        if ((err as { code?: unknown })?.code === '55000') throw new HttpError(409, 'settings_changed');
        throw refusal(err);
    }
    if (changed) await audit(tx, ctx, requestId, 'booking.settings', { providerId: at.id });
    return readDoctorHours(tx, ctx, at, doctorId);
}
