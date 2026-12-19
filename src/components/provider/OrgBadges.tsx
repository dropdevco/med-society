import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderBadge } from '../../types/provider';
import { badgeImage, badgeLink, cardRow, GROUPS, groupOf, idOf, monogram } from '../../utils/orgBadges';
import './orgBadges.css';

function Tile({ badge, on, onToggle }: { badge: ProviderBadge; on: boolean; onToggle: () => void }) {
    const [broken, setBroken] = useState(false);
    const image = badgeImage(badge);
    return (
        <button
            type="button"
            className={`ms-orgtile is-${groupOf(badge)}${on ? ' is-on' : ''}`}
            aria-label={badge.label && badge.label !== badge.name ? `${badge.name}: ${badge.label}` : badge.name}
            aria-pressed={on}
            // A card is one big link: a tile opens its details, not the profile.
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }}
        >
            {image && !broken ? <img src={image} alt="" loading="lazy" onError={() => setBroken(true)} /> : monogram(badge.name)}
        </button>
    );
}

/**
 * What a tapped badge says, and no more: the specialty it certifies, who
 * certified it, until when, and where to check it. The certificate number, the board's full name,
 * the type and the verification date stay in the data, not on the card.
 */
function Detail({ badge }: { badge: ProviderBadge }) {
    const { t, i18n } = useTranslation();
    const until = badge.valid_to ? new Date(badge.valid_to).toLocaleDateString(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' }) : null;
    const link = badgeLink(badge);
    return (
        <div className="ms-orgdetail" onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
            <strong>{badge.label || badge.name}</strong>
            {badge.label && badge.label !== badge.name && <span className="ms-orgdetail-org">{badge.name}</span>}
            {until && <span className="ms-orgdetail-until">{t('badges.validTo')} {until}</span>}
            {link && (
                // The panel cancels clicks so a card does not open; the link must still work.
                <a href={link.href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
                    {t(`badges.${link.kind}`, { name: badge.name })}
                </a>
            )}
        </div>
    );
}

function Grouped({ badges, open, toggle }: { badges: ProviderBadge[]; open: string | null; toggle: (id: string) => void }) {
    const { t } = useTranslation();
    return (
        <>
            {GROUPS.filter((g) => badges.some((b) => groupOf(b) === g)).map((g) => (
                <div key={g} className={`ms-orggroup is-${g}`}>
                    <h4>{t(`badges.groups.${g}`)}</h4>
                    <div className="ms-orgrow">
                        {badges.filter((b) => groupOf(b) === g).map((b) => (
                            <Tile key={idOf(b)} badge={b} on={open === idOf(b)} onToggle={() => toggle(idOf(b))} />
                        ))}
                    </div>
                </div>
            ))}
        </>
    );
}

/** The logo row on a search card: what was verified, a separator, two affiliations, then "+N". */
export function CardBadges({ badges }: { badges?: ProviderBadge[] }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    if (!badges?.length) return null;

    const toggle = (id: string) => setOpen((o) => (o === id ? null : id));
    const { verified, shown, hidden } = cardRow(badges);
    const current = badges.find((b) => idOf(b) === open);

    return (
        <div className="ms-orgbadges">
            {expanded ? <Grouped badges={badges} open={open} toggle={toggle} /> : (
                <div className="ms-orgrow">
                    {verified.map((b) => <Tile key={idOf(b)} badge={b} on={open === idOf(b)} onToggle={() => toggle(idOf(b))} />)}
                    {verified.length > 0 && shown.length > 0 && <span className="ms-orgsep" aria-hidden="true" />}
                    {shown.map((b) => <Tile key={idOf(b)} badge={b} on={open === idOf(b)} onToggle={() => toggle(idOf(b))} />)}
                    {hidden > 0 && (
                        <button type="button" className="ms-orgmore" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setExpanded(true); }}>
                            {t('badges.more', { count: hidden })}
                        </button>
                    )}
                </div>
            )}
            {current && <Detail badge={current} />}
        </div>
    );
}

/** Every badge on a profile, grouped, with the details of the one selected. */
export function ProfileBadges({ badges }: { badges?: ProviderBadge[] }) {
    const { t } = useTranslation();
    const [open, setOpen] = useState<string | null>(null);
    if (!badges?.length) return null;
    const current = badges.find((b) => idOf(b) === open) ?? null;
    return (
        <section className="ms-orgbadges is-profile" aria-label={t('badges.title')}>
            <h3>{t('badges.title')}</h3>
            <Grouped badges={badges} open={open} toggle={(id) => setOpen((o) => (o === id ? null : id))} />
            {current && <Detail badge={current} />}
        </section>
    );
}
