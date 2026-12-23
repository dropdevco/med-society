import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider, ProviderSocials } from '../../types/provider';
import { supabase } from '../../lib/supabase';
import { normalizeSocial, normalizeWebsite, SOCIAL_NETWORKS, type SocialNetwork } from '../../utils/socials';
import { IconCheck } from '../icons/Icons';
import { ClinicAvatarUploader } from './ClinicAvatarUploader';
import { HoursEditor } from './HoursEditor';
import { InsurancePicker } from './InsurancePicker';
import { LanguagePicker } from './LanguagePicker';
import { ListingKindCard } from './ListingKindCard';
import { SocialLinksEditor, type SocialDraft } from './SocialLinksEditor';
import { ServicesEditor } from './ServicesEditor';
import { useToast } from './toastContext';
import { draftsOf, sameServices, serviceLimit, servicesPatch, tidyServices, type ServiceDraft } from '../../utils/serviceEdits';
import { insurerLimit, sameInsurers } from '../../utils/insurerNames';
import { DAYS, dayError, hoursColumn, hoursDraftOf, sameHours, type HoursDraft } from '../../utils/openingHours';
import { fetchMyProviderRows } from '../../lib/providerRead';
import { normalizeProvider } from '../../utils/normalizeProvider';
import { classifyMiss, mergeOnReload, onNewerCopy, type Same } from '../../utils/staleSave';
import { confirmDialog } from '../form/confirm';

/**
 * The listing, as the clinic can edit it.
 *
 * Only the columns the database will actually accept. `tier`, `verified`,
 * `promoted`, `featuredRank`, `rating` and `reviewCount` are missing from the
 * UPDATE grant, so a request carrying them is rejected outright; this form
 * stays in step with that on purpose rather than offering a field that would
 * silently fail. What we sell and what we measure are not the clinic's to
 * write; what the clinic knows about itself is.
 */
interface Draft {
    name: string;
    phone: string;
    website: string;
    email: string;
    address: string;
    description: string;
    languages: string[];
    socials: SocialDraft;
    services: ServiceDraft[];
    insurances: string[];
    hours: HoursDraft;
}

const DESCRIPTION_MAX = 1200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function makeDraft(c: Provider): Draft {
    const socials = {} as SocialDraft;
    for (const n of SOCIAL_NETWORKS) socials[n.key] = c.socials?.[n.key] ?? '';
    return {
        name: c.name ?? '',
        phone: c.phone ?? '',
        website: c.website ?? '',
        email: c.email ?? '',
        address: c.address ?? '',
        description: c.description ?? '',
        languages: [...(c.languages ?? [])],
        socials,
        services: draftsOf(c.services),
        insurances: [...(c.insurances ?? [])],
        hours: hoursDraftOf(c.hours),
    };
}

/** Order-insensitive for languages, so re-ticking the same set is not "dirty". Services, insurers and hours have their own comparisons. */
const snapshot = (d: Draft) => JSON.stringify({ ...d, languages: [...d.languages].sort(), services: undefined, insurances: undefined, hours: undefined });
const sameLanguages = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

/** How two copies of a field are compared when someone else saved meanwhile (src/utils/staleSave.ts). */
const SAME: Same<Draft> = { languages: sameLanguages, services: sameServices, insurances: sameInsurers, hours: sameHours };

/** The heading each field has in this form, to name the fields both people changed. */
const FIELD_LABEL: Record<keyof Draft, string> = {
    name: 'account.fieldName', phone: 'account.fieldPhone', website: 'account.fieldWebsite', email: 'account.fieldEmail',
    address: 'account.fieldAddress', description: 'account.fieldDescription', languages: 'account.fieldLanguages',
    socials: 'account.socialTitle', services: 'account.services.title', insurances: 'account.insurance.title', hours: 'account.hours.title',
};

/** Someone else saved this listing after this copy was read: what it is now. */
interface Conflict { fresh: Draft; version: string | null; clashes: (keyof Draft)[] }

/** Nothing was changed: the listing was saved by someone else since `base`, or is no longer this user's. */
type CasMiss = { kind: 'not_yours' } | { kind: 'check_failed' } | { kind: 'adopt' | 'conflict'; fresh: Draft; version: string | null };

