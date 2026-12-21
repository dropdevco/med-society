/**
 * Star Médica Ciudad Juárez doctor directory (no Star Médica in Tijuana).
 * Since December 2026 a WordPress site: the directory page asks admin-ajax for
 * `filtrar_medicos`, 20 cards a page, with a "sentinel" while more pages follow.
 * Plain form requests, no browser, no token (reCAPTCHA guards only the contact forms).
 * A card has no record ID or doctor page, so a doctor is known by the "Ced. Prof."
 * number every card prints.
 * Source notes: docs/sources/starmedica.md
 */
import * as cheerio from 'cheerio';
import { politePostForm } from '../lib/http';
import type { Collected, CollectedEntry, SourceAdapter, SourceEntry } from '../lib/types';

export const HOSPITAL = 'Star Médica Ciudad Juárez';
export const HOSPITAL_SLUG = 'ciudad-juarez';
export const AJAX_URL = 'https://starmedica.com/wp-admin/admin-ajax.php';
const DIRECTORY = 'https://starmedica.com/directorio-medico/';
/** A safety stop: 103 doctors filled 6 pages on 21 Dec 2026. */
export const MAX_PAGES = 30;

export const listUrl = () => `${DIRECTORY}?hospital=${HOSPITAL_SLUG}`;
/** The directory filtered to one doctor: the page fills its filters from these parameters. */
export const doctorUrl = (name: string) => `${DIRECTORY}?hospital=${HOSPITAL_SLUG}&nombre=${encodeURIComponent(name)}`;

export const pageForm = (page: number): Record<string, string> => ({
    action: 'filtrar_medicos', hospital: HOSPITAL_SLUG, especialidad: '', subespecialidad: '', nombre: '', paged: String(page),
});

const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim();

/** One page of results: its cards, and whether the site says more follow. */
export function parsePage(html: string): { entries: SourceEntry[]; more: boolean } {
    const $ = cheerio.load(html);
    const entries: SourceEntry[] = [];
    $('.card-doctor').each((_, el) => {
        const card = $(el);
        const name = clean(card.find('.personal-info h3').first().text());
        const training = card.find('.right-content p').map((_, p) => clean($(p).text())).get();
        const number = (label: RegExp) => training.map((t) => t.match(label)?.[1]).filter((x): x is string => !!x);
        const prof = number(/Ced\.?\s*Prof\.?\s*(\d{5,9})/i);
        const esp = number(/Ced\.?\s*Esp\.?\s*(\d{5,9})/i);
        if (!name || !prof.length) return;
        const info = card.find('.personal-info > p').map((_, p) => clean($(p).text())).get();
        const office = info.map((l) => l.match(/^Consultorio\s+(.+)$/i)?.[1]).find(Boolean) ?? null;
        entries.push({
            externalId: prof[0],
            name,
            title: null, // the cards print no "Dr." / "Dra."
            specialties: clean(card.find('.especialidades').text()).split(/\s*\/+\s*/).filter(Boolean),
            cedulas: [...new Set([...prof, ...esp])],
            sites: [{ name: info.find((l) => /^Star M[eé]dica/i.test(l)) ?? HOSPITAL, address: null, tower: null, office }],
            region: 'elpaso-juarez',
            url: doctorUrl(name),
            photoUrl: null, // a generic drawing on every card
        });
    });
    return { entries, more: $('#medicos-sentinel').length > 0 };
}

async function collect(): Promise<Collected> {
    const entries: CollectedEntry[] = [];
    const detail: Record<string, number> = {};
    const reasons: string[] = [];
    let page = 1;
    for (; page <= MAX_PAGES; page++) {
        const res = await politePostForm(AJAX_URL, pageForm(page));
        const { entries: found, more } = parsePage(res.body);
        const observedAt = new Date().toISOString();
        detail[`page ${page}`] = found.length;
        for (const e of found) entries.push({ ...e, observedAt });
        if (!more) break;
    }
    if (page > MAX_PAGES) reasons.push(`still more pages after ${MAX_PAGES}: the list may be cut off`);
    if (!entries.length) reasons.push('no doctor cards (layout change?)');
    const unique = new Set(entries.map((e) => e.externalId)).size;
    return {
        targets: [{ key: 'ciudadjuarez', url: listUrl(), ok: entries.length > 0, count: unique, fetchedAt: new Date().toISOString(), detail }],
        entries,
        reasons,
    };
}

export const starMedica: SourceAdapter = {
    slug: 'starmedica',
    name: 'Star Médica',
    kind: 'hospital',
    access: 'permission',
    permission: {
        grantedOn: '2026-11-04',
        scope: 'Scrape, store and display the doctor directory data',
        conditions: 'As recorded from the team on 4 Nov 2026; weekly runs keep it current',
        reference: 'Signed letter in the team vault; see docs/sources/README.md',
    },
    targets: [{ key: 'ciudadjuarez', label: HOSPITAL, url: listUrl(), region: 'elpaso-juarez' }],
    collect,
};
