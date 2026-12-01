/**
 * Juárez Med Travel (juarezmedtravel.org), the site of the Clúster de Salud y
 * Turismo Médico de Ciudad Juárez. Its directory lists the cluster's doctors
 * and dentists, one WordPress (Avada) page per specialty. Membership in an
 * industry cluster, not a credential check: the badge reads as an affiliation.
 *
 * A card shows a name, one or two headings (a degree such as "Cirujano Dentista",
 * a specialty, or a post such as "Presidente Clúster Médico") and a "Más
 * Información" button that links nowhere (30 Nov 2026). There is no cédula, no
 * address and no page per member, so every match goes to review or the AI scorer
 * (docs/adr/0012): a name alone never confirms (docs/adr/0004). The badge links to
 * the specialty page that lists the member.
 *
 * Empty template cards ("Médico / Institución", "Disciplina") are skipped. The old
 * per-doctor pages still in the sitemap (2024) are not linked from the directory
 * and are not read. Photos are not kept.
 *
 * Written permission (docs/sources/juarez-med-travel.md). The letter waives
 * robots.txt and access blocks, but neither is needed: robots.txt allows the
 * directory and the site serves MedSocietyBot. So `waives` is left out, robots.txt
 * is read every run and the reader identifies as MedSocietyBot (docs/adr/0002).
 */
import * as cheerio from 'cheerio';
import { BlockedError, politeGet } from '../lib/http';
import { slugify } from '../lib/places';
import type { Collected, CollectedEntry, SourceAdapter, SourceEntry, Target } from '../lib/types';

const SITE = 'https://juarezmedtravel.org';
const DIRECTORY = `${SITE}/directorio-salud-turismo-medico-ciudad-juarez`;
const WELLNESS = `${SITE}/wellness-salud-turismo-medico-ciudad-juarez`;

/** The badge's label: the organization's own name, so it reads the same in English and Spanish. */
export const LABEL = 'Juárez Med Travel';

const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim();

/** "Dr.", "Dra.", and the site's "Dr ." with a stray space; kept apart from the name for matching. */
const TITLE = /^(Dra|Dr|Lic|Mtr[oa]|Psic|C\.\s?D|Q\.F\.B)\s*\.?\s+/i;
/** A post in the cluster, not a specialty. */
const ROLE = /cl[uú]ster|presidente|director|direcci[oó]n|posici[oó]n|vicepresident|secretari|tesorer|vocal/i;
/** The template's empty card. */
const PLACEHOLDER = /^(m[ée]dico\s*\/\s*instituci[oó]n|disciplina|nombre|m[ée]dico|instituci[oó]n)$/i;
/** Headings on the page that are not cards: the breadcrumb and the page title. */
const NOT_A_CARD = /usted esta aqu[ií]/i;

const page = (key: string, label: string, url: string): Target => ({ key, label, url, region: 'elpaso-juarez' });

export const TARGETS: Target[] = [
    page('medicina-general', 'Medicina general', `${DIRECTORY}/medicina/medicina-general`),
    page('oftalmologia', 'Oftalmología', `${DIRECTORY}/medicina/oftalmologia`),
    page('cirugia-plastica', 'Cirugía plástica y reconstructiva', `${DIRECTORY}/medicina/cirugia-plastica`),
    page('odontologia-general', 'Odontología general', `${DIRECTORY}/odontologia/odontologia-general`),
    page('ortodoncia', 'Ortodoncia', `${DIRECTORY}/odontologia/cortodoncia`),
    page('odontopediatria', 'Odontopediatría', `${DIRECTORY}/odontologia/odontopediatria`),
    page('endodoncia', 'Endodoncia', `${DIRECTORY}/odontologia/endodoncia`),
    page('cirugia-oral', 'Cirugía oral', `${DIRECTORY}/odontologia/cirugia`),
    page('rehabilitacion', 'Rehabilitación oral', `${DIRECTORY}/odontologia/rehabilitacion`),
    page('protesis-dental', 'Prótesis dental', `${DIRECTORY}/odontologia/protesis-dental`),
    page('implantes-dentales', 'Implantes dentales', `${DIRECTORY}/odontologia/implantes-dentales`),
    page('terapias-alternativas', 'Terapias alternativas', `${WELLNESS}/terapias-alternativas`),
    page('fisioterapia', 'Fisioterapia', `${WELLNESS}/fisioterapia`),
    page('herbolaria', 'Herbolaria', `${WELLNESS}/herbolaria`),
];

/** One card as the page prints it. */
export interface Card {
    name: string;
    title: string | null;
    specialties: string[];
    roles: string[];
}

/**
 * Every member card on one specialty page. A card is an innermost Avada column
 * holding two or more title headings, the first being the name.
 */
export function parseCards(html: string): Card[] {
    const $ = cheerio.load(html);
    const root = $('main').length ? $('main') : $('body');
    const out: Card[] = [];
    root.find('.fusion-layout-column').each((_, el) => {
        const col = $(el);
        if (col.find('.fusion-layout-column').length) return;
        const heads = col.find('.fusion-title-heading').map((__, h) => clean($(h).text())).get().filter(Boolean);
        if (heads.length < 2) return;
        const [raw, ...rest] = heads;
        if (NOT_A_CARD.test(raw) || PLACEHOLDER.test(raw) || raw.includes('/')) return;
        const m = raw.match(TITLE);
        const name = clean(m ? raw.slice(m[0].length) : raw);
        if (name.split(' ').length < 2) return;
        const title = m ? `${m[1].replace(/\s/g, '')}.` : null;
        const specialties: string[] = [];
        const roles: string[] = [];
        for (const h of rest) {
            if (PLACEHOLDER.test(h)) continue;
            if (ROLE.test(h)) roles.push(h);
            else for (const s of h.split('/').map(clean)) if (s && !specialties.includes(s)) specialties.push(s);
        }
        out.push({ name, title, specialties, roles });
    });
    return out;
}

