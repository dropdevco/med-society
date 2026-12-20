import { supabase } from './supabase';

/**
 * Patient reviews (docs/patient-reviews.md, migration 0090). Everything the
 * browser does with them goes through the functions below; nothing reads the
 * tables. Off in builds without VITE_REVIEWS=on.
 */

/** Patient reviews are shown, written and checked only in builds with VITE_REVIEWS=on (needs migration 0090). */
export const REVIEWS_ON = import.meta.env?.VITE_REVIEWS === 'on';

export type ReviewStatus = 'pending' | 'published' | 'rejected';
export type ReviewReason = 'private_info' | 'insult' | 'not_a_visit' | 'advert' | 'unreadable' | 'other_person';
export const REVIEW_REASONS: ReviewReason[] = ['private_info', 'insult', 'not_a_visit', 'advert', 'unreadable', 'other_person'];
export type ReportReason = 'private_info' | 'insult' | 'not_a_patient' | 'advert' | 'other';
export const REPORT_REASONS: ReportReason[] = ['private_info', 'insult', 'not_a_patient', 'advert', 'other'];

export interface PublicReview {
    id: string;
    author_label: string | null;
    rating: number;
    body: string;
    language: 'en' | 'es';
    published_at: string | null;
    visit_month: string | null;
    visit_confirmed: boolean;
    reply_body: string | null;
    reply_at: string | null;
    /** The writer edited the review after this reply was written. */
    reply_outdated: boolean;
}
export interface ReviewSummary { average: number | null; review_count: number }
export interface MyReviewForListing {
    id: string;
    rating: number;
    body: string;
    author_name: string;
    show_name: boolean;
    visit_month: string | null;
    language: 'en' | 'es';
    status: ReviewStatus;
    reject_reason: ReviewReason | null;
    /** Pass back as received; see admin decisions. */
    updated_at: string;
}
export interface MyReviewRow {
    id: string;
    provider_id: string;
    provider_name: string;
    rating: number;
    body: string;
    visit_month: string | null;
    status: ReviewStatus;
    reject_reason: ReviewReason | null;
    published_at: string | null;
    updated_at: string;
    reply_body: string | null;
    reply_at: string | null;
}
export interface OwnerReview {
    id: string;
    author_label: string | null;
    rating: number;
    body: string;
    language: 'en' | 'es';
    visit_month: string | null;
    visit_confirmed: boolean;
    published_at: string | null;
    reply_body: string | null;
    reply_status: ReviewStatus | null;
    reply_reject_reason: ReviewReason | null;
    reply_at: string | null;
    reported: boolean;
    /** The writer edited the review after this reply was written. */
    reply_outdated: boolean;
}
export interface SubmitInput {
    providerId: string;
    rating: number;
    body: string;
    name: string;
    showName: boolean;
    /** "YYYY-MM-01" or null. */
    visitMonth: string | null;
    language: 'en' | 'es';
}

export type AdminView = 'waiting' | 'replies' | 'reported' | 'all';
export interface AdminReviewRow {
    id: string;
    provider_id: string;
    provider_name: string;
    provider_city: string | null;
    author_name: string;
    show_name: boolean;
    rating: number;
    body: string;
    language: 'en' | 'es';
    visit_month: string | null;
    visit_confirmed: boolean;
    status: ReviewStatus;
    reject_reason: ReviewReason | null;
    created_at: string;
    /** Pass back as received when deciding on the review text. */
    updated_at: string;
    published_at: string | null;
    reply_body: string | null;
    reply_status: ReviewStatus | null;
    reply_reject_reason: ReviewReason | null;
    /** Pass back as received when deciding on the reply text. */
    reply_at: string | null;
    writer_account_created_at: string | null;
    writer_reviews: number;
    reports: { reason: ReportReason; note: string | null; created_at: string }[];
}
export interface AdminReviews {
    counts: { waiting: number; replies: number; reported: number; failed_emails: number };
    rows: AdminReviewRow[];
}

/** The error codes the database raises as the exception message, plus `changed` for an admin decision on text edited since it was loaded. */
export const REVIEW_ERRORS = [
    'sign_in', 'confirm_email', 'not_found', 'own_listing', 'too_many', 'bad_rating', 'bad_body', 'bad_name',
    'bad_month', 'bad_language', 'bad_reason', 'not_owner', 'admins_only', 'changed',
] as const;
export type ReviewError = (typeof REVIEW_ERRORS)[number] | 'unknown';

