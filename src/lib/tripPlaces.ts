/**
 * Where a trip's things are, for its map (My trips T3). Only read when the map
 * is opened, so a trip page costs no map or data calls until then.
 *
 *   hotels   matched by name to our hotels list (booked or typed in)
 *   visits   the clinic's listing, when the visit came from one
 *   airports the four we serve, from the flight legs
 *   crossings the region's border crossings, always, as landmarks
 *
 * Things typed in with only an address aren't placed: that would need a paid
 * geocoding call per item.
 */
import { supabase } from './supabase';
import { listHotels } from './hotelRead';
import { BORDER_CROSSINGS, kmBetween } from '../utils/borderCrossings';
import type { Entry, ItemKind, RegionId } from '../utils/itinerary';

export interface Place { key: string; lat: number; lng: number; label: string; kind: ItemKind | 'airport' | 'border' }

const AIRPORT_AT: Record<string, { lat: number; lng: number; region: RegionId }> = {
    TIJ: { lat: 32.5411, lng: -116.97, region: 'sandiego-tijuana' },
    SAN: { lat: 32.7338, lng: -117.1933, region: 'sandiego-tijuana' },
    CJS: { lat: 31.6361, lng: -106.4289, region: 'elpaso-juarez' },
    ELP: { lat: 31.8072, lng: -106.3776, region: 'elpaso-juarez' },
};

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export async function tripPlaces(region: RegionId, entries: Entry[], lang: 'en' | 'es'): Promise<Place[]> {
    const out: Place[] = [];
    const seen = new Set<string>();
    const add = (p: Place) => { if (!seen.has(p.key)) { seen.add(p.key); out.push(p); } };

    const hotelTitles = [...new Set(entries.filter((e) => e.kind === 'hotel' && !e.cancelled && e.title).map((e) => e.title))];
    if (hotelTitles.length) {
        const hotels = (await Promise.all([listHotels(region, 'MX').catch(() => []), listHotels(region, 'US').catch(() => [])])).flat();
        for (const title of hotelTitles) {
            const h = hotels.find((x) => norm(x.name) === norm(title)) ?? hotels.find((x) => norm(title).includes(norm(x.name)) || norm(x.name).includes(norm(title)));
            if (h) add({ key: `hotel:${h.id}`, lat: h.lat, lng: h.lng, label: h.name, kind: 'hotel' });
        }
    }

    const providerIds = [...new Set(entries.map((e) => e.item.provider_id).filter((x): x is string => Boolean(x)))];
    if (providerIds.length && supabase) {
        const { data } = await supabase.from('providers').select('id, name, lat, lng').in('id', providerIds.slice(0, 20));
        for (const p of (data ?? []) as { id: string; name: string; lat: number | null; lng: number | null }[]) {
            if (p.lat != null && p.lng != null) add({ key: `visit:${p.id}`, lat: p.lat, lng: p.lng, label: p.name, kind: 'visit' });
        }
    }

    for (const e of entries) {
        for (const code of e.leg ? [e.leg.from, e.leg.to] : []) {
            const a = AIRPORT_AT[code];
            if (a && a.region === region) add({ key: `airport:${code}`, lat: a.lat, lng: a.lng, label: code, kind: 'airport' });
        }
    }
    for (const c of BORDER_CROSSINGS.filter((x) => x.region === region)) {
        add({ key: `border:${c.id}`, lat: c.lat, lng: c.lng, label: c.name[lang], kind: 'border' });
    }
    return out;
}

/** Straight-line distance from each placed hotel to each placed clinic, nearest first. */
export function hotelToClinic(places: Place[]): { hotel: string; clinic: string; km: number }[] {
    const hotels = places.filter((p) => p.kind === 'hotel');
    const clinics = places.filter((p) => p.kind === 'visit');
    return hotels.flatMap((h) => clinics.map((c) => ({ hotel: h.label, clinic: c.label, km: kmBetween(h, c) }))).sort((a, b) => a.km - b.km);
}
