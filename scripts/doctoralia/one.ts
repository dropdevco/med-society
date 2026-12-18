/**
 * Fill ONE existing listing as fully as the bulk importer fills the rest:
 * the doctor's public Doctoralia profile (read once) plus a Google Places
 * lookup. Use it right after a listing is added by hand (/add-doctor, the
 * Claude connector, an SQL insert), so the doctor's claim link opens on a page
 * that already has a photo, address, services, insurers and reviews.
 *
 *   npx tsx scripts/doctoralia/one.ts <provider-id> [<doctoralia-profile-url>]            # dry run
 *   npx tsx scripts/doctoralia/one.ts <provider-id> [<doctoralia-profile-url>] --commit   # write
 *
 * Flags: --html=<file>   parse a profile page already saved on disk (no request)
 *        --city=tijuana  only changes where local run files go
 *
 * Run it from the repository root: .env.local is read from the current folder.
 *
 * Rules it keeps (same as load.ts promote/details):
 *  - Fills BLANKS only. A value already on the listing is never overwritten;
 *    a city-name-only address and the city-centre pin count as blank.
 *  - `languages` is not touched: its UPDATE trigger would mark scraped
 *    languages as confirmed by the doctor.
 *  - A Google match counts only when it is the doctor's own listing
 *    ('entity'). A hospital switchboard ('venue') is reported, never published.
 *  - The profile page is fetched once, as MedSocietyBot, with no retry loop. If
 *    the site refuses, it stops: no other user agent, no workaround (ADR 0002).
 *  - Nothing is e-mailed, and no contact detail is invented.
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { OUT_DIR, PROFILES_FILE } from './config';
import { parseProfile } from './parse';
import { priceFromOf, servicesOf } from './backfill-services';
import { mapSpecialties } from './specialties';
import { bestEmail, detailsRow, distanceMeters, formatAddress, isPlaceholder, nameSimilarity, ownWebsite, primaryAddress } from './load';
import type { DoctoraliaProfile, IndexEntry } from './types';

const argv = process.argv.slice(2);
const commit = argv.includes('--commit');
const htmlFile = argv.find((a) => a.startsWith('--html='))?.split('=')[1];
const positional = argv.filter((a) => !a.startsWith('--'));
const [providerId, profileUrl] = positional;

const BOT_UA = 'MedSocietyBot/1.0 (+https://www.medsociety.one)';
const MAX_MATCH_DISTANCE_M = 250;
const MIN_ENTITY_SIMILARITY = 0.6;
/** A listing made by hand sits on its city's centre; a real address is within this of it. */
const MAX_FROM_CITY_CENTRE_M = 60_000;

