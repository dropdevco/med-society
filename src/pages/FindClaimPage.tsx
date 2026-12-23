import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AuthShell, Field } from '../components/account/AuthShell';
import { authButton } from '../components/account/authStyles';
import { Select } from '../components/form/Select';
import { IconArrowRight, IconClinic, IconMapPin, IconSearch } from '../components/icons/Icons';
import { findListingsToClaim, queryKind, type ClaimRegion, type FindResult, type ListingToClaim } from '../lib/findClaim';
import { track } from '../lib/posthog';
import { portraitUrl } from '../utils/images';
import '../components/borderhealth/onboarding/onboarding.css';

const REGIONS: ClaimRegion[] = ['any', 'tijuana', 'juarez'];

/**
 * /claim — find your listing and claim it, with nothing in between.
 *
 * A doctor or a clinic types a name or a cédula profesional, picks their
 * listing and goes straight to its claim form (/claim/<id>), which asks them to
 * sign in on the way. Searching needs no account.
 *
 * Name searches use the public matcher (bh_match_providers), which never
 * returns contact details. Cédula searches go through /api/claim-find, which
 * answers only for an exact cédula and returns the same public fields. Nobody
 * is ever asked for our internal doctor id.
 *
 * The border health study stays at /borderhealth: it is linked at the bottom,
 * and "not listed yet" goes to its listing form, which is where a new listing
 * is made today.
 */
export function FindClaimPage() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [query, setQuery] = useState('');
    const [region, setRegion] = useState<ClaimRegion>('any');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<FindResult | null>(null);
    const [tooShort, setTooShort] = useState(false);
    // Only the latest search may paint the results.
    const seq = useRef(0);
    const resultsRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const prev = document.title;
        document.title = `${t('findClaim.title')} · MedSociety`;
        return () => { document.title = prev; };
    }, [t]);

    const search = async (e: FormEvent) => {
        e.preventDefault();
        const kind = queryKind(query);
        if (kind === 'short') { setTooShort(true); setResult(null); return; }
        setTooShort(false);
        setBusy(true);
        const mine = ++seq.current;
        // What kind of search, never what was typed.
        track('claim_find_search', { by: kind, region });
        const res = await findListingsToClaim(query, region);
        if (mine !== seq.current) return;
        setResult(res);
        setBusy(false);
        // Screen readers and small screens: move to what came back.
        requestAnimationFrame(() => resultsRef.current?.focus());
    };

    const pick = (m: ListingToClaim) => {
        track('claim_find_pick', { owned: m.owned, by: result?.kind === 'ok' ? result.by : null });
        navigate(`/claim/${m.id}`);
    };

    const kind = queryKind(query);

    return (
        <AuthShell wide title={t('findClaim.title')} subtitle={t('findClaim.subtitle')}>
            <form onSubmit={search} noValidate style={{ display: 'grid', gap: '1rem', marginBottom: '1.5rem' }}>
                <Field label={t('findClaim.queryLabel')} hint={t('findClaim.queryHint')}>
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => { setQuery(e.target.value); setTooShort(false); }}
                        maxLength={120}
                        autoComplete="off"
                        enterKeyHint="search"
                        inputMode={kind === 'cedula' ? 'numeric' : 'text'}
                        aria-describedby={tooShort ? 'find-claim-short' : undefined}
                    />
                </Field>
                <Field label={t('findClaim.regionLabel')}>
                    <Select value={region} onChange={(v) => setRegion(v as ClaimRegion)} aria-label={t('findClaim.regionLabel')}>
                        {REGIONS.map((r) => <option key={r} value={r}>{t(`findClaim.region.${r}`)}</option>)}
                    </Select>
                </Field>
                {tooShort && <p id="find-claim-short" role="alert" className="ms-claim-note warn">{t('findClaim.tooShort')}</p>}
                <button type="submit" className="press" style={authButton} disabled={busy}>
                    <IconSearch size={16} weight={2} />
                    {busy ? t('findClaim.searching') : t('findClaim.search')}
                </button>
            </form>

            <div ref={resultsRef} tabIndex={-1} aria-live="polite" style={{ outline: 'none' }}>
                {result && <Results result={result} onPick={pick} />}
            </div>

            <div className="ms-claim-note" style={{ marginTop: '1.75rem' }}>
                <strong>{t('findClaim.notListedTitle')}</strong>
                <p style={{ marginTop: '0.35rem' }}>{t('findClaim.notListedBody')}</p>
                <Link to="/borderhealth?seg=provider&by=listing" className="press bho-secondary" style={{ display: 'block', textAlign: 'center', textDecoration: 'none', marginTop: '0.75rem' }}>
                    {t('findClaim.notListedCta')}
                </Link>
            </div>

            <p style={{ textAlign: 'center', fontSize: '0.84rem', color: 'var(--gray-500)', marginTop: '1.5rem', lineHeight: 1.6 }}>
                {t('findClaim.studyLine')}{' '}
                <Link to="/borderhealth" style={{ textDecoration: 'underline' }}>{t('findClaim.studyLink')}</Link>
            </p>
        </AuthShell>
    );
}

