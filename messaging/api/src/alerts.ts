// Alerts: telling someone that something is waiting for them, and where to tell them.
//
// An alert never carries a message, a summary, a name or who wrote: only that something
// is waiting, on a phone number or an e-mail address (ADR 0017). One has more to say: the patient's when
// the clinic confirms their appointment, if they agreed to that (confirmation.ts). Who is told (ADR 0020):
// the front desk when a patient writes without asking for anyone; whoever is mentioned; a
// doctor when they are added to a patient; the patient when the clinic answers (not for a
// team note); the clinic's urgent contacts, at once, when a patient message is flagged urgent
// (ADR 0021). Where it goes:
//   - a doctor: that doctor's own alert contacts;
//   - the front desk: the clinic's alert contacts (it can keep several);
//   - a listing that has set none up, claimed or not: the phone and e-mail on its public page;
//   - a doctor with neither: the clinic's, so the patient isn't left waiting;
//   - the patient: their account's e-mail.
// Except when the API is set to tell MedSociety's team in the clinic's place
// (MESSAGING_ALERTS_TO=team): then everything but the patient's own goes to the team's address.
// One alert per conversation and recipient until they open it, and none to someone who
// has it open as it happens. Alerts are always recorded here. They are sent, through GHL,
// only when sending is switched on (alert-sender.ts); otherwise `sending` is false and
// `sentAt` stays null.
import type { RequestContext } from './context.js';
import { audit } from './audit.js';
import { isRefusal, withContext, type Db, type Tx } from './db.js';
import { HttpError, forbidden, invalid, notFound } from './errors.js';
import type { AlertSender, AlertToSend } from './alert-sender.js';
import type { Confirmation } from './confirmation.js';
import type { ClinicDoctors } from './doctors.js';
import type { ListingContact, ListingDirectory } from './listings.js';
import type { Watch } from './presence.js';

export const CHANNELS = ['phone', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];
export type AlertReason = 'patient_wrote' | 'clinic_wrote' | 'mentioned' | 'connected' | 'urgent' | 'appointment_patient' | 'appointment_clinic' | 'appointment_doctor';

/** A clinic's front desk can keep several; this is a ceiling, not a target. */
const MAX_CONTACTS = 10;

/** Whether this person keeps a listing's alert contacts: its team, or the doctor whose listing it is. */
export function managesAlerts(ctx: RequestContext, listingId: string): boolean {
    return ctx.providerIds.includes(listingId) || ctx.doctorLinks.some((l) => l.split(':')[1] === listingId);
}

/** A phone number or e-mail as typed, tidied; throws 400 naming `value` if it isn't one. */
export function cleanContact(channel: Channel, raw: string): string {
    if (channel === 'phone') {
        // Spaces, dashes, dots and brackets are how people write numbers; the number itself is digits.
        const value = raw.replace(/[\s().-]/g, '');
        if (!/^\+?\d{8,15}$/.test(value)) throw invalid('value');
        return value;
    }
    const value = raw.trim().toLowerCase();
    if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw invalid('value');
    return value;
}

interface ContactRow { id: string; channel: Channel; value: string; label: string | null; urgent: boolean; created_at: Date }
interface AlertRow {
    id: string; conversation_id: string | null; provider_id: string; recipient_id: string; reason: AlertReason; channel: Channel; destination: string;
    source: 'settings' | 'listing' | 'clinic' | 'account' | 'team'; created_at: Date; cleared_at: Date | null; sent_at: Date | null;
    send_error: string | null; sent_test: boolean;
}

const contactJson = (c: ContactRow) => ({ id: c.id, channel: c.channel, value: c.value, label: c.label, urgent: c.urgent });

/**
 * A listing's alert settings: the contacts it keeps, the phone and e-mail on its public
 * page (used while it keeps none), and its latest alerts, newest first. For whoever keeps
 * the listing's contacts; anyone else gets 403.
 */
