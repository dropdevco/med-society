import { supabase } from './supabase';
import { pingClaimEmails } from './claims';
import type { Decision, Queue } from './listingReviewRules';

export * from './listingReviewRules';

/** Publishing and declining new listings. The database refuses anyone not in public.app_admins (migration 0099). */

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data as T;
}

export const fetchListingQueue = () => rpc<Queue>('admin_listing_queue');

/** `saw` is the status on screen: the database refuses if it changed. Then sends the e-mail it queued. */
export async function decideListing(provider: string, decision: Decision, saw: string, reason = ''): Promise<string | null> {
    const out = await rpc<{ tells: string | null }>('admin_listing_decide', { p_provider: provider, p_decision: decision, p_saw: saw, p_reason: reason.trim() || null });
    void pingClaimEmails();
    return out.tells;
}

/** The latest decision on a listing the signed-in person manages, for their dashboard. */
export const fetchMyListingReview = (provider: string) =>
    rpc<{ decision: Decision; reason: string | null } | null>('listing_review_mine', { p_provider: provider });