function loadEnv() {
  const out: Record<string, string> = { ...process.env } as Record<string, string>;
  for (const file of ['.env.local', '.env']) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf-8').split(/\r?\n/)) {
      if (!line || line.trimStart().startsWith('#')) continue;
      const i = line.indexOf('=');
      if (i < 0) continue;
      out[line.slice(0, i).trim()] ??= line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const env = loadEnv();
if (!providerId || !/^[0-9a-f-]{36}$/i.test(providerId)) {
  console.error('usage: npx tsx scripts/doctoralia/one.ts <provider-id> [<doctoralia-profile-url>] [--commit]');
  process.exit(1);
}
if (!env.VITE_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('✖ VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local in the current folder).');
  process.exit(1);
}
const db = createClient(env.VITE_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
const GOOGLE_KEY = env.VITE_GOOGLE_MAPS_API_KEY;

// ── Doctoralia: one page, read once ──────────────────────────────────────────

const slugify = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function readDoctoralia(): Promise<DoctoraliaProfile | null> {
  let html: string;
  let url = profileUrl ?? '';
  if (htmlFile) {
    html = fs.readFileSync(htmlFile, 'utf-8');
    console.log(`  Doctoralia: parsing saved page ${path.basename(htmlFile)} (no request made)`);
  } else if (profileUrl) {
    const u = new URL(profileUrl);
    if (!/(^|\.)doctoralia\.com\.mx$/.test(u.hostname) || !/^\/perfil\/[a-z0-9-]+\/?$/.test(u.pathname)) {
      console.error('  ✖ expected a https://www.doctoralia.com.mx/perfil/<slug> link');
      process.exit(1);
    }
    url = `https://www.doctoralia.com.mx${u.pathname.replace(/\/$/, '')}`;
    const res = await fetch(url, { headers: { 'User-Agent': BOT_UA, 'Accept-Language': 'es-MX,es;q=0.9' } });
    if (!res.ok) {
      console.warn(`  ⚠ Doctoralia answered ${res.status}. Not retrying and not changing how we ask; continuing with Google only.`);
      return null;
    }
    html = await res.text();
    console.log('  Doctoralia: fetched the profile once');
  } else {
    console.log('  Doctoralia: no link given, using Google only');
    return null;
  }

  const id = html.match(/data-doctor-id="(\d+)"/)?.[1];
  if (!id) {
    console.warn('  ⚠ could not find the Doctoralia id on that page (clinic page, or the layout changed). Google only.');
    return null;
  }
  const entry: IndexEntry = {
    doctoraliaId: id, entityType: 'doctor', name: '', url, foundUnderSlugs: [], specializationNames: [],
    ratingFromListing: null, reviewCountFromListing: null, cities: [], isOnlineOnly: false,
    isPromoted: false, hasPhoto: false, hasCalendar: false,
  };
  const p = parseProfile(html, entry);
  // A profile page has no listing slug; the doctor's own specialty names map the same way.
  p.foundUnderSlugs = p.specializations.map(slugify);
  p.mappedSpecialties = mapSpecialties(p.foundUnderSlugs);
  p.scrapedAt = new Date().toISOString();
  return p;
}

// ── Google Places ────────────────────────────────────────────────────────────

interface Place {
  place_id?: string;
  name?: string;
  formatted_address?: string;
  geometry?: { location?: { lat?: number; lng?: number } };
  international_phone_number?: string;
  website?: string;
  rating?: number;
  user_ratings_total?: number;
}
interface PlacesReply {
  status?: string;
  error_message?: string;
  results?: Place[];
  result?: Place;
}

interface GoogleHit {
  matchType: 'entity' | 'venue' | 'none';
  score: number;
  distance: number | null;
  place: Place | null;
}

async function places(kind: 'textsearch' | 'details', qs: Record<string, string>) {
  const url = `https://maps.googleapis.com/maps/api/place/${kind}/json?${new URLSearchParams({ ...qs, key: GOOGLE_KEY! })}`;
  const json = (await (await fetch(url)).json()) as PlacesReply;
  if (json.status === 'OVER_QUERY_LIMIT' || json.status === 'REQUEST_DENIED') {
    throw new Error(`Places API ${json.status}: ${json.error_message ?? 'no detail'}`);
  }
  return json;
}

function best(results: Place[], target: string, near: { lat: number; lng: number } | null) {
  let top: { placeId: string; score: number; distance: number | null } | null = null;
  for (const r of results ?? []) {
    const lat = r?.geometry?.location?.lat;
    const lng = r?.geometry?.location?.lng;
    if (!r?.place_id || typeof lat !== 'number' || typeof lng !== 'number') continue;
    const distance = near ? distanceMeters(near.lat, near.lng, lat, lng) : null;
    if (distance !== null && distance > MAX_MATCH_DISTANCE_M) continue;
    // Without a real address to anchor on, ask for a stronger name match.
    const score = nameSimilarity(target, r.name ?? '');
    if (score < (near ? MIN_ENTITY_SIMILARITY : 0.8)) continue;
    if (!top || score > top.score) top = { placeId: r.place_id, score, distance };
  }
  return top;
}

async function details(placeId: string) {
  const json = await places('details', {
    place_id: placeId,
    fields: 'place_id,name,formatted_address,geometry,international_phone_number,website,rating,user_ratings_total',
  });
  return json.status === 'OK' ? (json.result ?? null) : null;
}

async function googleLookup(name: string, city: string, p: DoctoraliaProfile | null): Promise<GoogleHit> {
  if (!GOOGLE_KEY) {
    console.warn('  ⚠ VITE_GOOGLE_MAPS_API_KEY missing; skipping Google');
    return { matchType: 'none', score: 0, distance: null, place: null };
  }
  const addr = p ? primaryAddress(p) : null;
  const near = addr?.lat && addr?.lng ? { lat: addr.lat, lng: addr.lng } : null;
  const where = [addr?.street, addr?.city ?? city].filter(Boolean).join(', ');
  const search = async (q: string) => {
    const qs: Record<string, string> = { query: q };
    if (near) Object.assign(qs, { location: `${near.lat},${near.lng}`, radius: '1500' });
    const json = await places('textsearch', qs);
    return json.results ?? [];
  };

  const own = best(await search(`${name}, ${where}`), name, near);
  if (own) return { matchType: 'entity', score: own.score, distance: own.distance, place: await details(own.placeId) };

  const clinic = addr?.clinicName && !/^consultorio$/i.test(addr.clinicName) ? addr.clinicName : null;
  if (clinic && near) {
    const venue = best(await search(`${clinic}, ${where}`), clinic, near);
    if (venue) return { matchType: 'venue', score: venue.score, distance: venue.distance, place: await details(venue.placeId) };
  }
  return { matchType: 'none', score: 0, distance: null, place: null };
}

// ── main ─────────────────────────────────────────────────────────────────────

const blank = (v: unknown) =>
  v == null || v === '' || (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0);

async function main() {
  console.log(`\n🧩 Filling one listing${commit ? '' : ' (dry run: nothing is written)'}\n`);

  const { data: row, error } = await db.from('providers').select('*').eq('id', providerId).maybeSingle();
  if (error || !row) throw new Error(`no listing ${providerId}${error ? `: ${error.message}` : ''}`);
  if (row.source === 'self') throw new Error('this listing belongs to its clinic (source = self); it is not filled from outside sources');
  console.log(`  ${row.name} · ${row.city} · ${(row.specialty ?? []).join(', ')} · source ${row.source}`);

  const p = await readDoctoralia();

  if (p) {
    const { data: taken } = await db.from('providers').select('id').eq('doctoraliaId', p.doctoraliaId).neq('id', providerId).limit(1);
    if (taken?.length) throw new Error(`Doctoralia id ${p.doctoraliaId} already belongs to another listing (${taken[0].id}); this would be a duplicate`);
    const nameScore = nameSimilarity(row.name, p.name);
    console.log(`  Doctoralia: ${p.name} · id ${p.doctoraliaId} · name match ${nameScore.toFixed(2)}`);
    if (nameScore < 0.6) throw new Error('the Doctoralia profile is for a different name than this listing; refusing to mix them');
  }

  const g = await googleLookup(row.name, row.city, p);
  const gp = g.place;
  console.log(`  Google: ${g.matchType}${gp ? ` · ${gp.name}` : ''}${g.matchType === 'venue' ? ' (a building switchboard: reported, not published)' : ''}`);
  const own = g.matchType === 'entity' ? gp : null;

  // ── what to fill (blanks only)
  const patch: Record<string, unknown> = {};
  const set = (k: string, v: unknown, current: unknown = row[k]) => {
    if (!blank(v) && blank(current)) patch[k] = v;
  };

  if (p) {
    set('doctoraliaId', p.doctoraliaId);
    const addr = primaryAddress(p);
    const placeholder = blank(row.address) || slugify(row.address) === slugify(row.city);
    if (placeholder && addr?.lat && addr?.lng) {
      const off = distanceMeters(row.lat, row.lng, addr.lat, addr.lng);
      if (off > MAX_FROM_CITY_CENTRE_M) {
        console.warn(`  ⚠ the Doctoralia address is ${(off / 1000).toFixed(0)} km from this listing's city; address and pin left alone`);
      } else {
        const a = formatAddress(p);
        if (a) patch.address = a;
        patch.lat = addr.lat;
        patch.lng = addr.lng;
        set('postalCode', addr.postalCode);
      }
    }
    if (!row.reviewCount && p.reviewCount) {
      patch.reviewCount = p.reviewCount;
      patch.rating = p.rating ?? 0;
    }
    set('phone', p.addresses.find((a) => a.phone)?.phone);
    set('email', bestEmail(p, undefined));
    set('insurances', p.insurances);
    const services = servicesOf(p);
    set('services', services, row.services);
    if (!row.priceFromMxn) set('priceFromMxn', priceFromOf(services));
    set('socials', p.socials);
    set('galleryUrls', p.gallery);
    if (isPlaceholder(row.imageUrl) && p.imageUrl && !isPlaceholder(p.imageUrl)) patch.imageUrl = p.imageUrl;
    if (p.cedulas.length) {
      // Same rule as promote (migration 0002): a licence number on the profile.
      if (!row.licensed) patch.licensed = true;
      if (!row.verified) patch.verified = true;
    }
  }
  set('website', [p?.website, own?.website].find(ownWebsite));
  set('phone', own?.international_phone_number);
  if (own?.place_id) {
    const { data: same } = await db.from('providers').select('id').eq('googlePlaceId', own.place_id).neq('id', providerId).limit(1);
    if (same?.length) console.warn(`  ⚠ Google place already belongs to listing ${same[0].id}; not linked`);
    else set('googlePlaceId', own.place_id);
  }

  // ── report
  const wanted = ['address', 'phone', 'email', 'website', 'imageUrl', 'galleryUrls', 'insurances', 'services', 'socials', 'reviewCount', 'googlePlaceId'];
  console.log('\n  Will fill:');
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    const shown = Array.isArray(v) ? `${v.length} item(s)` : k === 'phone' || k === 'email' ? `…${String(v).slice(-4)}` : typeof v === 'object' ? 'yes' : String(v).slice(0, 70);
    console.log(`    + ${k.padEnd(14)} ${shown}`);
  }
  const still = wanted.filter((k) => blank(row[k]) && blank(patch[k]));
  console.log(`\n  Still blank after this: ${still.length ? still.join(', ') : 'nothing on the list'}`);
  if (p) {
    const d = detailsRow(providerId, p);
    console.log(`  provider_details: about ${d.about ? 'yes' : 'no'} · education ${d.education.length} · experience ${d.experience.length} · ` +
      `diseases ${d.diseases.length} · photos ${d.photos.length} · Q&A ${d.qna.length}`);
    console.log(`  reviews on Doctoralia: ${p.reviewCount} (${p.reviews.length} read) · rating ${p.rating ?? '—'}`);
  }

  if (!commit) {
    console.log('\n  Dry run. Re-run with --commit to write it.\n');
    return;
  }

  // ── write
  if (p) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.appendFileSync(PROFILES_FILE, JSON.stringify(p) + '\n');
    // Staging rows (doctoralia_doctors, addresses, services, reviews) go through the
    // importer's own stage phase, limited to this one entity.
    const cityArg = argv.filter((a) => a.startsWith('--city='));
    execFileSync('npx', ['tsx', fileURLToPath(new URL('./load.ts', import.meta.url)), 'stage', `--only=${p.doctoraliaId}`, '--commit', ...cityArg], {
      stdio: 'inherit', shell: true,
    });
  }
  if (Object.keys(patch).length) {
    const { error: upErr } = await db.from('providers').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', providerId);
    if (upErr) throw new Error(`could not update the listing: ${upErr.message}`);
  }
  if (p) {
    const { error: dErr } = await db.from('provider_details').upsert(detailsRow(providerId, p), { onConflict: 'provider_id' });
    if (dErr) throw new Error(`could not write provider_details: ${dErr.message}`);
    const g2 = gp
      ? {
          google_place_id: gp.place_id ?? null, google_name: gp.name ?? null,
          google_phone: gp.international_phone_number ?? null, google_website: gp.website ?? null,
          google_address: gp.formatted_address ?? null,
          google_rating: typeof gp.rating === 'number' ? gp.rating : null,
          google_review_count: typeof gp.user_ratings_total === 'number' ? gp.user_ratings_total : null,
        }
      : {};
    const { error: sErr } = await db.from('doctoralia_doctors').update({
      provider_id: providerId, ...g2, google_match_type: g.matchType, google_match_score: Number(g.score.toFixed(2)),
      google_distance_m: g.distance === null ? null : Math.round(g.distance),
      enriched_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('doctoralia_id', p.doctoraliaId);
    if (sErr) throw new Error(`could not link the staging row: ${sErr.message}`);
  }
  console.log('\n  ✅ written. Open the listing page and check it.\n');
}

main().catch((err) => {
  console.error('\n✖', err instanceof Error ? err.message : err);
  process.exit(1);
});