export async function readAlerts(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string, onListing: ListingContact[], sender: AlertSender | null,
) {
    if (!managesAlerts(ctx, listingId)) throw forbidden('not_yours');
    const contacts = (await tx.query<ContactRow>(
        `select id, channel, value, label, urgent, created_at from messaging.alert_contacts
          where owner_kind = 'listing' and owner_id = $1 order by created_at, channel desc, value`,
        [listingId],
    )).rows;
    const recent = (await tx.query<AlertRow>(
        `select id, conversation_id, provider_id, recipient_id, reason, channel, destination, source, created_at, cleared_at, sent_at, send_error, sent_test
           from messaging.alerts
          where recipient_kind = 'listing' and (recipient_id = $1 or (source = 'clinic' and provider_id = $1))
            -- Never alerts about your own conversation or appointment as a patient (urgent flags, asks, care team).
            and not exists (select 1 from messaging.conversations c
                             where c.id = conversation_id and c.patient_user_id = messaging.app_user())
            and not exists (select 1 from messaging.appointments v
                             where v.id = appointment_id and v.patient_user_id = messaging.app_user())
          order by created_at desc, id limit 30`,
        [listingId],
    )).rows;
    await audit(tx, ctx, requestId, 'alerts.open', { providerId: listingId });
    return {
        // false: alerts are only recorded. testing: what is sent goes to the test recipient, not to `to`.
        sending: sender !== null,
        testing: sender?.test ?? false,
        // true: MedSociety's team is told instead of the contacts below. Its address isn't shown.
        toTeam: Boolean(sender?.team),
        contacts: contacts.map(contactJson),
        // Where alerts go while the listing keeps no contacts of its own.
        onListing,
        recent: recent.map((a) => ({
            id: a.id,
            at: a.created_at.toISOString(),
            reason: a.reason,
            channel: a.channel,
            // A doctor told through the clinic's list sees that it went there, not the clinic's numbers.
            // Nor is the team's own address.
            to: a.source === 'team' || (a.source === 'clinic' && !ctx.providerIds.includes(a.provider_id)) ? null : a.destination,
            source: a.source,
            // An alert for one of the clinic's doctors that came to the clinic because the doctor has no contact.
            forDoctorId: a.recipient_id === listingId ? null : a.recipient_id,
            threadId: a.conversation_id,
            clearedAt: a.cleared_at?.toISOString() ?? null,
            sentAt: a.sent_at?.toISOString() ?? null,
            // Sent to the test recipient instead of `to`; or a short reason it was not sent.
            sentTest: a.sent_test,
            sendError: a.send_error,
        })),
    };
}

export const TEAM_ALERT_VIEWS = ['all', 'problems', 'unopened'] as const;
const TEAM_PAGE = 100;

/**
 * The alert list for MedSociety's admins (the caller has checked that they are one): what was sent,
 * about which clinic, and what became of it. No conversation, patient or address (0004_team_alerts.sql).
 */
export async function readTeamAlerts(
    tx: Tx, ctx: RequestContext, requestId: string, show: (typeof TEAM_ALERT_VIEWS)[number], before: string | null, sender: AlertSender | null,
) {
    await tx.query(`select set_config('app.admin', 'on', true)`);
    const rows = (await tx.query<{
        id: string; at: Date; clinic_id: string; sent_to: 'patient' | 'team' | 'clinic'; reason: AlertReason; channel: Channel;
        result: 'sent' | 'test' | 'skipped' | 'failed' | 'none'; error: string | null; opened_at: Date | null;
    }>('select * from messaging.team_alerts($1, $2, $3)', [show, before, TEAM_PAGE + 1])).rows;
    const counts = (await tx.query<{ sent: number; test: number; skipped: number; failed: number; unrecorded: number; unopened: number }>(
        'select * from messaging.team_alert_counts()')).rows[0]!;
    // No listing named: the whole list was opened.
    await audit(tx, ctx, requestId, 'alerts.open');
    return {
        sending: sender !== null,
        testing: sender?.test ?? false,
        toTeam: Boolean(sender?.team),
        counts,
        more: rows.length > TEAM_PAGE,
        alerts: rows.slice(0, TEAM_PAGE).map((a) => ({
            id: a.id, at: a.at.toISOString(), clinicId: a.clinic_id, to: a.sent_to, reason: a.reason, channel: a.channel,
            result: a.result, error: a.error, openedAt: a.opened_at?.toISOString() ?? null,
        })),
    };
}

