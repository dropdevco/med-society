/**
 * The one look of every e-mail MedSociety sends: wordmark, a warm heading, short
 * paragraphs written to one person, ONE button for what to do next, and a quiet
 * footer that says why they are getting it. Inline styles and a single column,
 * because that renders the same in Gmail, Outlook and a phone.
 *
 * Used by every sender in api/ (imports end in .js). It builds HTML only; sending
 * is api/_ghlMail.ts. A page may carry two sections (Spanish and English in one
 * message) or one.
 *
 * Voice, so new e-mails match: use the person's name; say what happened in the first
 * line; say what happens next; give one button, named for what it does ("Ver mi perfil",
 * not "Click here"); never put a patient's medical question in an e-mail.
 */

const INK = '#14161a';
const MUTED = '#5c6068';
const GREEN = '#0f6b52';
const PAPER = '#f4f3ef';
const LINE = '#e3e1da';

export const esc = (v: unknown): string =>
    String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface MailSection {
    /** Small line above the heading: "Tu perfil", "Plan Promoted". */
    kicker?: string;
    heading: string;
    /** "Hola Ana," — the person's name belongs here. */
    greeting?: string;
    paragraphs: string[];
    /** A short card of facts: [label, value]. Values are plain text. */
    facts?: [string, string][];
    /** Their own words (a review note, a clinic's answer), set apart. */
    quote?: string;
    /** Paragraphs after the quote or facts. */
    after?: string[];
    /** The one thing to do next. */
    button?: { label: string; href: string };
    /** A quiet text link under the button. */
    link?: { label: string; href: string };
    lang?: 'es' | 'en';
}

export interface MailPage {
    sections: MailSection[];
    /** Hidden line that Gmail shows next to the subject. */
    preheader?: string;
    /** Why they are getting this, one line. */
    reason?: string;
    /** For lists: an unsubscribe link. */
    unsubscribe?: { label: string; href: string };
    lang?: 'es' | 'en';
}

const SITE = (process.env.PUBLIC_SITE_URL || 'https://medsociety.one').replace(/\/$/, '');

/**
 * A link to our site that opens in the e-mail's language: adds `lng=<lang>`,
 * which src/i18n/index.ts reads before the phone's own language and then
 * removes from the address. Without it a Spanish e-mail opened on a phone set
 * to English lands on an English page. Other parameters and the hash are kept;
 * a link that already names `lng` is left alone, and so is anything that is
 * not an absolute http(s) address. Team alerts do not use it: Admin is English.
 */
export function inLang(href: string, lang: 'es' | 'en'): string {
    let u: URL;
    try { u = new URL(href); } catch { return href; }
    if (!/^https?:$/.test(u.protocol) || u.searchParams.has('lng')) return href;
    u.searchParams.set('lng', lang);
    return u.toString();
}

const p = (text: string, extra = '') => `<p style="margin:0 0 14px;font:15px/1.65 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK};white-space:pre-line${extra}">${esc(text)}</p>`;

function section(s: MailSection): string {
    const out: string[] = [];
    if (s.kicker) out.push(`<p style="margin:0 0 6px;font:700 11px/1.2 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:${GREEN}">${esc(s.kicker)}</p>`);
    out.push(`<h1 style="margin:0 0 16px;font:700 24px/1.25 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}">${esc(s.heading)}</h1>`);
    if (s.greeting) out.push(p(s.greeting));
    for (const t of s.paragraphs) out.push(p(t));
    if (s.facts?.length) {
        out.push(`<div style="margin:4px 0 18px;padding:14px 16px;background:${PAPER};border-radius:12px">` +
            s.facts.map(([k, v]) => `<p style="margin:0 0 6px;font:14px/1.5 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK}"><span style="color:${MUTED}">${esc(k)}</span><br><strong>${esc(v)}</strong></p>`).join('') + '</div>');
    }
    if (s.quote) out.push(`<blockquote style="margin:0 0 16px;padding:12px 16px;border-left:3px solid ${GREEN};background:${PAPER};border-radius:0 10px 10px 0;font:15px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK};white-space:pre-wrap">${esc(s.quote)}</blockquote>`);
    for (const t of s.after ?? []) out.push(p(t));
    if (s.button) out.push(`<p style="margin:22px 0 6px"><a href="${esc(s.button.href)}" style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;font:700 15px/1 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;padding:14px 26px;border-radius:999px">${esc(s.button.label)} &rarr;</a></p>`);
    if (s.link) out.push(`<p style="margin:10px 0 0;font:14px/1.5 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"><a href="${esc(s.link.href)}" style="color:${GREEN}">${esc(s.link.label)}</a></p>`);
    return `<div${s.lang ? ` lang="${s.lang}"` : ''}>${out.join('')}</div>`;
}