const words = (name: string) => slugify(name).split('-').filter(Boolean);

/**
 * One record per member across all pages. The site sometimes drops a surname on
 * one page ("Mario Alberto Torres" beside "Mario Alberto Torres Alvarez"): a name
 * of three or more words that starts another name, and starts only that one, is
 * the same member and takes the longer name.
 */
export function mergeCards(found: Array<{ card: Card; target: Target }>): SourceEntry[] {
    const byKey = new Map<string, { card: Card; targets: Target[] }>();
    for (const { card, target } of found) {
        const key = slugify(card.name);
        const seen = byKey.get(key);
        if (!seen) byKey.set(key, { card: { ...card, specialties: [...card.specialties], roles: [...card.roles] }, targets: [target] });
        else absorb(seen, { card, targets: [target] });
    }
    for (const key of [...byKey.keys()]) {
        const short = byKey.get(key);
        if (!short) continue;
        const w = words(short.card.name);
        if (w.length < 3) continue;
        const longer = [...byKey.entries()].filter(([k, v]) => k !== key && words(v.card.name).length > w.length && w.every((x, i) => words(v.card.name)[i] === x));
        if (longer.length !== 1) continue;
        absorb(longer[0][1], short);
        byKey.delete(key);
    }
    return [...byKey.entries()].map(([key, { card, targets }]) => toEntry(key, card, targets));
}

/** "Presidente Clúster Médico" and "Presidente del Clúster Medico" are one post. */
const sameRole = (a: string, b: string) => {
    const key = (s: string) => words(s).filter((w) => w !== 'de' && w !== 'del').join('-');
    return key(a) === key(b);
};

function absorb(into: { card: Card; targets: Target[] }, from: { card: Card; targets: Target[] }) {
    for (const s of from.card.specialties) if (!into.card.specialties.includes(s)) into.card.specialties.push(s);
    for (const r of from.card.roles) if (!into.card.roles.some((x) => sameRole(x, r))) into.card.roles.push(r);
    into.card.title ??= from.card.title;
    for (const t of from.targets) if (!into.targets.some((x) => x.key === t.key)) into.targets.push(t);
}

export function toEntry(externalId: string, card: Card, targets: Target[]): SourceEntry {
    const dental = targets.some((t) => t.url.includes('/odontologia/'));
    const wellness = targets.every((t) => t.url.startsWith(WELLNESS));
    return {
        externalId,
        name: card.name,
        title: card.title,
        specialties: card.specialties,
        cedulas: [],
        sites: [],
        region: 'elpaso-juarez',
        url: targets[0].url,
        photoUrl: null,
        extra: {
            label: LABEL,
            member: wellness ? 'wellness' : dental ? 'dentist' : 'doctor',
            pages: targets.map((t) => t.key).join(', '),
            role: card.roles.join('; ') || null,
        },
    };
}

async function collect(): Promise<Collected> {
    const reasons: string[] = [];
    const found: Array<{ card: Card; target: Target; observedAt: string }> = [];
    const detail: Record<string, number> = {};
    const failed: string[] = [];
    let fetchedAt = new Date().toISOString();

    for (const target of TARGETS) {
        try {
            const res = await politeGet(target.url);
            fetchedAt = new Date().toISOString();
            const cards = parseCards(res.body);
            detail[target.key] = cards.length;
            for (const card of cards) found.push({ card, target, observedAt: fetchedAt });
        } catch (err) {
            const blocked = err instanceof BlockedError;
            failed.push(`${target.key}: ${(err as Error).message}${blocked ? '; do not retry with other tools, ask the organization (docs/adr/0002)' : ''}`);
            // One "no" is enough; don't knock on the other doors (docs/adr/0002).
            if (err instanceof BlockedError) break;
        }
    }

    const observedAt = new Map<string, string>();
    for (const f of found) if (!observedAt.has(f.target.key)) observedAt.set(f.target.key, f.observedAt);
    const merged = mergeCards(found);
    const entries: CollectedEntry[] = merged.map((e) => ({ ...e, observedAt: observedAt.get(TARGETS.find((t) => t.url === e.url)!.key) ?? fetchedAt }));

    // Pages are reported as one target: several specialty pages are empty templates
    // today, and an empty page on its own must not turn the run red. A drop in the
    // whole directory still does (docs/adr/0004), and the per-page counts are kept.
    if (failed.length) reasons.push(...failed);
    return {
        targets: [{
            key: 'directory',
            url: DIRECTORY,
            ok: failed.length === 0,
            count: entries.length,
            fetchedAt,
            detail,
            ...(failed.length ? { error: `${failed.length} of ${TARGETS.length} pages failed` } : {}),
        }],
        entries,
        reasons,
    };
}

export const juarezMedTravel: SourceAdapter = {
    slug: 'juarez-med-travel',
    name: 'Juárez Med Travel',
    kind: 'cluster',
    entity: 'doctor',
    access: 'permission',
    permission: {
        // Signer, date and the paper copy's holder are still to be recorded (docs/sources/juarez-med-travel.md).
        grantedOn: 'pending',
        scope: 'Scrape, store and display a badge; logo use',
        conditions: 'None',
        reference: 'Written permission on paper, reported by Emilio on 30 Nov 2026; holder of the paper copy to be recorded',
    },
    targets: TARGETS,
    collect,
};