export async function addContact(
    tx: Tx, ctx: RequestContext, requestId: string, listingId: string,
    input: { channel: Channel; value: string; label: string | null },
) {
    if (!managesAlerts(ctx, listingId)) throw forbidden('not_yours');
    // Adds to one listing's list take turns (until this transaction ends), so two at the same
    // moment can't both pass the count below and go past the limit.
    await tx.query(`select pg_advisory_xact_lock(hashtextextended('messaging.alert_contacts:' || $1, 0))`, [listingId]);
    const count = (await tx.query<{ n: number }>(
        `select count(*)::int as n from messaging.alert_contacts where owner_kind = 'listing' and owner_id = $1`, [listingId],
    )).rows[0]?.n ?? 0;
    if (count >= MAX_CONTACTS) throw new HttpError(400, 'too_many_contacts');
    let row: ContactRow | undefined;
    try {
        row = (await tx.query<ContactRow>(
            `insert into messaging.alert_contacts (owner_kind, owner_id, channel, value, label, added_by)
             values ('listing', $1, $2, $3, $4, messaging.app_user())
             -- Also the same number or inbox written another way (alert_contacts_one_per_key).
             on conflict do nothing
             returning id, channel, value, label, urgent, created_at`,
            [listingId, input.channel, input.value, input.label],
        )).rows[0];
    } catch (err) {
        if (isRefusal(err)) throw forbidden('not_yours');
        throw err;
    }
    if (!row) throw new HttpError(409, 'already_added');
    await audit(tx, ctx, requestId, 'alerts.contact_add', { providerId: listingId });
    return { contact: contactJson(row) };
}

/** Mark a contact as one told about urgent messages, or not. 404 for a contact this person doesn't keep. */
export async function setContactUrgent(tx: Tx, ctx: RequestContext, requestId: string, contactId: string, urgent: boolean) {
    const row = (await tx.query<{ owner_id: string }>(
        `select owner_id from messaging.alert_contacts where id = $1 and owner_kind = 'listing'`, [contactId],
    )).rows[0];
    if (!row) throw notFound();
    try {
        await tx.query('select messaging.set_contact_urgent($1, $2)', [contactId, urgent]);
    } catch (err) {
        if (isRefusal(err)) throw notFound();
        throw err;
    }
    await audit(tx, ctx, requestId, 'alerts.contact_urgent', { providerId: row.owner_id });
    const c = (await tx.query<ContactRow>('select id, channel, value, label, urgent, created_at from messaging.alert_contacts where id = $1', [contactId])).rows[0]!;
    return { contact: contactJson(c) };
}

export async function removeContact(tx: Tx, ctx: RequestContext, requestId: string, contactId: string) {
    // Row-level security hides contacts this person doesn't keep: those are simply not found.
    const gone = (await tx.query<{ owner_id: string }>(
        `delete from messaging.alert_contacts where id = $1 and owner_kind = 'listing' returning owner_id`, [contactId],
    )).rows[0];
    if (!gone) throw notFound();
    await audit(tx, ctx, requestId, 'alerts.contact_remove', { providerId: gone.owner_id });
    return { ok: true };
}

interface Queued {
    status: 'queued' | 'waiting' | 'needs_listing' | 'nowhere' | 'nothing_new' | 'capped'; listingId: string; clinicId: string; alerts?: AlertToSend[];
    /** One or more places were held back by the clinic's hourly ceiling for one number or inbox. */
    limited?: boolean;
}

export type AlertApp = { db: Db; listings: ListingDirectory; doctors?: ClinicDoctors; watch: Watch; sender?: AlertSender | null; sendInline?: boolean };