export function ClinicProfileForm({ clinic, onSaved, onDirtyChange, canSetKind = true, canEditContact = true }: {
    clinic: Provider;
    onSaved: () => void;
    onDirtyChange?: (dirty: boolean) => void;
    /** Only an owner says whether the listing is a clinic or one doctor. */
    canSetKind?: boolean;
    /** Whether this user may change the listing's phone and e-mail (useMyClinic: owners only once 0085 is applied). */
    canEditContact?: boolean;
}) {
    const { t, i18n } = useTranslation();
    const toast = useToast();
    const [draft, setDraft] = useState<Draft>(() => makeDraft(clinic));
    const [saved, setSaved] = useState<Draft>(draft);
    const [touched, setTouched] = useState<Set<string>>(new Set());
    const [attempted, setAttempted] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [justSaved, setJustSaved] = useState(false);
    // The version of the listing this form's `saved` copy was read at. Every save is
    // refused unless the row still has it (compare-and-set on updated_at).
    const [base, setBase] = useState<string | null>(clinic.updated_at ?? null);
    const [conflict, setConflict] = useState<Conflict | null>(null);
    const [seenVersion, setSeenVersion] = useState<string | null>(clinic.updated_at ?? null);

    const servicesChanged = useMemo(() => !sameServices(draft.services, saved.services), [draft.services, saved.services]);
    const insurancesChanged = !sameInsurers(draft.insurances, saved.insurances);
    const hoursChanged = !sameHours(draft.hours, saved.hours);
    const dirty = useMemo(() => snapshot(draft) !== snapshot(saved), [draft, saved]) || servicesChanged || insurancesChanged || hoursChanged;

    // The dashboard read the listing again (after a picture change, a kind change, or
    // someone else's save). Not editing: show it. Editing, and none of these fields
    // changed: carry on from the new version. Otherwise the next save offers the choice.
    const incoming = clinic.updated_at ?? null;
    if (incoming !== seenVersion) {
        setSeenVersion(incoming);
        if (incoming !== base && !busy) {
            const fresh = makeDraft(clinic);
            const what = onNewerCopy(dirty, fresh, saved, SAME);
            if (what === 'reset') { setDraft(fresh); setSaved(fresh); setBase(incoming); }
            else if (what === 'adopt') setBase(incoming);
        }
    }

    useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
    useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

    // Closing the tab with unsaved work is the one loss the in-app guard cannot catch.
    useEffect(() => {
        if (!dirty) return;
        const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
        window.addEventListener('beforeunload', h);
        return () => window.removeEventListener('beforeunload', h);
    }, [dirty]);

    useEffect(() => {
        if (!justSaved) return;
        const id = window.setTimeout(() => setJustSaved(false), 2600);
        return () => window.clearTimeout(id);
    }, [justSaved]);

    const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
        setDraft((d) => ({ ...d, [key]: value }));
        setJustSaved(false);
    };
    const touch = (key: string) => setTouched((s) => new Set(s).add(key));

    // Inline validation, derived rather than stored.
    const websiteRes = normalizeWebsite(draft.website);
    const errors: Record<string, string | undefined> = {
        name: draft.name.trim() ? undefined : t('account.errNameRequired'),
        // Only when they can fix it: a stored address in a bad format must not block staff from saving the rest.
        email: canEditContact && draft.email.trim() && !EMAIL_RE.test(draft.email.trim()) ? t('account.errEmail') : undefined,
        website: websiteRes.error ? t('account.errWebsite') : undefined,
    };
    const show = (key: string) => (touched.has(key) || attempted) && errors[key];
    const socialResults = SOCIAL_NETWORKS.map((n) => ({ n, res: normalizeSocial(n.key, draft.socials[n.key]) }));
    const socialsInvalid = socialResults.some((r) => r.res.error);
    const servicesLimit = serviceLimit(saved.services);
    const tidy = tidyServices(draft.services, servicesLimit);
    // Only an edited list can block a save: an imported one (placeholder "$1" prices, 60 rows)
    // must not stop the clinic saving its phone number.
    const servicesInvalid = servicesChanged && (tidy.errors.some(Boolean) || tidy.tooMany);
    const hoursInvalid = hoursChanged && DAYS.some((d) => dayError(draft.hours[d]));
    const hasErrors = !!(errors.name || errors.email || errors.website) || hoursInvalid || socialsInvalid || servicesInvalid;

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!supabase || busy) return;
        setAttempted(true);
        setError(null);

        if (hasErrors) {
            setError(t('account.fixErrors'));
            const firstBad =
                (errors.name && 'acct-name') || (errors.email && 'acct-email') || (errors.website && 'acct-website') ||
                (hoursInvalid && 'acct-hours') || (servicesInvalid && 'acct-services') || (socialsInvalid && 'acct-socials') || undefined;
            document.getElementById(firstBad ?? 'acct-name')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
        }

        setBusy(true);

        // Empty strings go back as null rather than as "", so a cleared field
        // reads as absent everywhere else in the app: `provider.phone && ...`
        // is the idiom throughout, and "" would render an empty contact row.
        const patch: Record<string, unknown> = {
            name: draft.name.trim(),
            website: websiteRes.url ?? null,
            address: draft.address.trim() || null,
            description: draft.description.trim() || null,
            updated_at: new Date().toISOString(),
        };
        // Only when it changed: the database confirms languages by watching
        // this column (migration 0004), so sending it is what turns "not
        // specified" into a stated fact, and re-sending it unchanged is noise.
        const languagesChanged = !sameLanguages(draft.languages, saved.languages);
        if (languagesChanged) patch.languages = draft.languages;
        // Phone and e-mail only when changed, and only from someone who may change them: saving the
        // rest never trips the owner-only rule, nor records a contact change nobody made (0085).
        if (canEditContact && draft.phone.trim() !== saved.phone.trim()) patch.phone = draft.phone.trim() || null;
        if (canEditContact && draft.email.trim() !== saved.email.trim()) patch.email = draft.email.trim() || null;
        // Only when edited, so saving anything else never rewrites an imported list. Both columns
        // together: the "From $X" chip, sorting and the price filter read priceFromMxn.
        const sPatch = servicesPatch(draft.services, saved.services);
        if (sPatch) Object.assign(patch, sPatch);
        // The same for these two: an untouched list, or hours in an older format, stays as it is.
        if (insurancesChanged) patch.insurances = draft.insurances;
        if (hoursChanged) patch.hours = hoursColumn(draft.hours);

        // Only if nobody has saved this listing since this copy was read: otherwise the
        // database changes no row, and the other person's work stays.
        const write = (version: string | null) => {
            const q = supabase!.from('providers').update(patch).eq('id', clinic.id);
            return (version ? q.eq('updated_at', version) : q.is('updated_at', null)).select('id, updated_at');
        };
        let { data: changed, error: err } = await write(base);
        if (!err && !changed?.length) {
            let miss = await whyNothingChanged();
            // Saved meanwhile, but nothing this form edits (a new picture): save on the new version, once.
            if (miss.kind === 'adopt') {
                setBase(miss.version);
                ({ data: changed, error: err } = await write(miss.version));
                if (!err && !changed?.length) {
                    miss = await whyNothingChanged();
                    if (miss.kind === 'adopt') miss = { kind: 'check_failed' };
                }
            }
            if (!err && !changed?.length) {
                setBusy(false);
                toast(t('account.saveFailed'), 'error');
                if (miss.kind === 'conflict') {
                    setConflict({ fresh: miss.fresh, version: miss.version, clashes: clashesOf(miss.fresh) });
                    setError(null);
                    window.requestAnimationFrame(() => document.getElementById('acct-conflict')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
                } else {
                    // The database skips a listing you may no longer edit without calling it an error: a doctor
                    // who claimed the profile while a clinic had this form open (0095). Never say "Saved" then.
                    setError(t(miss.kind === 'check_failed' ? 'account.stale.checkFailed' : 'account.saveNotYours'));
                }
                return;
            }
        }
        if (err) {
            setBusy(false);
            // Refused although this form let them try: a doctor profile the clinic manages whose doctor
            // has claimed it, so the phone and e-mail are the doctor's own.
            setError(err.message.includes('owner_only')
                ? t(canEditContact ? 'account.contactDoctorOwns' : 'team.err.owner_only')
                : err.message);
            toast(t('account.saveFailed'), 'error');
            return;
        }

        let version = (changed?.[0] as { updated_at?: string | null } | undefined)?.updated_at ?? (patch.updated_at as string);
        setConflict(null);

        // Canonicalise what the owner typed, so the boxes now show what was stored.
        const nextDraft: Draft = {
            ...draft,
            name: draft.name.trim(),
            website: websiteRes.url ?? '',
            socials: { ...draft.socials },
            services: sPatch ? draftsOf(sPatch.services) : draft.services,
        };
        let nextSaved: Draft = { ...nextDraft, socials: { ...saved.socials } };

        // Socials go in their own request: it is a separate column with its own
        // grant, and a permission problem there must not lose the rest of the save.
        const socialsChanged = SOCIAL_NETWORKS.some((n) => draft.socials[n.key] !== saved.socials[n.key]);
        let socialsFailed: string | null = null;
        if (socialsChanged) {
            const merged: ProviderSocials = { ...(clinic.socials ?? {}) };
            for (const { n, res } of socialResults) {
                if (res.url) merged[n.key] = res.url;
                else delete merged[n.key];
                nextDraft.socials[n.key] = res.url ?? '';
            }
            // On the version the first request just wrote: anyone saving in between wins, and this says so.
            const { data: sRows, error: sErr } = await supabase
                .from('providers')
                .update({ socials: merged, updated_at: new Date().toISOString() })
                .eq('id', clinic.id)
                .eq('updated_at', version)
                .select('updated_at');
            if (sErr) socialsFailed = sErr.message;
            else if (!sRows?.length) socialsFailed = t('account.stale.socialsMoved');
            else {
                nextSaved = { ...nextDraft };
                version = (sRows[0] as { updated_at?: string | null }).updated_at ?? version;
            }
        } else {
            nextSaved = { ...nextDraft, socials: { ...saved.socials } };
        }

        setBusy(false);
        setDraft(nextDraft);
        setSaved(nextSaved);
        setBase(version);
        setAttempted(false);
        onSaved();

        if (socialsFailed) {
            setError(t('account.socialsSaveFailed', { detail: socialsFailed }));
            toast(t('account.savedPartial'), 'error');
        } else {
            setJustSaved(true);
            toast(t('account.savedToast'));
        }
    };

    /** After a save that changed no row: read the listing again and say why. */
    async function whyNothingChanged(): Promise<CasMiss> {
        let rows: Record<string, unknown>[];
        try { rows = await fetchMyProviderRows([clinic.id]); } catch { return { kind: 'check_failed' }; }
        const row = rows.find((r) => r.id === clinic.id);
        if (!row) return { kind: 'not_yours' };
        const now = normalizeProvider(row);
        const fresh = makeDraft(now);
        const kind = classifyMiss(fresh, saved, SAME);
        return kind === 'not_yours' ? { kind } : { kind, fresh, version: now.updated_at ?? null };
    }

    const clashesOf = (fresh: Draft) => mergeOnReload(draft, saved, fresh, SAME, ['socials']).clashes;

    /** Load the other person's save and put this person's changes back on top: they still have to press Save. */
    const keepMine = () => {
        if (!conflict) return;
        const { draft: merged } = mergeOnReload(draft, saved, conflict.fresh, SAME, ['socials']);
        setDraft(merged);
        setSaved(conflict.fresh);
        setBase(conflict.version);
        setConflict(null);
        setError(null);
        toast(t('account.stale.loadedKept'));
        onSaved();
    };

    /** Load the other person's save and drop what this person typed, after asking. */
    const takeTheirs = async () => {
        if (!conflict) return;
        const ok = await confirmDialog(t('account.stale.dropConfirm'), { confirm: t('account.stale.dropYes'), cancel: t('account.stale.dropNo'), danger: true });
        if (!ok) return;
        setDraft(conflict.fresh);
        setSaved(conflict.fresh);
        setBase(conflict.version);
        setConflict(null);
        setError(null);
        setTouched(new Set());
        setAttempted(false);
        onSaved();
    };

    const conflictTime = conflict?.version
        ? new Date(conflict.version).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' })
        : null;

    const discard = () => {
        setDraft(saved);
        setTouched(new Set());
        setAttempted(false);
        setError(null);
    };

    const socialCount = SOCIAL_NETWORKS.filter((n) => draft.socials[n.key].trim()).length;

    return (
        <form onSubmit={submit} className="acct-form" noValidate>
            <ClinicAvatarUploader clinic={clinic} onChanged={onSaved} />
            <ListingKindCard clinic={clinic} onSaved={onSaved} canChange={canSetKind} />

            <section className="acct-card" aria-labelledby="acct-basics-title">
                <h2 id="acct-basics-title" className="acct-card-title">{t('account.sectionBasics')}</h2>

                <div className="acct-field">
                    <label htmlFor="acct-name">{t('account.fieldName')}</label>
                    <input
                        id="acct-name" value={draft.name}
                        aria-invalid={!!show('name') || undefined}
                        onChange={(e) => set('name', e.target.value)}
                        onBlur={() => touch('name')}
                    />
                    {show('name') && <p className="acct-msg acct-msg--error" role="alert">{errors.name}</p>}
                </div>

                <div className="acct-grid2">
                    <div className="acct-field">
                        <label htmlFor="acct-phone">{t('account.fieldPhone')}</label>
                        <input
                            id="acct-phone" type="tel" inputMode="tel" value={draft.phone}
                            readOnly={!canEditContact} aria-describedby={canEditContact ? undefined : 'acct-contact-owner'}
                            onChange={(e) => set('phone', e.target.value)}
                        />
                        {!canEditContact && <p id="acct-contact-owner" className="acct-hint">{t('account.contactOwnerOnly')}</p>}
                    </div>
                    <div className="acct-field">
                        <label htmlFor="acct-email">{t('account.fieldEmail')}</label>
                        <input
                            id="acct-email" type="email" value={draft.email}
                            readOnly={!canEditContact} aria-describedby={canEditContact ? undefined : 'acct-contact-owner'}
                            aria-invalid={!!show('email') || undefined}
                            onChange={(e) => set('email', e.target.value)}
                            onBlur={() => touch('email')}
                        />
                        {show('email') && <p className="acct-msg acct-msg--error" role="alert">{errors.email}</p>}
                    </div>
                </div>

                <div className="acct-field">
                    <label htmlFor="acct-website">{t('account.fieldWebsite')}</label>
                    <input
                        id="acct-website" inputMode="url" placeholder="https://yourclinic.com"
                        autoCapitalize="none" spellCheck={false} value={draft.website}
                        aria-invalid={!!show('website') || undefined}
                        onChange={(e) => set('website', e.target.value)}
                        onBlur={() => touch('website')}
                    />
                    {show('website')
                        ? <p className="acct-msg acct-msg--error" role="alert">{errors.website}</p>
                        : websiteRes.url && websiteRes.url !== draft.website.trim() && (
                            <p className="acct-hint">{t('account.willSaveAs', { url: websiteRes.url })}</p>
                        )}
                </div>

                <div className="acct-field">
                    <label htmlFor="acct-address">{t('account.fieldAddress')}</label>
                    <input id="acct-address" value={draft.address} onChange={(e) => set('address', e.target.value)} />
                    <p className="acct-hint">{t('account.fieldAddressHint')}</p>
                </div>

                <div className="acct-field">
                    <label htmlFor="acct-description">{t('account.fieldDescription')}</label>
                    <textarea
                        id="acct-description" maxLength={DESCRIPTION_MAX} value={draft.description}
                        onChange={(e) => set('description', e.target.value)}
                    />
                    <p className="acct-hint acct-hint--split">
                        <span>{t('account.fieldDescriptionHint')}</span>
                        <span className="acct-counter">{draft.description.length}/{DESCRIPTION_MAX}</span>
                    </p>
                </div>
            </section>

            <section id="acct-hours" className="acct-card" aria-labelledby="acct-hours-title" tabIndex={-1}>
                <h2 id="acct-hours-title" className="acct-card-title">{t('account.hours.title')}</h2>
                <p className="acct-muted">{t('account.hours.intro')}</p>
                <HoursEditor value={draft.hours} onChange={(v) => set('hours', v)} showErrors={attempted} />
            </section>

            {/*
              The only real source of language data in the directory: every
              listing that has not claimed itself shows "not specified" rather
              than a guess, because nothing upstream ever asked a clinic what
              it speaks. Choosing here is what turns that into a fact.
            */}
            <section id="acct-languages" className="acct-card" aria-labelledby="acct-lang-title" tabIndex={-1}>
                <h2 id="acct-lang-title" className="acct-card-title">{t('account.fieldLanguages')}</h2>
                <p className="acct-muted">{t('account.languagesIntro')}</p>
                <LanguagePicker
                    value={draft.languages}
                    onChange={(v) => set('languages', v)}
                    confirmed={clinic.languagesConfirmed}
                />
            </section>

            {/* Until now only imports filled `services`, so a self-listed clinic had no prices,
                no "From $X" chip and no place under the price filter (issue #163). */}
            <section id="acct-services" className="acct-card" aria-labelledby="acct-services-title" tabIndex={-1}>
                <div className="acct-card-head">
                    <h2 id="acct-services-title" className="acct-card-title">{t('account.services.title')}</h2>
                    {tidy.priceFromMxn != null && (
                        <span className="acct-pill">{t('account.services.fromPill', { price: `$${tidy.priceFromMxn.toLocaleString('en-US')} MXN` })}</span>
                    )}
                </div>
                <p className="acct-muted">{t('account.services.intro')}</p>
                <ServicesEditor
                    value={draft.services}
                    onChange={(v) => set('services', v)}
                    errors={tidy.errors}
                    showErrors={attempted && servicesChanged}
                    limit={servicesLimit}
                />
            </section>

            <section id="acct-insurance" className="acct-card" aria-labelledby="acct-insurance-title" tabIndex={-1}>
                <h2 id="acct-insurance-title" className="acct-card-title">{t('account.insurance.title')}</h2>
                <p className="acct-muted">{t('account.insurance.intro')}</p>
                <InsurancePicker value={draft.insurances} onChange={(v) => set('insurances', v)} limit={insurerLimit(saved.insurances)} />
            </section>

            <section id="acct-socials" className="acct-card" aria-labelledby="acct-social-title" tabIndex={-1}>
                <div className="acct-card-head">
                    <h2 id="acct-social-title" className="acct-card-title">{t('account.socialTitle')}</h2>
                    <span className="acct-pill">{t('account.socialCount', { count: socialCount })}</span>
                </div>
                <p className="acct-muted">{t('account.socialIntro')}</p>
                <SocialLinksEditor
                    value={draft.socials}
                    onChange={(k: SocialNetwork, v) => {
                        setDraft((d) => ({ ...d, socials: { ...d.socials, [k]: v } }));
                        setJustSaved(false);
                    }}
                    showAllErrors={attempted}
                />
            </section>

            {conflict && (
                <div id="acct-conflict" className="acct-callout acct-callout--warn" role="alert">
                    <div>
                        <p className="acct-callout-title">{t('account.stale.title')}</p>
                        <p className="acct-muted">
                            {conflictTime ? t('account.stale.bodyAt', { time: conflictTime }) : t('account.stale.body')}
                        </p>
                        {conflict.clashes.length > 0 && (
                            <p className="acct-muted">
                                {t('account.stale.clashes', { fields: conflict.clashes.map((k) => t(FIELD_LABEL[k])).join(', ') })}
                            </p>
                        )}
                    </div>
                    <div className="acct-callout-actions">
                        <button type="button" className="acct-btn acct-btn--sm" onClick={keepMine}>{t('account.stale.keepMine')}</button>
                        <button type="button" className="acct-btn acct-btn--ghost acct-btn--sm" onClick={() => void takeTheirs()}>{t('account.stale.takeTheirs')}</button>
                    </div>
                </div>
            )}

            {error && <p role="alert" className="acct-msg acct-msg--error acct-msg--block">{error}</p>}

            <div className={`acct-savebar${dirty ? ' is-dirty' : ''}`}>
                <span className="acct-savebar-state" aria-live="polite">
                    {justSaved
                        ? <><IconCheck size={15} weight={2.4} /> {t('account.saved')}</>
                        : dirty ? <><span className="acct-dot" /> {t('account.unsaved')}</> : t('account.allSaved')}
                </span>
                <span className="acct-savebar-actions">
                    {dirty && !busy && (
                        <button type="button" className="acct-btn acct-btn--ghost" onClick={discard}>
                            {t('account.discard')}
                        </button>
                    )}
                    <button type="submit" disabled={busy || !dirty} className="acct-btn">
                        {busy ? t('account.working') : t('account.save')}
                    </button>
                </span>
            </div>

            {/* Moving a pin is a geocoding job, not a text field, and the two
                columns that place a listing on the map are not in the update
                grant. Say who to ask rather than showing a dead input. */}
            <p className="acct-fine">{t('account.locationNote')}</p>
        </form>
    );
}
