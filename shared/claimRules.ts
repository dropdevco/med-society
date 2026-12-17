/**
 * Auto-approval rules for listing claims (ADR 0024, migration 0081).
 *
 * One pure function, `evaluateClaim(facts)`, decides whether a claim is strong
 * enough to approve without a person, or must wait in the human queue. It reads
 * no database and no auth provider: the facts are keyed on what survives a move
 * from Supabase Auth to Cognito (the sign-in e-mail, the cédula or NPI, the
 * listing id). Whatever reads the facts (today `claim_auto_facts` in Postgres,
 * called by api/claim-notify.ts) is the only part tied to a provider.
 *
 * The rule is deliberately narrow. Every one of these must hold, or the claim
 * goes to a person exactly as it does today:
 *
 *   doctor     the claimant says they are the doctor (not owner or staff)
 *   mexico     the listing is in Mexico (we hold no NPI data for US listings)
 *   registry   the listing is linked to exactly one doctor in our registry
 *   cedula     the claim's cédula is on file for that doctor, and on no other
 *   name       every word of that doctor's name appears in the claim's legal name
 *   channel    the confirmed sign-in e-mail IS the listing's e-mail, or is on the
 *              listing website's own domain (not a free or platform domain, and
 *              that address or domain is on at most three listings)
 *   documents  a photo ID and a cédula document were uploaded
 *   clean      no owner yet, no rival claim, no other open or rejected claim by
 *              this account, never auto-approved and undone before
 *
 * `channel` is what stands in for the reviewer's phone call to the clinic: it
 * shows the claimant controls a channel already on the listing. `cedula` and
 * `name` alone prove nothing (cédulas are public on SEP and Doctoralia); they
 * only stop a channel holder from claiming a listing that is not theirs.
 *
 * Kept free of browser and Node APIs, like the rest of shared/.
 */

export const CLAIM_RULE_VERSION = 'claim-auto-v1';

/** How many listings may share one e-mail address or website domain before it stops counting. */
export const MAX_SHARED_CHANNEL = 3;

export type AutoMode = 'off' | 'shadow' | 'on';

/** CLAIM_AUTO_APPROVE: "on" approves, "shadow" only records what it would do, anything else is off. */
export function autoMode(v: string | undefined | null): AutoMode {
    const s = (v ?? '').trim().toLowerCase();
    return s === 'on' || s === 'shadow' ? s : 'off';
}

/** CLAIM_AUTO_DAILY_CAP: auto-approvals allowed per rolling 24 hours. Default 10, at most 200. */
export function dailyCap(v: string | undefined | null): number {
    const n = Number((v ?? '').trim());
    return Number.isInteger(n) && n >= 0 && n <= 200 && (v ?? '').trim() !== '' ? n : 10;
}

export interface ClaimFacts {
    claim: {
        id: string;
        status: string;
        role: 'doctor' | 'owner' | 'manager' | null;
        legalName: string | null;
        cedula: string | null;
        npi: string | null;
        submittedAt: string | null;
        /** Kinds of uploaded documents, e.g. ['government_id', 'cedula']. */
        documents: string[];
        /** True if an earlier auto-approval of this claim was undone by an admin. */
        previouslyUndone: boolean;
    };
    account: {
        /** The sign-in e-mail. Lower-cased by the caller or here. */
        email: string | null;
        emailConfirmed: boolean;
        createdAt: string | null;
    };
    listing: {
        id: string;
        status: string;
        country: string | null;
        email: string | null;
        website: string | null;
        /** Live listings carrying the same e-mail address (this one included). */
        emailShared: number;
        /** Live listings whose website is on the same host (this one included). */
        websiteShared: number;
    };
    registry: {
        /** Doctors in our registry linked to this listing. */
        doctorsLinked: number;
        /** Name parts of the linked doctor, when exactly one. */
        doctorName: { display: string | null; given: string | null; surname1: string | null; surname2: string | null } | null;
        /** Cédulas on file for the linked doctor. */
        cedulasOnFile: string[];
        /** The claim's cédula is on file for a different doctor. */
        cedulaBelongsToOther: boolean;
    };
    context: {
        listingOwners: number;
        rivalOpenClaims: number;
        claimantOpenClaims: number;
        claimantRejectedClaims: number;
    };
}