/**
 * Record an alert for what just happened in a conversation, as the person who did it.
 * `recipient`: the listing to tell (the conversation's listing for its front desk, or a
 * doctor's); null for the patient ('clinic_wrote'). Best effort and after the fact: the
 * message is already stored, so a failure here is logged (by request id, never with a
 * destination) and nothing else changes.
 */
export async function queueAlert(
    app: AlertApp, ctx: RequestContext, requestId: string, conversationId: string, reason: AlertReason, recipient: string | null, since?: string,
): Promise<Queued['status'] | 'watching' | 'held' | 'failed'> {
    // The person it is for has the conversation open and sees it happen: no need to tell them. An urgent
    // message is told regardless: whoever is on call may not be looking. Their screen has a few seconds to
    // show that it is in view, without keeping the writer waiting ('held'; tests wait for it).
    // `since`: when it happened, if others were told first (finding out where can take a while).
    const there = reason === 'urgent' ? null
        : await (async () => app.watch.watching(conversationId, reason === 'clinic_wrote' ? 'patient' : 'clinic', reason === 'clinic_wrote' ? null : recipient, since ?? await app.watch.now()))().catch(() => null);
    if (!there) return tellAbout(app, ctx, requestId, conversationId, reason, recipient);
    // Not known for sure: told.
    const rest = there.looked.catch(() => false).then((seen) => (seen ? 'watching' as const : tellAbout(app, ctx, requestId, conversationId, reason, recipient)));
    app.watch.track(rest);
    return app.sendInline ? rest : 'held';
}

async function tellAbout(
    app: AlertApp, ctx: RequestContext, requestId: string, conversationId: string, reason: AlertReason, recipient: string | null,
): Promise<Queued['status'] | 'failed'> {
    try {
        // MedSociety's team in the clinic's place; never for what the patient is told.
        const team = reason === 'clinic_wrote' ? null : app.sender?.team ?? null;
        const ask = (onListing: ListingContact[] | null, onClinic: ListingContact[] | null) =>
            withContext(app.db, ctx, async (tx) => (await tx.query<{ r: Queued }>(
                'select messaging.queue_alert($1, $2, $3::jsonb, $4::jsonb, $5, $6) as r',
                [conversationId, reason, onListing ? JSON.stringify(onListing) : null, onClinic ? JSON.stringify(onClinic) : null,
                    reason === 'clinic_wrote' ? null : recipient, team],
            )).rows[0]!.r);

        let out = await ask(null, null);
        if (out.status === 'needs_listing') {
            // The recipient keeps no alert contacts: their public listing's phone and e-mail,
            // and for a doctor with neither, the clinic's as the last resort.
            const onListing = await app.listings.contacts(out.listingId);
            const onClinic = onListing?.length === 0 && out.listingId !== out.clinicId ? await app.listings.contacts(out.clinicId) : null;
            // Supabase couldn't say where the listing's alerts go. Nothing is recorded, so the next
            // message tries again, and the log says so (by request id only): never silently nowhere.
            if (onListing === null || (onListing.length === 0 && out.listingId !== out.clinicId && onClinic === null)) {
                console.warn(`[messaging] ${requestId} alert not sent: the listing's contacts couldn't be read from Supabase`);
                return 'failed';
            }
            out = await ask(onListing, onClinic);
        }
        await deliver(app, ctx, requestId, out, team, reason === 'clinic_wrote');
        return out.status;
    } catch (err) {
        console.error(`[messaging] ${requestId} alert not recorded:`, err instanceof Error ? err.message : 'unknown error');
        return 'failed';
    }
}

/**
 * Tell the other side about the step this person just took with an appointment: the clinic's
 * front desk about the patient's, the patient about the clinic's. Best effort, as queueAlert().
 * `details`: what a confirmation may say, asked for only if it is sent; without it, or if that fails, it says only that there is news.
 */
