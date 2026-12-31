// A patient's rights over what messaging holds about them (Mexico's ARCO rights): a copy of
// it, and its deletion. Only what concerns them as a patient: a person who also works at a
// clinic gets nothing of that clinic's other patients here.
//
//   export    everything they can already see: their conversations (never a team note),
//             the history they are shown, their summaries (assessments included, as they read
//             them), their consent record, their alert e-mail and the alerts sent to them,
//             and their deletion requests. Not the clinic staff's own ids or names.
//   erasure   a request carried out 7 days later (erase_due(), from the hourly sweep), which
//             they can cancel until then. What it removes and keeps is in 0001_messaging.sql
//             (erasure_requests).
import { audit } from './audit.js';
import type { RequestContext } from './context.js';
import type { Tx } from './db.js';
import { calledOffByErasure, exportAppointments } from './appointments.js';
import { iso } from './threads.js';

/** The kinds of history a patient is shown (they never see closing, reopening, flags or asks). */
const PATIENT_EVENTS = ['connected', 'disconnected', 'reconnected'];

/** A copy of what messaging holds about this person as a patient, as JSON. Audited. */
export async function exportData(tx: Tx, ctx: RequestContext, requestId: string) {
    const conversations = (await tx.query<{ id: string; provider_id: string; patient_display_name: string; created_at: Date }>(
        `select id, provider_id, patient_display_name, created_at from messaging.conversations
          where patient_user_id = messaging.app_user() order by created_at`,
    )).rows;
    const ids = conversations.map((c) => c.id);
    const messages = (await tx.query<{
        conversation_id: string; id: string; sender_side: string; mine: boolean; body: string | null; sender_practitioner_id: string | null;
        about_practitioner_id: string | null; mentions: string[]; created_at: Date; taken_back_at: Date | null;
    }>(
        `select conversation_id, id, sender_side, sender_user_id = messaging.app_user() as mine, body, sender_practitioner_id,
                about_practitioner_id, mentions::text[] as mentions, created_at, taken_back_at
           from messaging.messages
          where conversation_id = any($1::uuid[]) and not team_only
          order by conversation_id, seq`, [ids],
    )).rows;
    // Their own words in messages they took back (kept for the clinic's record): theirs to have.
    const takenBack = new Map((await tx.query<{ message_id: string; body: string }>(
        'select message_id, body from messaging.my_taken_back_texts()')).rows.map((t) => [t.message_id, t.body]));
    const events = (await tx.query<{ conversation_id: string; kind: string; practitioner_id: string | null; at: Date }>(
        `select conversation_id, kind, practitioner_id, at from messaging.conversation_events
          where conversation_id = any($1::uuid[]) and kind = any($2::text[]) order by id`, [ids, PATIENT_EVENTS],
    )).rows;
    const summaries = (await tx.query<{ id: string; provider_id: string; created_at: Date }>(
        `select id, provider_id, created_at from messaging.patient_summaries
          where patient_user_id = messaging.app_user() order by created_at`,
    )).rows;
    const entries = (await tx.query<{
        summary_id: string; id: string; section: string; kind: string; body: string | null; message_id: string | null;
        onset: string | null; onset_month_only: boolean; ended_on: string | null; author_role: string; replaces_id: string | null;
        created_at: Date; checks: number; last_checked_at: Date | null;
    }>(
        `select e.summary_id, e.id, e.section, e.kind, e.body, e.message_id, e.onset::text, e.onset_month_only, e.ended_on::text,
                e.author_role, e.replaces_id, e.created_at,
                (select count(*)::int from messaging.summary_entry_checks k where k.entry_id = e.id) as checks,
                (select max(k.checked_at) from messaging.summary_entry_checks k where k.entry_id = e.id) as last_checked_at
           from messaging.summary_entries e
          where e.summary_id = any($1::uuid[]) order by e.summary_id, e.created_at`, [summaries.map((s) => s.id)],
    )).rows;
    const consents = (await tx.query<{ kind: string; notice_version: string; language: string | null; at: Date }>(
        'select kind, notice_version, language, at from messaging.consents where user_id = messaging.app_user() order by id',
    )).rows;
    const alertContacts = (await tx.query<{ channel: string; value: string; created_at: Date }>(
        `select channel, value, created_at from messaging.alert_contacts
          where owner_kind = 'patient' and owner_id = messaging.app_user() order by created_at`,
    )).rows;
    const alerts = (await tx.query<{ conversation_id: string | null; appointment_id: string | null; reason: string; channel: string; destination: string; created_at: Date; sent_at: Date | null; sent_test: boolean }>(
        `select conversation_id, appointment_id, reason, channel, destination, created_at, sent_at, sent_test from messaging.alerts
          where recipient_kind = 'patient' and recipient_id = messaging.app_user() order by created_at`,
    )).rows;
    const erasures = (await tx.query<{ requested_at: Date; due_at: Date; cancelled_at: Date | null; completed_at: Date | null }>(
        'select requested_at, due_at, cancelled_at, completed_at from messaging.erasure_requests where user_id = messaging.app_user() order by id',
    )).rows;
    const appointments = await exportAppointments(tx);
    await audit(tx, ctx, requestId, 'patient.export', { patientUserId: ctx.userId });

    return {
        exportedAt: new Date().toISOString(),
        about: 'Your messages, summaries and appointments in MedSociety messaging, as you see them, with the words of messages you took back, your consent record, alert e-mail and deletion requests. Not included: notes the clinic team writes to each other and the record of who opened your information (ask us for these). Listing ids name the clinic or doctor; their names are on medsociety.one.',
        userId: ctx.userId,
        conversations: conversations.map((c) => ({
            id: c.id,
            listingId: c.provider_id,
            yourName: c.patient_display_name,
            startedAt: iso(c.created_at),
            messages: messages.filter((m) => m.conversation_id === c.id).map((m) => ({
                id: m.id,
                from: m.sender_side === 'patient' ? 'you' : 'clinic',
                // The doctor who wrote it (their listing), or null for the clinic's front desk.
                doctorListingId: m.sender_side === 'clinic' ? m.sender_practitioner_id : null,
                aboutDoctorListingId: m.about_practitioner_id,
                // Whom you asked for; the clinic's own mentions stay the clinic's.
                mentions: m.sender_side === 'patient' ? m.mentions : [],
                at: iso(m.created_at),
                text: m.taken_back_at ? null : m.body,
                takenBackAt: iso(m.taken_back_at),
                // A message you took back: its words, which MedSociety keeps for the clinic's record (the clinic can't read them).
                ...(m.taken_back_at && takenBack.has(m.id) ? { takenBackText: takenBack.get(m.id) } : {}),
            })),
            history: events.filter((e) => e.conversation_id === c.id)
                .map((e) => ({ kind: e.kind, doctorListingId: e.practitioner_id, at: iso(e.at) })),
        })),
        summaries: summaries.map((s) => ({
            id: s.id,
            listingId: s.provider_id,
            startedAt: iso(s.created_at),
            entries: entries.filter((e) => e.summary_id === s.id).map((e) => ({
                id: e.id, section: e.section, kind: e.kind, text: e.body, messageId: e.message_id,
                onset: e.onset, onsetMonthOnly: e.onset_month_only, endedOn: e.ended_on,
                writtenBy: e.author_role === 'doctor' ? 'a doctor' : 'the front desk',
                replacesId: e.replaces_id, at: iso(e.created_at),
                checkedByDoctors: e.checks, lastCheckedAt: iso(e.last_checked_at),
            })),
        })),
        appointments,
        consents: consents.map((c) => ({ kind: c.kind, notice: c.notice_version, language: c.language, at: iso(c.at) })),
        alertContacts: alertContacts.map((a) => ({ channel: a.channel, value: a.value, addedAt: iso(a.created_at) })),
        // An alert sent to the test recipient while trying alerts out never reached `to`.
        alertsSentToYou: alerts.map((a) => ({ conversationId: a.conversation_id, appointmentId: a.appointment_id, reason: a.reason, channel: a.channel, to: a.destination, at: iso(a.created_at), sentAt: iso(a.sent_at), sentToTestRecipientInstead: a.sent_test })),
        deletionRequests: erasures.map((e) => ({ requestedAt: iso(e.requested_at), dueAt: iso(e.due_at), cancelledAt: iso(e.cancelled_at), completedAt: iso(e.completed_at) })),
    };
}

