import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ClaimRow } from '../../hooks/useMyClinic';

const TITLE: Record<Exclude<ClaimRow['status'], 'approved'>, string> = {
    needs_info: 'account.needsInfoTitle',
    incomplete: 'account.incompleteTitle',
    pending: 'account.pendingTitle',
    rejected: 'account.rejectedTitle',
};

/**
 * Every claim of this person that is not yet a listing they manage, each with its status,
 * the reviewer's message when there is one, and a link to it (claimsToList in useMyClinic
 * picks them). Shown on the dashboard before the first approval, when there is more than one
 * claim, and after it: someone who already runs one listing still needs to see where their
 * next claim stands.
 */
export function MyClaims({ claims, heading }: { claims: ClaimRow[]; heading: 'title' | 'other' }) {
    const { t } = useTranslation();
    if (claims.length === 0) return null;
    return (
        <section className="acct-banner" aria-labelledby="my-claims-h">
            <h2 id="my-claims-h" style={{ fontSize: '0.95rem', fontWeight: 800, marginBottom: '0.6rem' }}>
                {t(heading === 'title' ? 'account.myClaimsTitle' : 'account.myClaimsOther')}
            </h2>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.85rem' }}>
                {claims.map((c) => {
                    const status = c.status === 'approved' ? 'pending' : c.status;
                    const warn = status === 'needs_info' || status === 'incomplete';
                    return (
                        <li key={c.id} style={{ display: 'grid', gap: '0.35rem' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem 0.75rem', alignItems: 'baseline', justifyContent: 'space-between' }}>
                                <strong style={{ overflowWrap: 'anywhere' }}>
                                    {c.provider_name || t('account.myClaimsListing')}
                                    {c.provider_city && <span style={{ fontWeight: 400, color: 'var(--gray-400)' }}> · {c.provider_city}</span>}
                                </strong>
                                <span style={{
                                    fontSize: '0.78rem', fontWeight: 700, padding: '0.15rem 0.55rem', borderRadius: 'var(--radius-pill)',
                                    border: `1px solid ${warn ? 'var(--amber, #d4a017)' : 'var(--border)'}`,
                                    color: status === 'rejected' ? 'var(--gray-400)' : 'var(--gray-200)',
                                }}>
                                    {t(TITLE[status])}
                                </span>
                            </div>
                            {c.review_note && (status === 'needs_info' || status === 'rejected') && (
                                <p className="ms-claim-note warn" style={{ margin: 0 }}>{c.review_note}</p>
                            )}
                            <Link to={`/claim/${c.provider_id}`} style={{ fontSize: '0.86rem', textDecoration: 'underline', justifySelf: 'start' }}>
                                {t('account.openClaim')}
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
