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
 *   mexico     the listing is in Mexico (no US doctors are used for now, AGENTS.md)
 *   registry   the listing is linked to exactly one doctor in our registry
 *   cedula     the claim's cédula is on file for that doctor, and on no other
 *   name       every word of that doctor's name appears in the claim's legal name
 *   channel    the confirmed sign-in e-mail IS the listing's e-mail, or is on the
 *              listing website's own domain (not a free or platform domain, and
 *              that address, host or whole e-mail domain is on at most three listings),
 *              and nobody but MedSociety could have put them there
 *   documents  a photo ID and a cédula document were uploaded
 *   clean      no owner yet, no rival claim, no other open or rejected claim by
 *              this account, never auto-approved and undone before, and no person
 *              has already rejected it or asked for more
 *   idcheck    only when CLAIM_DOC_READ is on: an AI read the uploaded photo ID
 *              and cédula document, and `checkDocuments` found the registry
 *              doctor's name on both, the claim's cédula number on the cédula
 *              document, and no sign the ID is expired, edited or not a photo
 *              of a real card. The AI only reads; this file decides.
 *
 * `channel` is what stands in for the reviewer's phone call to the clinic: it
 * shows the claimant controls a channel already on the listing. `cedula` and
 * `name` alone prove nothing (cédulas are public on SEP and Doctoralia); they
 * only stop a channel holder from claiming a listing that is not theirs.
 *
 * With CLAIM_DOC_READ on, the documents are the proof instead (ADR 0024,
 * amended 20 Dec 2026): `idcheck` is required, `channel` is not, and
 * `confirmed` (the sign-in e-mail is confirmed) takes its place. A claim from
 * the listing's own e-mail still needs a matching ID: a mismatch holds it.
 *
 * Kept free of browser and Node APIs, like the rest of shared/.
 */

export const CLAIM_RULE_VERSION = 'claim-auto-v1';

/**
 * Appended to the rule version when the documents were read: `claim-auto-v1+claim-docs-v2`.
 * v2 (20 Dec 2026): the documents replace the listing-channel rule instead of adding to it.
 */
export const DOC_RULE_VERSION = 'claim-docs-v2';

/** Every reason the `idcheck` rule gives starts with this. */
export const DOC_REASON_PREFIX = 'Document check:';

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

/** CLAIM_DOC_READ: "on" has an AI read the uploaded ID and cédula document; anything else is off. */
export function docReadMode(v: string | undefined | null): 'off' | 'on' {
    return (v ?? '').trim().toLowerCase() === 'on' ? 'on' : 'off';
}

export const ID_DOCUMENT_TYPES = ['ine', 'passport', 'drivers_license', 'other_id'] as const;
export const CEDULA_DOCUMENT_TYPES = ['cedula_profesional', 'titulo'] as const;
export const DOCUMENT_TYPES = [...ID_DOCUMENT_TYPES, ...CEDULA_DOCUMENT_TYPES, 'registry_printout', 'not_a_document', 'other'] as const;
export type DocumentType = typeof DOCUMENT_TYPES[number];

/**
 * What the AI read off one uploaded document. Untrusted input: it is only
 * compared here, never shown, sent on or stored (the evidence keeps booleans).
 * `status` other than 'read' means nobody could read it, and the claim goes to
 * a person.
 */
export interface DocReading {
    kind: 'government_id' | 'cedula';
    status: 'read' | 'unreadable' | 'unsupported' | 'too_large' | 'missing' | 'refused' | 'error';
    documentType: DocumentType | null;
    /** The full name printed on the document. */
    fullName: string | null;
    /** The cédula profesional number printed on it, if any. */
    cedulaNumber: string | null;
    /** The document shows an expiry date that has passed. */
    expired: boolean | null;
    /** A photo or scan of a physical card or an official PDF, not a screenshot of a web page or a picture of a screen. */
    original: boolean | null;
    /** Anything suggests the image was edited: mismatched fonts, pasted text or photo, cut-out areas. */
    signsOfEditing: boolean | null;
}

