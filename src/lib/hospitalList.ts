import { supabase } from './supabase';
import { errorText } from './addDoctorRules';
import type { ListRow, LoadRow, RowCheck } from './hospitalListRules';

export * from './hospitalListRules';

/** Loading a hospital's list of doctors. The database refuses anyone not in public.app_admins (migration 0096). */

export interface LoadedList {
    id: string; sent_by: string; rows_in_list: number; linked: number; waiting: number; created: number;
    loaded_at: string; loaded_by: string | null; undone_at: string | null;
}
export interface HospitalLists { active: number; waiting: number; limit: number; lists: LoadedList[] }
export interface LoadResult {
    run_id: string; linked: number; waiting: number; created: number; already: number;
    refused: { row: number; why: string }[]; repeat?: boolean;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data as T;
}

export const fetchHospitalLists = (clinic: string) => rpc<HospitalLists>('admin_hospital_lists', { p_clinic: clinic });
export const fetchKnownDoctors = (clinic: string) =>
    rpc<{ name: string; specialty: string | null; cedula: string | null }[]>('admin_hospital_list_known', { p_clinic: clinic });

/** The dry run, 50 rows a call so a long list stays well inside the database's time limit. */
export async function checkList(clinic: string, rows: ListRow[]): Promise<RowCheck[]> {
    const out: RowCheck[] = [];
    for (let i = 0; i < rows.length; i += 50) {
        out.push(...await rpc<RowCheck[]>('admin_hospital_list_check', {
            p_clinic: clinic, p_rows: rows.slice(i, i + 50).map((r) => ({ row: r.row, name: r.name, cedula: r.cedula })),
        }));
    }
    return out;
}
export const loadList = (run: string, clinic: string, sentBy: string, total: number, rows: LoadRow[]) =>
    rpc<LoadResult>('admin_hospital_list_load', { p_run: run, p_clinic: clinic, p_sent_by: sentBy, p_total: total, p_rows: rows });
export const undoList = (run: string) => rpc<{ removed: number; hidden: number }>('admin_hospital_list_undo', { p_run: run });

const ERRORS: [RegExp, string][] = [
    [/PGRST202|Could not find the function|function .* does not exist/i, 'Hospital lists aren’t available yet: apply migration 0096 in supabase/migrations.'],
    [/not_a_clinic/, 'That listing is not a published clinic or hospital page.'],
    [/not_in_mexico/, 'Only hospitals in Mexico for now.'],
    [/need_sender/, 'Say who at the hospital sent the list.'],
    [/already_undone/, 'That list was already undone.'],
];
export const listError = (message: string): string => ERRORS.find(([re]) => re.test(message))?.[1] ?? errorText(message);