export async function queueAppointmentAlert(
    app: AlertApp, ctx: RequestContext, requestId: string, appointmentId: string, byPatient: boolean, details?: () => Promise<Confirmation | null>,
): Promise<Queued['status'] | 'failed'> {
    try {
        return await tellStep(app, ctx, requestId, 'queue_appointment_alert', appointmentId, byPatient ? app.sender?.team ?? null : null, !byPatient, details);
    } catch (err) {
        console.error(`[messaging] ${requestId} alert not recorded:`, err instanceof Error ? err.message : 'unknown error');
        return 'failed';
    }
}

/**
 * Tell the doctor an appointment is with that somebody booked, moved or cancelled it: one who only looks at their own
 * calendar would miss it. Not about what they did themselves (the database says), nor a doctor who has left the clinic,
 * nor one whose listing nobody has claimed: they have no account to look with, so the clinic tells them.
 */
export async function queueDoctorAlert(app: AlertApp, ctx: RequestContext, requestId: string, appointmentId: string): Promise<Queued['status'] | 'failed'> {
    try {
        const at = (await withContext(app.db, ctx, (tx) => tx.query<{ clinic: string; doctor: string }>(
            `select v.provider_id as clinic, v.calendar as doctor from messaging.appointments v
               join messaging.booking_calendars c on c.provider_id = v.provider_id and c.ref = v.calendar and c.kind = 'doctor' where v.id = $1`, [appointmentId]))).rows[0];
        if (!at) return 'nothing_new';
        const [claimed, there] = await Promise.all([app.listings.claimed(at.doctor), app.doctors?.list(at.clinic) ?? null]);
        if (!claimed || (there && !there.some((d) => d.doctorId === at.doctor))) return 'nothing_new';
        return await tellStep(app, ctx, requestId, 'queue_doctor_alert', appointmentId, app.sender?.team ?? null, false);
    } catch (err) {
        console.error(`[messaging] ${requestId} alert not recorded:`, err instanceof Error ? err.message : 'unknown error');
        return 'failed';
    }
}

async function tellStep(app: AlertApp, ctx: RequestContext, requestId: string, fn: 'queue_appointment_alert' | 'queue_doctor_alert', appointmentId: string, team: string | null, toPatient: boolean, details?: () => Promise<Confirmation | null>) {
    const ask = (onListing: ListingContact[] | null) => withContext(app.db, ctx, async (tx) => (await tx.query<{ r: Queued }>(
        `select messaging.${fn}($1, $2::jsonb, $3) as r`, [appointmentId, onListing ? JSON.stringify(onListing) : null, team],
    )).rows[0]!.r);
    let out = await ask(null);
    if (out.status === 'needs_listing') {
        const onListing = await app.listings.contacts(out.listingId);
        if (onListing === null) {
            console.warn(`[messaging] ${requestId} alert not sent: the listing's contacts couldn't be read from Supabase`);
            return 'failed' as const;
        }
        out = await ask(onListing);
    }
    await deliver(app, ctx, requestId, out, team, toPatient, details);
    return out.status;
}

/** Say in the log what was held back, and send what was recorded. `toPatient`: it is for the patient, not the clinic's side. */
async function deliver(app: AlertApp, ctx: RequestContext, requestId: string, out: Queued, team: string | null, toPatient: boolean, details?: () => Promise<Confirmation | null>): Promise<void> {
    // Held back by the hourly ceiling: said in the log (by request id only), so it is never silent.
    if (out.status === 'capped') console.warn(`[messaging] ${requestId} alert held back: 60 an hour already went to that recipient`);
    if (out.limited) {
        console.warn(`[messaging] ${requestId} alert held back for one or more numbers or inboxes: 90 an hour from this clinic already went there`
            + (out.status === 'nowhere' ? '; nobody was told' : ''));
    }
    // Sending takes a second or two with GHL, so the person who wrote is not kept
    // waiting for it (unless asked to, in tests).
    if (out.status === 'queued' && app.sender && out.alerts?.length) {
        const alerts = team ? out.alerts.map((a) => ({ ...a, teamAbout: out.clinicId })) : out.alerts;
        const about = `to=${toPatient ? 'patient' : team ? 'team' : 'clinic'} clinic=${out.clinicId ?? 'unknown'}`;
        const sending = sendAlerts(app.db, app.sender, ctx, requestId, alerts, about, details);
        app.watch.track(sending);
        if (app.sendInline) await sending;
    }
}