/** Booleans only: what the document check found. */
export interface DocumentEvidence {
    idRead: boolean;
    idNameMatches: boolean;
    idValid: boolean;
    cedulaDocRead: boolean;
    cedulaNumberMatches: boolean;
    cedulaNameMatches: boolean;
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
        /** True if a person already rejected this claim or asked for more, also before a resubmission. */
        personDecided: boolean;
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
        /**
         * Live listings with a website or e-mail anywhere on the sign-in e-mail's
         * domain, when this listing's website is on it (drjuan.hospital.mx and
         * drana.hospital.mx are two). 0 when it is not.
         */
        domainShared: number;
        /**
         * Why the listing's e-mail and website may have been put there by someone
         * with a stake in the claim, so matching them proves nothing: it was
         * self-listed, a clinic has it, or a person has edited it. Empty when not.
         */
        contactDoubts: string[];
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
        /** What tied the claimant to the doctor: the listing's own channel, the documents an AI read, or both. */
        proof: 'channel' | 'documents' | 'channel+documents' | null;
        emailDomain: string | null;
        websiteHost: string | null;
        nameTokensMatched: number;
        nameTokensNeeded: number;
        cedulaOnFile: boolean;
        documents: string[];
        /** Only when the documents were read (CLAIM_DOC_READ=on). */
        documentCheck?: DocumentEvidence | null;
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

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '');

/**
 * Compares what the AI read with the claim and the registry. Passes when one
 * photo ID shows every word of the registry doctor's name, is an original, not
 * expired and not edited; and one cédula document shows the claim's cédula
 * number and the same name, and is not edited. A printout of a public registry
 * search does not count: anyone can make one.
 */
export function checkDocuments(f: ClaimFacts, readings: DocReading[] | null | undefined): { ok: boolean; reasons: string[]; evidence: DocumentEvidence } {
    const list = readings ?? [];
    const read = (r: DocReading) => r.status === 'read';
    const named = (r: DocReading) => nameMatches(r.fullName, f.registry.doctorName).ok;
    const ids = list.filter((r) => r.kind === 'government_id' && read(r) && (ID_DOCUMENT_TYPES as readonly string[]).includes(r.documentType ?? ''));
    const ceds = list.filter((r) => r.kind === 'cedula' && read(r) && (CEDULA_DOCUMENT_TYPES as readonly string[]).includes(r.documentType ?? ''));
    const valid = (r: DocReading) => r.original === true && r.expired !== true && r.signsOfEditing !== true;
    const claimCedula = digits(f.claim.cedula);
    const numberOk = (r: DocReading) => !!claimCedula && digits(r.cedulaNumber) === claimCedula;

    const evidence: DocumentEvidence = {
        idRead: ids.length > 0,
        idNameMatches: ids.some(named),
        idValid: ids.some((r) => named(r) && valid(r)),
        cedulaDocRead: ceds.length > 0,
        cedulaNumberMatches: ceds.some(numberOk),
        cedulaNameMatches: ceds.some(named),
    };
    const idOk = evidence.idValid;
    const cedOk = ceds.some((r) => numberOk(r) && named(r) && r.signsOfEditing !== true);

    const reasons: string[] = [];
    if (!list.length) reasons.push('Documents were not read');
    else {
        const failed = list.filter((r) => !read(r));
        if (failed.length) reasons.push(`Could not read ${failed.map((r) => `${r.kind === 'cedula' ? 'cédula document' : 'photo ID'} (${r.status})`).join(', ')}`);
        if (!idOk) reasons.push(!evidence.idRead ? 'No readable photo ID'
            : !evidence.idNameMatches ? 'Name on the photo ID does not match the registry doctor'
                : 'Photo ID looks expired, edited or not an original');
        if (!cedOk) reasons.push(!evidence.cedulaDocRead ? 'No readable cédula document'
            : !evidence.cedulaNumberMatches ? 'Cédula number on the document is not the claim\'s'
                : !evidence.cedulaNameMatches ? 'Name on the cédula document does not match the registry doctor'
                    : 'Cédula document looks edited');
    }
    return { ok: idOk && cedOk, reasons, evidence };
}

/** The reasons claim_auto_facts (0081) and claim_contact_doubts (0085) give, in words. */
const CONTACT_DOUBT: Record<string, string> = {
    self_listed: 'the listing was added by its own team',
    linked_to_a_clinic: 'the listing is, or was, a doctor at a clinic',
    edited_by_a_person: 'a person has edited the listing',
    set_by_a_person: 'a person set the phone or e-mail',
    edited_before_tracking: 'the listing was edited before changes were recorded',
    not_checked: 'not checked',
};

export interface EvaluateOptions {
    /** CLAIM_DOC_READ is on: the `idcheck` rule applies. */
    requireDocumentRead?: boolean;
    /** What the AI read; null or missing when the documents were not read. */
    documents?: DocReading[] | null;
}