export interface ClaimEvaluation {
    ruleVersion: string;
    decision: 'approve' | 'hold';
    /** Rule names that held. */
    passed: string[];
    /** Why it is held, one line per failed rule; empty when approved. */
    reasons: string[];
    /** What the decision rested on. Booleans and public facts only: no ID numbers, no addresses. */
    evidence: {
        channel: 'listing_email' | 'website_domain' | null;
        emailDomain: string | null;
        websiteHost: string | null;
        nameTokensMatched: number;
        nameTokensNeeded: number;
        cedulaOnFile: boolean;
        documents: string[];
    };
}

const FREE_MAIL = new Set([
    'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.es', 'outlook.com', 'outlook.es', 'live.com', 'live.com.mx',
    'yahoo.com', 'yahoo.com.mx', 'yahoo.es', 'icloud.com', 'me.com', 'mac.com', 'prodigy.net.mx', 'aol.com',
    'protonmail.com', 'proton.me', 'msn.com', 'gmx.com', 'gmx.net', 'zoho.com', 'mail.com', 'yandex.com', 'infinitummail.com',
]);

/**
 * Hosts where many unrelated people have pages. An e-mail on one of these
 * proves nothing about one listing. A suffix match: "x.wixsite.com" counts.
 */
const PLATFORM_HOSTS = [
    'doctoralia.com.mx', 'doctoralia.com', 'topdoctors.mx', 'eleonor.mx', 'facebook.com', 'instagram.com', 'linktr.ee', 'wixsite.com',
    'wix.com', 'sites.google.com', 'google.com', 'business.site', 'blogspot.com', 'wordpress.com', 'godaddysites.com',
    'squarespace.com', 'webnode.mx', 'webnode.com', 'jimdosite.com', 'negocio.site', 'medsociety.one', 'tiktok.com',
    'youtube.com', 'linkedin.com', 'x.com', 'twitter.com', 'whatsapp.com', 'wa.me', 'yelp.com', 'healthgrades.com',
    'zocdoc.com', 'webmd.com', 'vitals.com', 'npiregistry.cms.hhs.gov',
];

/** "https://www.Clinica.mx/x" → "clinica.mx"; null for anything unreadable. */
export function websiteHost(url: string | null | undefined): string | null {
    const s = (url ?? '').trim().toLowerCase();
    if (!s) return null;
    const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/?#]*@)?([^/:?#\s]+)/.exec(s);
    const host = m?.[1]?.replace(/^www\./, '').replace(/\.$/, '') ?? '';
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

export function emailDomain(email: string | null | undefined): string | null {
    const m = /^[^@\s]+@([^@\s]+\.[^@\s]+)$/.exec((email ?? '').trim().toLowerCase());
    return m ? m[1] : null;
}

const isPlatform = (host: string) => PLATFORM_HOSTS.some((p) => host === p || host.endsWith(`.${p}`));

/** The e-mail's domain is the website's host, or the host is a subdomain of it, and neither is shared. */
export function domainMatches(email: string | null, website: string | null): { ok: boolean; domain: string | null; host: string | null } {
    const domain = emailDomain(email);
    const host = websiteHost(website);
    const ok = !!domain && !!host && !FREE_MAIL.has(domain) && !isPlatform(host) && !isPlatform(domain)
        && (host === domain || host.endsWith(`.${domain}`));
    return { ok, domain, host };
}

const TITLES = new Set(['dr', 'dra', 'doctor', 'doctora', 'md', 'lic', 'licenciado', 'licenciada', 'mtro', 'mtra', 'ing', 'phd', 'esp', 'cd', 'c', 'qfb']);
const PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'van', 'von', 'di']);

