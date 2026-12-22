import { supabase } from './supabase';
import type { Fields } from './listingCorrectionRules';

export * from './listingCorrectionRules';

/** Correcting a listing, with its history. The database refuses anyone not in public.app_admins (migration 0098). */

export interface Correction {
    id: string; provider_id: string; name: string; city: string | null;
    before: Partial<Fields>; after: Partial<Fields>; note: string | null;
    by: string; changed_at: string; is_undo: boolean; undone_at: string | null; stands: boolean;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data as T;
}

export const correctListing = (provider: string, was: Fields, set: Partial<Fields>, note: string) =>
    rpc<string>('admin_listing_correct', { p_provider: provider, p_was: was, p_set: set, p_note: note.trim() || null });
export const undoCorrection = (id: string) => rpc<string>('admin_listing_undo', { p_correction: id });
/** One listing's corrections, or the latest on any listing. */
export const fetchCorrections = (provider: string | null, lim = 20) =>
    rpc<Correction[]>('admin_listing_corrections', { p_provider: provider, lim });