function Results({ result, onPick }: { result: FindResult; onPick: (m: ListingToClaim) => void }) {
    const { t } = useTranslation();
    if (result.kind === 'failed') {
        return <p role="alert" className="ms-claim-note warn">{t(result.reason === 'too_many' ? 'findClaim.tooMany' : 'findClaim.failed')}</p>;
    }
    if (result.matches.length === 0) {
        return (
            <div className="ms-claim-note">
                <strong>{t('findClaim.noneTitle')}</strong>
                <p style={{ marginTop: '0.35rem' }}>{t(result.by === 'cedula' ? 'findClaim.noneCedula' : 'findClaim.noneName')}</p>
            </div>
        );
    }
    return (
        <>
            <p style={{ fontWeight: 700, marginBottom: '0.75rem' }}>{t('findClaim.found', { count: result.matches.length })}</p>
            <ul className="bho-matches">
                {result.matches.map((m) => <ListingCard key={m.id} m={m} onPick={() => onPick(m)} />)}
            </ul>
        </>
    );
}

function ListingCard({ m, onPick }: { m: ListingToClaim; onPick: () => void }) {
    const { t } = useTranslation();
    const [imgOk, setImgOk] = useState(true);
    const photo = portraitUrl(m.imageUrl ?? undefined);
    const where = [m.address, m.city].filter((x, i, arr) => x && arr.indexOf(x) === i).join(' · ');
    return (
        <li className="bho-match">
            <div className="bho-match-head">
                {photo && imgOk ? (
                    <img className="bho-thumb" src={photo} alt="" loading="lazy" onError={() => setImgOk(false)} />
                ) : (
                    <div className="bho-thumb bho-thumb-empty" aria-hidden="true"><IconClinic size={24} /></div>
                )}
                <div style={{ minWidth: 0 }}>
                    <p className="bho-match-name">{m.name}</p>
                    {where && (
                        <p className="bho-match-addr">
                            <IconMapPin size={14} weight={2} />
                            <span>{where}</span>
                        </p>
                    )}
                </div>
            </div>
            {m.specialty.length > 0 && (
                <div className="bho-chips">
                    {m.specialty.slice(0, 4).map((k) => (
                        <span key={k} className="bho-chip">{t(`specialties.${k}`, { defaultValue: k })}</span>
                    ))}
                </div>
            )}
            <Link to={`/providers/${m.id}`} target="_blank" rel="noopener" style={{ fontSize: '0.82rem', textDecoration: 'underline', color: 'var(--gray-400)' }}>
                {t('findClaim.viewListing')}
            </Link>
            {m.owned ? (
                <>
                    <p className="bho-owned">{t('findClaim.owned')}</p>
                    <button type="button" className="press bho-secondary" onClick={onPick}>{t('findClaim.claimAnyway')}</button>
                </>
            ) : (
                <button type="button" className="press" style={{ ...authButton, width: '100%' }} onClick={onPick}>
                    {t('findClaim.claim')}
                    <span className="cta-arrow" style={{ display: 'flex' }}><IconArrowRight size={16} weight={2} /></span>
                </button>
            )}
        </li>
    );
}
