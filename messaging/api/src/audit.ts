// The audit log: one row per read or write of patient information, written in the same
// transaction as the work, so a request that fails leaves no row and a request that
// succeeds always has one. IDs only, never text. The API can add rows, never read them.
import type { RequestContext } from './context.js';
import type { Tx } from './db.js';

export type AuditAction =
    | 'conversation.list' | 'conversation.open' | 'conversation.create' | 'conversation.overview'
    | 'conversation.connect_doctor' | 'conversation.disconnect_doctor' | 'conversation.set_status'
    | 'conversation.mark_read' | 'message.create' | 'message.take_back' | 'message.flag' | 'conversation.ask_done'
    | 'summary.open' | 'summary.history' | 'summary.add_entry' | 'summary.check_entry'
    | 'alerts.open' | 'alerts.contact_add' | 'alerts.contact_remove' | 'alerts.contact_urgent'
    | 'consent.give' | 'consent.withdraw'
    | 'patient.export' | 'patient.erasure_request' | 'patient.erasure_cancel'
    | 'appointment.ask' | 'appointment.confirm' | 'appointment.decline' | 'appointment.cancel' | 'booking.settings'
    | 'booking.google_connect' | 'booking.google_disconnect' | 'booking.google_match'
    | 'doctor.google_connect' | 'doctor.google_disconnect' | 'doctor.google_choose'
    | 'access.refused';

export interface AuditIds {
    conversationId?: string | null;
    messageId?: string | null;
    summaryId?: string | null;
    appointmentId?: string | null;
    providerId?: string | null;
    /** Whose information it was, when no conversation, summary or appointment is named (the database works it out from those, and they win). */
    patientUserId?: string | null;
    /** access.refused only: the route and the status, never a value from the request. */
    detail?: string | null;
}

export async function audit(tx: Tx, ctx: RequestContext, requestId: string, action: AuditAction, ids: AuditIds = {}): Promise<void> {
    await tx.query(
        `insert into messaging.audit_log (actor_user_id, action, conversation_id, message_id, summary_id, provider_id, request_id, patient_user_id, detail, appointment_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [ctx.userId, action, ids.conversationId ?? null, ids.messageId ?? null, ids.summaryId ?? null, ids.providerId ?? null, requestId,
            ids.patientUserId ?? null, ids.detail ?? null, ids.appointmentId ?? null],
    );
}

/**
 * The conversations a list just showed (names, a line of the last message, a reason): each is
 * recorded under its patient, at most once an hour per person (audit_list() in the database).
 */
export async function auditList(tx: Tx, requestId: string, conversationIds: string[], action: 'conversation.list' | 'conversation.open' = 'conversation.list'): Promise<void> {
    if (conversationIds.length === 0) return;
    await tx.query('select messaging.audit_list($1::uuid[], $2, $3)', [conversationIds, requestId, action]);
}