/** Where this person's deletion request stands: the open one, or null. */
export async function readErasure(tx: Tx) {
    const row = (await tx.query<{ requested_at: Date; due_at: Date }>(
        `select requested_at, due_at from messaging.erasure_requests
          where user_id = messaging.app_user() and cancelled_at is null and completed_at is null`,
    )).rows[0];
    const days = (await tx.query<{ d: number }>("select extract(day from messaging.erasure_delay())::int as d")).rows[0]!.d;
    return { erasure: row ? { requestedAt: iso(row.requested_at), dueAt: iso(row.due_at) } : null, delayDays: days };
}

/**
 * Ask for deletion in 7 days (asking again changes nothing). Audited. Appointments still ahead are called off
 * now; `tell` holds one per clinic, and one per doctor, to be told once this is stored.
 */
export async function requestErasure(tx: Tx, ctx: RequestContext, requestId: string) {
    let tell: Awaited<ReturnType<typeof calledOffByErasure>> = { clinics: [], doctors: [] };
    if (!(await readErasure(tx)).erasure) {
        await tx.query('select messaging.request_erasure()');
        await audit(tx, ctx, requestId, 'patient.erasure_request', { patientUserId: ctx.userId });
        tell = await calledOffByErasure(tx, ctx, requestId);
    }
    return { answer: await readErasure(tx), tell };
}

/** Cancel an open request. Audited when there was one. */
export async function cancelErasure(tx: Tx, ctx: RequestContext, requestId: string) {
    const cancelled = (await tx.query<{ ok: boolean }>('select messaging.cancel_erasure() as ok')).rows[0]?.ok ?? false;
    if (cancelled) await audit(tx, ctx, requestId, 'patient.erasure_cancel', { patientUserId: ctx.userId });
    return { cancelled, ...(await readErasure(tx)) };
}