/**
 * Everyone to tell about a message just stored: the patient when the clinic answered (not
 * for a team note); whoever the writer mentioned, else the front desk when the patient wrote.
 * Never the writer about their own message.
 */
export async function alertForMessage(
    app: AlertApp, ctx: RequestContext, requestId: string, conversationId: string,
    m: { duplicate: boolean; side: 'patient' | 'clinic'; teamOnly: boolean; mentions: string[]; listingId: string; writerActsFor: string[] },
): Promise<void> {
    if (m.duplicate) return;
    const since = await app.watch.now().catch(() => undefined);
    // A doctor named who no longer works at the clinic (still on the care team, since leaving in
    // Supabase changes nothing here) is not told: they can no longer read the conversation.
    // If Supabase can't say who still works there, everyone named is told, and for a patient's
    // message the front desk too, so someone who can answer always is (the alert must not fail
    // a message already stored).
    let listFailed = false;
    const atClinic = m.mentions.some((to) => to !== m.listingId) && app.doctors
        ? await app.doctors.list(m.listingId).then((ds) => new Set(ds.map((d) => d.doctorId)), () => { listFailed = true; return null; }) : null;
    const stillThere = (to: string) => to === m.listingId || !atClinic || atClinic.has(to);
    if (m.side === 'patient') {
        // Whoever they named who is still there; the front desk when nobody named is.
        const named = m.mentions.filter(stillThere);
        const told = named.length && !listFailed ? named : [...new Set([...named, m.listingId])];
        for (const to of told) await queueAlert(app, ctx, requestId, conversationId, 'patient_wrote', to, since);
        return;
    }
    if (!m.teamOnly) await queueAlert(app, ctx, requestId, conversationId, 'clinic_wrote', null, since);
    for (const to of m.mentions) {
        if (!m.writerActsFor.includes(to) && stillThere(to)) await queueAlert(app, ctx, requestId, conversationId, 'mentioned', to, since);
    }
}

/** Send each alert just recorded, and write down what became of it (in the database, and in the log by id). Never throws: an alert is best effort. */
async function sendAlerts(db: Db, sender: AlertSender, ctx: RequestContext, requestId: string, alerts: AlertToSend[], about: string, details?: () => Promise<Confirmation | null>): Promise<void> {
    const confirmation = await details?.().catch((err: unknown) => {
        console.error(`[messaging] ${requestId} confirmation sent without its details:`, err instanceof Error ? err.message : 'unknown error');
        return null;
    });
    for (const alert of alerts) {
        const what = `alert=${alert.id} reason=${alert.reason} channel=${alert.channel} ${about}`;
        try {
            const result = await sender.deliver(confirmation ? { ...alert, confirmation } : alert);
            // The track of every alert, for messaging/infra/alerts.sh: which one, why, whom it was for
            // (a kind, never an address) and what became of it. "alert not sent" sets off the alarm;
            // a kind we can't send yet (no WhatsApp template, no test recipient) is only skipped.
            if (result.ok) console.log(`[messaging] ${requestId} alert sent: ${what}${result.test ? ' test=yes' : ''}`);
            else if (result.error.startsWith('no_')) console.log(`[messaging] ${requestId} alert skipped: ${result.error} ${what}`);
            else console.error(`[messaging] ${requestId} alert not sent: ${result.error} ${what}`);
            await withContext(db, ctx, (tx) => tx.query(
                'select messaging.alert_sent($1, $2, $3)', [alert.id, result.ok ? null : result.error, result.ok ? result.test : false],
            ));
        } catch (err) {
            console.error(`[messaging] ${requestId} alert result not saved: ${what}`, err instanceof Error ? err.message : 'unknown error');
        }
    }
}
