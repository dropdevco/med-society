/**
 * The AI trip planner on the site (docs/roadmap/ai-trip-planner.md). The model
 * is called on our server (api/agent.ts route=trip-plan), never from the
 * browser. A proposal is saved as pending (migration 0066); accepting it
 * writes the chosen changes through apply_trip_proposal, as the traveller.
 */
import { supabase } from './supabase';
import { TRIPS_ON } from '../utils/trips';
import type { PlanAsk, Proposal } from '../utils/tripPlan';

/** On in builds with VITE_TRIP_AI=on (and My trips on). Needs migration 0066 and TRIP_AI=on on the server. */
export const TRIP_AI_ON = TRIPS_ON && import.meta.env?.VITE_TRIP_AI === 'on';

/**
 * The consent page for AI assistants (/oauth/consent). Keep it off: a Supabase
 * OAuth token has the same access as the traveller's own sign-in, so an allowed
 * app could go past our MCP tools. See "Account connections" in
 * docs/roadmap/ai-trip-planner.md before turning this or TRIP_AI_ACCOUNT on.
 */
export const TRIP_AI_ACCOUNT_ON = TRIP_AI_ON && import.meta.env?.VITE_TRIP_AI_ACCOUNT === 'on';

export interface PlanResult { proposal_id: string; source: 'ai' | 'rules'; trip_id: string | null; proposal: Proposal }
export class PlanError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
}

function db() {
    if (!supabase) throw new Error('not configured');
    return supabase;
}

export async function requestPlan(input: { trip_id: string | null; message: string; ask: Partial<PlanAsk>; lang: string }): Promise<PlanResult> {
    const token = (await db().auth.getSession()).data.session?.access_token;
    if (!token) throw new PlanError('sign_in', 'sign in');
    const res = await fetch('/api/agent?route=trip-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...input, lang: input.lang.startsWith('es') ? 'es' : 'en' }),
    });
    const j = await res.json().catch(() => null) as { ok?: boolean; data?: PlanResult; error?: { code?: string; message?: string } } | null;
    if (!res.ok || !j?.ok || !j.data) throw new PlanError(j?.error?.code ?? 'failed', j?.error?.message ?? 'failed');
    return j.data;
}

/** Writes the chosen changes (indexes into ops; all when omitted). Returns the trip's id. */
export async function applyProposal(id: string, chosen?: number[]): Promise<string> {
    const r = await db().rpc('apply_trip_proposal', { p_id: id, p_ops: chosen ?? null });
    if (r.error) throw r.error;
    return r.data as string;
}

export async function dismissProposal(id: string) {
    const r = await db().from('trip_proposals').update({ status: 'dismissed' }).eq('id', id);
    if (r.error) throw r.error;
}

export interface SavedProposal { id: string; trip_id: string | null; via: 'site' | 'mcp'; created_at: string; summary: string; new_trip: Proposal['new_trip']; ops: Proposal['ops'] }
const COLS = 'id, trip_id, via, created_at, summary, new_trip, ops';

/** Proposals still waiting, for one trip (or, with null, for new trips), newest first. */
export async function pendingProposals(tripId: string | null): Promise<SavedProposal[]> {
    let q = db().from('trip_proposals').select(COLS).eq('status', 'pending').order('created_at', { ascending: false }).limit(10);
    q = tripId ? q.eq('trip_id', tripId) : q.is('trip_id', null);
    const r = await q;
    if (r.error) throw r.error;
    return (r.data ?? []) as SavedProposal[];
}

export const asProposal = (s: SavedProposal): Proposal => ({ summary: s.summary, new_trip: s.new_trip, ops: s.ops ?? [], dropped: [] });
