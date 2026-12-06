import { supabase } from './supabase';
import { pingClaimEmails } from './claims';
import { submitPayload, type DoctorDraft } from './addDoctorRules';

export * from './addDoctorRules';

/**
 * Adding a doctor and sending them their profile link (/add-doctor and
 * /admin → Added doctors). Every call is refused by the database for anyone
 * not in public.app_admins (migration 0068). The rules live in addDoctorRules.ts.
 */

export interface LookupHit {
    id: string; name: string; city: string | null; country: string | null; region: string | null;
    specialty: string[] | null; status: string; claimed: boolean; by_link: boolean; score: number;
}
export type SubmitResult =
    | { status: 'ok'; request_id: string; provider_id: string; repeat?: boolean }
    | { status: 'duplicate'; provider_id: string; name: string };

export type DoctorStatus = 'to_check' | 'queued' | 'sent' | 'hidden';
export interface DoctorRequest {
    id: string; created_at: string; kind: 'new' | 'existing'; status: DoctorStatus; requester_email: string | null;
    provider_id: string | null; doctor_name: string; send_to: string | null; doctoralia_url: string | null;
    notes: string | null; sent_at: string | null; sent_to: string | null; sent_via: 'email' | 'manual' | null;
    review_note: string | null; claimed: boolean;
    /** What the listing shows right now. */
    listing: {
        name: string; specialty: string[] | null; city: string | null; country: string | null; region: string | null;
        address: string | null; phone: string | null; email: string | null; website: string | null;
        languages: string[] | null; status: string;
    } | null;
    /** What our own Doctoralia import holds for the pasted link, if anything. */
    record: { name: string; specializations: string[] | null; languages: string[] | null; same_listing: boolean } | null;
    /** The latest automatic e-mail. */
    mail: { to: string; created_at: string; sent_at: string | null; attempts: number; last_error: string | null } | null;
}
export interface DoctorRequests {
    counts: Record<DoctorStatus, number>;
    items: DoctorRequest[];
}
export type DoctorFix = Partial<Record<'name' | 'city' | 'address' | 'phone' | 'email' | 'website', string>> & { specialty?: string[]; languages?: string[] };

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data as T;
}

export const lookupDoctor = (q: { name?: string; phone?: string; email?: string; doctoraliaUrl?: string }) =>
    rpc<LookupHit[]>('admin_doctor_lookup', {
        p_name: q.name?.trim() || null, p_phone: q.phone?.trim() || null,
        p_email: q.email?.trim() || null, p_doctoralia: q.doctoraliaUrl?.trim() || null,
    }).then((r) => r ?? []);

export async function submitDoctor(d: DoctorDraft, allowDuplicate = false): Promise<SubmitResult> {
    const point = await geocode(d);
    return rpc<SubmitResult>('admin_doctor_submit', { p: submitPayload(d, point, allowDuplicate) });
}

/** The doctor is already listed: open a request for that listing, to check it and send the link. */
export const openExisting = (providerId: string, email: string, doctoraliaUrl: string) =>
    rpc<SubmitResult>('admin_doctor_submit', { p: { kind: 'existing', provider_id: providerId, email: email.trim() || null, doctoralia_url: doctoraliaUrl.trim() || null } });

export const fetchDoctorRequests = (id?: string) => rpc<DoctorRequests>('admin_doctor_requests', { p_id: id ?? null });
export const updateDoctorRequest = (id: string, fix: DoctorFix) => rpc<null>('admin_doctor_request_update', { p_id: id, p: fix });
export const decideDoctorRequest = (id: string, action: 'hide' | 'relive', note?: string) =>
    rpc<DoctorStatus>('admin_doctor_request_decide', { p_id: id, p_action: action, p_note: note?.trim() || null });

/** Queue the e-mail to the doctor and wait for the send attempt, so the screen can say how it went. */
export async function sendDoctorLink(id: string, to: string): Promise<void> {
    await rpc<DoctorStatus>('admin_doctor_request_send', { p_id: id, p_to: to.trim(), p_manual: false });
    await pingClaimEmails();
}
/** The admin sent it themselves (own mail, WhatsApp). */
export const markSentByHand = (id: string, to: string) =>
    rpc<DoctorStatus>('admin_doctor_request_send', { p_id: id, p_to: to.trim() || null, p_manual: true });

/**
 * Best-effort address → map pin with the Maps SDK the site already loads (the
 * same approach as the /borderhealth listing form). No answer inside the two
 * border regions within 4 s means null, and the database uses the city centre.
 */
async function geocode(d: DoctorDraft): Promise<{ lat: number; lng: number } | null> {
    if (!d.address.trim()) return null;
    const attempt = (async () => {
        const [{ importLibrary }, { MAPS_API_KEY }] = await Promise.all([
            import('@googlemaps/js-api-loader'),
            import('./googleMaps'),
        ]);
        if (!MAPS_API_KEY) return null;
        const lib = await importLibrary('geocoding');
        const { results } = await new lib.Geocoder().geocode({
            address: `${d.address}, ${d.city}`,
            componentRestrictions: { country: d.country },
        });
        const loc = results[0]?.geometry.location;
        if (!loc) return null;
        const lat = loc.lat();
        const lng = loc.lng();
        if (lat < 25 || lat > 35 || lng < -118 || lng > -100) return null;
        return { lat, lng };
    })().catch(() => null);
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000));
    return Promise.race([attempt, timeout]);
}

/**
 * Keys that let an admin add doctors by telling Claude (migration 0071, api/add-doctor-mcp.ts,
 * docs/add-doctor-claude.md). The database keeps only a hash of a key; it is shown once.
 */
export const CONNECTOR_URL = 'https://www.medsociety.one/mcp/admin';
export interface ConnectorKey {
    id: string; admin_email: string; label: string; key_hint: string; created_at: string; expires_at: string;
    last_used_at: string | null; revoked_at: string | null; state: 'active' | 'expired' | 'revoked'; added_24h: number;
}
export const listConnectorKeys = () => rpc<ConnectorKey[]>('admin_connector_keys').then((r) => r ?? []);
export const createConnectorKey = (label: string) => rpc<{ id: string; key: string; expires_at: string }>('admin_connector_key_create', { p_label: label.trim() });
export const revokeConnectorKey = (id: string) => rpc<null>('admin_connector_key_revoke', { p_id: id });