export function reviewErrorCode(message: string): ReviewError {
    return REVIEW_ERRORS.find((c) => message.includes(c)) ?? 'unknown';
}
/** The i18n key of an error's text (under patientReviews). */
export const reviewErrorKey = (code: ReviewError): string => `patientReviews.err.${code}`;

/** A failed call, with the code the page maps to a message. */
export class ReviewCallError extends Error {
    code: ReviewError;
    constructor(message: string) {
        super(message);
        this.code = reviewErrorCode(message);
    }
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    if (!supabase) throw new ReviewCallError('unknown');
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new ReviewCallError(error.message);
    return data as T;
}

/**
 * Asks api/review-notify to send whatever the database just queued. Fire and
 * forget: if it fails, the daily cron sends the e-mail instead. No e-mail ever
 * carries the review text, and nothing is sent from here.
 */
export async function pingReviewMail(): Promise<void> {
    if (!supabase) return;
    try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        await fetch('/api/review-notify', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, keepalive: true });
    } catch { /* the cron catches it */ }
}

/* ── The profile ── */

export const fetchPublicReviews = (providerId: string, limit = 20) =>
    call<PublicReview[]>('patient_reviews_public', { p_provider: providerId, p_limit: limit });

export async function fetchReviewSummary(providerId: string): Promise<ReviewSummary> {
    const rows = await call<ReviewSummary[] | ReviewSummary | null>('patient_reviews_summary', { p_provider: providerId });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return { average: row?.average != null ? Number(row.average) : null, review_count: Number(row?.review_count ?? 0) };
}

/* ── The writer ── */

export async function fetchMyReview(providerId: string): Promise<MyReviewForListing | null> {
    const rows = await call<MyReviewForListing[] | MyReviewForListing | null>('my_review', { p_provider: providerId });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return row ? { ...row, rating: Number(row.rating) } : null;
}

export async function submitReview(input: SubmitInput): Promise<string> {
    const id = await call<string>('submit_patient_review', {
        p_provider: input.providerId,
        p_rating: input.rating,
        p_body: input.body.trim(),
        p_author_name: input.name.trim(),
        p_show_name: input.showName,
        p_visit_month: input.visitMonth,
        p_language: input.language,
    });
    void pingReviewMail();
    return id;
}

export const deleteMyReview = (id: string) => call<boolean>('delete_my_review', { p_id: id });
export const fetchMyReviews = () => call<MyReviewRow[]>('my_reviews', {});

/* ── The doctor ── */

export const fetchOwnerReviews = (providerId: string) => call<OwnerReview[]>('owner_reviews', { p_provider: providerId });

/** An empty body removes the reply. */
export async function saveReply(id: string, body: string): Promise<void> {
    await call<void>('owner_review_reply', { p_id: id, p_body: body.trim() || null });
    void pingReviewMail();
}

export const reportReview = (id: string, reason: ReportReason, note: string) =>
    call<void>('report_review', { p_id: id, p_reason: reason, p_note: note.trim() || null });

/* ── The team ── */

export const fetchAdminReviews = (view: AdminView = 'waiting', limit = 200) =>
    call<AdminReviews>('admin_reviews', { p_view: view, p_limit: limit });

/**
 * `seen` is the row's `updated_at`, exactly as received and as a string: the
 * database refuses the decision (`changed`) if the text was edited since.
 */
export async function decideReview(id: string, decision: 'publish' | 'reject', reason: ReviewReason | null, seen: string): Promise<void> {
    await call<void>('admin_review_decide', { p_id: id, p_decision: decision, p_reason: reason, p_seen: seen });
    void pingReviewMail();
}

/** `seen` is the row's `reply_at`, exactly as received. */
export async function decideReply(id: string, decision: 'publish' | 'reject', reason: ReviewReason | null, seen: string | null): Promise<void> {
    await call<void>('admin_review_reply_decide', { p_id: id, p_decision: decision, p_reason: reason, p_seen: seen });
    void pingReviewMail();
}

export const resolveReports = (id: string) => call<void>('admin_review_reports_resolve', { p_id: id });