export function evaluateClaim(f: ClaimFacts, opts: EvaluateOptions = {}): ClaimEvaluation {
    const passed: string[] = [];
    const reasons: string[] = [];
    const rule = (name: string, ok: boolean, why: string) => { if (ok) passed.push(name); else reasons.push(why); };

    const accountEmail = (f.account.email ?? '').trim().toLowerCase() || null;
    const listingEmail = (f.listing.email ?? '').trim().toLowerCase() || null;

    rule('pending', f.claim.status === 'pending' && f.listing.status === 'live', 'Claim is not pending, or the listing is not live');
    rule('doctor', f.claim.role === 'doctor', 'Claimant is not the doctor (owner or staff claims always go to a person)');
    rule('mexico', (f.listing.country ?? '').toUpperCase() === 'MX', 'Not a Mexican listing: no US doctors are used for now');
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
    const domainShared = Math.max(f.listing.websiteShared, f.listing.domainShared);
    const viaDomain = dom.ok && domainShared <= MAX_SHARED_CHANNEL;
    const channel: ClaimEvaluation['evidence']['channel'] = exact ? 'listing_email' : viaDomain ? 'website_domain' : null;
    const doubts = f.listing.contactDoubts ?? ['not_checked'];
    const channelOk = f.account.emailConfirmed && channel !== null && doubts.length === 0;
    const docMode = !!opts.requireDocumentRead;
    // With the documents read, they are the proof and the channel is a bonus;
    // the sign-in e-mail must still be confirmed.
    if (docMode) {
        if (channelOk) passed.push('channel');
        rule('confirmed', f.account.emailConfirmed, 'Sign-in e-mail not confirmed');
    } else rule('channel', channelOk,
        !f.account.emailConfirmed ? 'Sign-in e-mail not confirmed'
            : channel !== null ? `Someone else may have set the listing's e-mail or website: ${doubts.map((d) => CONTACT_DOUBT[d] ?? d).join(', ')}`
            : accountEmail && listingEmail && accountEmail === listingEmail ? `Listing e-mail is shared by ${f.listing.emailShared} listings`
                : dom.ok ? `Website domain is shared by ${domainShared} listings`
                    : 'Sign-in e-mail is neither the listing\'s e-mail nor on its website\'s own domain');

    const docs = [...new Set(f.claim.documents)].sort();
    rule('documents', docs.includes('government_id') && docs.includes('cedula'), 'Photo ID or cédula document missing');

    const blockers: string[] = [];
    if (f.context.listingOwners > 0) blockers.push('listing already has an owner');
    if (f.context.rivalOpenClaims > 0) blockers.push('someone else is also claiming this listing');
    if (f.context.claimantOpenClaims > 0) blockers.push('account has other open claims');
    if (f.context.claimantRejectedClaims > 0) blockers.push('account had a claim rejected');
    if (f.claim.personDecided) blockers.push('a person already decided on this claim or asked for more');
    if (f.claim.previouslyUndone) blockers.push('an admin undid an earlier auto-approval of this claim');
    rule('clean', blockers.length === 0, `Needs a person: ${blockers.join('; ')}`);

    const docCheck = docMode ? checkDocuments(f, opts.documents) : null;
    if (docCheck) rule('idcheck', docCheck.ok, `${DOC_REASON_PREFIX} ${docCheck.reasons.join('; ')}`);
    const proof: ClaimEvaluation['evidence']['proof'] = docCheck?.ok
        ? (channelOk ? 'channel+documents' : 'documents')
        : !docMode && channelOk ? 'channel' : null;

    return {
        ruleVersion: docMode ? `${CLAIM_RULE_VERSION}+${DOC_RULE_VERSION}` : CLAIM_RULE_VERSION,
        decision: reasons.length === 0 ? 'approve' : 'hold',
        passed,
        reasons,
        evidence: {
            channel,
            proof,
            emailDomain: channel === 'website_domain' ? dom.domain : null,
            websiteHost: dom.host,
            nameTokensMatched: name.matched,
            nameTokensNeeded: name.needed,
            cedulaOnFile: onFile,
            documents: docs,
            ...(docCheck ? { documentCheck: opts.documents?.length ? docCheck.evidence : null } : {}),
        },
    };
}

/**
 * With CLAIM_DOC_READ on: the claim passes every rule but the document check,
 * so reading its documents could approve it. Only such claims have their
 * photo ID and cédula sent to the AI.
 */
export function readyForDocuments(f: ClaimFacts): boolean {
    const v = evaluateClaim(f, { requireDocumentRead: true, documents: null });
    return v.reasons.length > 0 && v.reasons.every((r) => r.startsWith(DOC_REASON_PREFIX));
}