/** Lower case, no accents, no punctuation, no titles or particles. */
export function nameTokens(name: string | null | undefined): string[] {
    return (name ?? '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length > 1 && !TITLES.has(t) && !PARTICLES.has(t));
}

/**
 * Every word of the registry doctor's name must be in the claim's legal name,
 * and there must be at least two of them (a given name and a surname). The
 * legal name may have more words: registries often drop a middle name or the
 * second surname. Word order does not matter.
 */
export function nameMatches(
    legalName: string | null,
    doctor: ClaimFacts['registry']['doctorName'],
): { ok: boolean; matched: number; needed: number } {
    if (!doctor) return { ok: false, matched: 0, needed: 0 };
    const structured = [doctor.given, doctor.surname1, doctor.surname2].filter(Boolean).join(' ');
    const want = [...new Set(nameTokens(structured || doctor.display))];
    const have = new Set(nameTokens(legalName));
    const matched = want.filter((t) => have.has(t)).length;
    return { ok: want.length >= 2 && matched === want.length, matched, needed: want.length };
}

export function evaluateClaim(f: ClaimFacts): ClaimEvaluation {
    const passed: string[] = [];
    const reasons: string[] = [];
    const rule = (name: string, ok: boolean, why: string) => { if (ok) passed.push(name); else reasons.push(why); };

    const accountEmail = (f.account.email ?? '').trim().toLowerCase() || null;
    const listingEmail = (f.listing.email ?? '').trim().toLowerCase() || null;

    rule('pending', f.claim.status === 'pending' && f.listing.status === 'live', 'Claim is not pending, or the listing is not live');
    rule('doctor', f.claim.role === 'doctor', 'Claimant is not the doctor (owner or staff claims always go to a person)');
    rule('mexico', (f.listing.country ?? '').toUpperCase() === 'MX', 'Not a Mexican listing: we hold no NPI registry data to check a US claim against');
    rule('registry', f.registry.doctorsLinked === 1, f.registry.doctorsLinked === 0
        ? 'Listing is not linked to a doctor in our registry'
        : 'Listing is linked to more than one doctor in our registry');

    const cedula = (f.claim.cedula ?? '').replace(/\D/g, '');
    const onFile = !!cedula && f.registry.cedulasOnFile.includes(cedula);
    rule('cedula', onFile && !f.registry.cedulaBelongsToOther,
        f.registry.cedulaBelongsToOther ? 'Cédula belongs to a different doctor in our registry'
            : !cedula ? 'No cédula on the claim'
                : 'Cédula is not the one on file for this listing\'s doctor');

    const name = nameMatches(f.claim.legalName, f.registry.doctorName);
    rule('name', name.ok, name.needed < 2
        ? 'Registry name too short to compare'
        : `Legal name does not contain every word of the registry doctor's name (${name.matched}/${name.needed})`);

    const exact = !!accountEmail && !!listingEmail && accountEmail === listingEmail && f.listing.emailShared <= MAX_SHARED_CHANNEL;
    const dom = domainMatches(accountEmail, f.listing.website);
    const viaDomain = dom.ok && f.listing.websiteShared <= MAX_SHARED_CHANNEL;
    const channel: ClaimEvaluation['evidence']['channel'] = exact ? 'listing_email' : viaDomain ? 'website_domain' : null;
    rule('channel', f.account.emailConfirmed && channel !== null,
        !f.account.emailConfirmed ? 'Sign-in e-mail not confirmed'
            : accountEmail && listingEmail && accountEmail === listingEmail ? `Listing e-mail is shared by ${f.listing.emailShared} listings`
                : dom.ok ? `Website domain is shared by ${f.listing.websiteShared} listings`
                    : 'Sign-in e-mail is neither the listing\'s e-mail nor on its website\'s own domain');

    const docs = [...new Set(f.claim.documents)].sort();
    rule('documents', docs.includes('government_id') && docs.includes('cedula'), 'Photo ID or cédula document missing');

    const blockers: string[] = [];
    if (f.context.listingOwners > 0) blockers.push('listing already has an owner');
    if (f.context.rivalOpenClaims > 0) blockers.push('someone else is also claiming this listing');
    if (f.context.claimantOpenClaims > 0) blockers.push('account has other open claims');
    if (f.context.claimantRejectedClaims > 0) blockers.push('account had a claim rejected');
    if (f.claim.previouslyUndone) blockers.push('an admin undid an earlier auto-approval of this claim');
    rule('clean', blockers.length === 0, `Needs a person: ${blockers.join('; ')}`);

    return {
        ruleVersion: CLAIM_RULE_VERSION,
        decision: reasons.length === 0 ? 'approve' : 'hold',
        passed,
        reasons,
        evidence: {
            channel,
            emailDomain: channel === 'website_domain' ? dom.domain : null,
            websiteHost: dom.host,
            nameTokensMatched: name.matched,
            nameTokensNeeded: name.needed,
            cedulaOnFile: onFile,
            documents: docs,
        },
    };
}