const TAGLINE = { en: 'Care across the border', es: 'Atención médica sin fronteras' } as const;

/**
 * The footer's tagline, in the e-mail's own language(s): the languages of its
 * sections in the order they appear ("Care across the border · Atención médica
 * sin fronteras" under an English-first, two-language e-mail), else the page's
 * language, else the one its sections are in. A one-language e-mail never ends in the other language.
 */
export function footerTagline(page: MailPage, lang: 'es' | 'en'): string {
    const seen: ('es' | 'en')[] = [];
    for (const s of page.sections) if (s.lang && !seen.includes(s.lang)) seen.push(s.lang);
    const langs = seen.length > 1 ? seen : [page.lang ?? seen[0] ?? lang];
    return langs.map((l) => TAGLINE[l]).join(' · ');
}

/** The full HTML document for one e-mail. */
export function renderMail(page: MailPage): string {
    const lang = page.lang ?? page.sections[0]?.lang ?? 'es';
    const body = page.sections.map(section).join(`<hr style="border:0;border-top:1px solid ${LINE};margin:30px 0">`);
    const pre = page.preheader
        ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(page.preheader)}</div>`
        : '';
    const reason = page.reason ? `${esc(page.reason)}<br>` : '';
    const unsub = page.unsubscribe ? `<a href="${esc(page.unsubscribe.href)}" style="color:${MUTED}">${esc(page.unsubscribe.label)}</a><br>` : '';
    return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>` +
        `<body style="margin:0;background:${PAPER};padding:28px 12px">${pre}` +
        `<div style="max-width:580px;margin:0 auto">` +
        `<p style="margin:0 0 14px 6px;font:600 17px Georgia,'Times New Roman',serif;letter-spacing:.01em;color:${INK}">Med<span style="color:${GREEN}">Society</span></p>` +
        `<div style="background:#ffffff;border:1px solid ${LINE};border-radius:16px;padding:32px 30px">${body}</div>` +
        `<p style="margin:16px 6px 0;font:12px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${MUTED};text-align:left">${reason}${unsub}` +
        `<a href="${esc(inLang(SITE, lang))}" style="color:${MUTED}">medsociety.one</a> · ${esc(footerTagline(page, lang))}</p>` +
        `</div></body></html>`;
}

/** A first name for a greeting: "Dra. Ana López" stays whole, "ana lópez" becomes "Ana". Falls back to nothing. */
export function firstName(full: string | null | undefined): string {
    const t = String(full ?? '').trim();
    if (!t) return '';
    const parts = t.split(/\s+/);
    // Titles stay with the name that follows: "Dr. Ana" / "Dra. Ana".
    if (/^(dr|dra|doctor|doctora)\.?$/i.test(parts[0]) && parts[1]) return `${parts[0]} ${parts[1]}`;
    const f = parts[0];
    return f.charAt(0).toUpperCase() + f.slice(1);
}

/** "Hola Ana," / "Hi Ana,", or "Hola," when there is no name. */
export const hello = (name: string | null | undefined, lang: 'es' | 'en'): string => {
    const n = firstName(name);
    return lang === 'es' ? (n ? `Hola ${n},` : 'Hola,') : (n ? `Hi ${n},` : 'Hi,');
};

/** A team alert: plain, scannable, one link. The team reads many of these. */
export function renderTeamAlert(opts: { heading: string; lines: string[]; facts?: [string, string][]; button?: { label: string; href: string }; preheader?: string }): string {
    return renderMail({
        lang: 'en',
        preheader: opts.preheader,
        reason: 'You get this because you are on the MedSociety team list.',
        sections: [{ kicker: 'Team', heading: opts.heading, paragraphs: opts.lines, facts: opts.facts, button: opts.button, lang: 'en' }],
    });
}
