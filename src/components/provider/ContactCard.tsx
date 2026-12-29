import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider } from '../../types/provider';
import { formatPrice, isEnglish, MXN_PER_USD } from '../../utils/currency';
import { ServiceList } from './ServiceList';
import { OpeningHours } from './OpeningHours';
import { addressLines, contactLocation, websiteHref } from '../../utils/contactLocation';
import { IconMapPin, IconPhone, IconGlobe, IconMail } from '../icons/Icons';
import { SOCIAL_ICONS, SOCIAL_ORDER } from '../icons/socialMap';

/** The map is the heaviest thing on a provider profile — never pay for it before it scrolls into view. */
const ProviderMap = lazy(() =>
    import('../map/ProviderMap').then((m) => ({ default: m.ProviderMap })),
);

/**
 * The sidebar card every profile has, clinic or doctor: address, phone,
 * e-mail, opening hours, call, website, directions, socials, prices and services, the map.
 */
export function ContactCard({ provider }: { provider: Provider }) {
    const { t, i18n } = useTranslation();
    // A city-centre fallback point is not where the doctor is: no map pin,
    // and directions search for the place instead (see utils/contactLocation).
    const { pin, directionsUrl } = contactLocation(provider);
    const website = websiteHref(provider.website);
    const address = addressLines(provider);

    return (
        <div
            data-section="contact"
            style={{
                background: 'var(--navy-800)', border: '1px solid var(--border)',
                borderRadius: 'var(--radius)', padding: '1.25rem',
                display: 'flex', flexDirection: 'column', gap: '0.9rem',
                boxShadow: 'var(--shadow-sm)',
            }}
        >
            <h2 style={{
                fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.08em',
                textTransform: 'uppercase', color: 'var(--gray-500)', margin: 0,
            }}>
                {t('providerPage.contact')}
            </h2>

            {/* The street when we hold one, with the city and postal code under it;
                otherwise the city line takes the pin row (see addressLines). */}
            {(address.street ?? address.place) && (
                <DetailRow icon={<IconMapPin size={17} />} text={(address.street ?? address.place)!} />
            )}
            {address.street && address.place && (
                <p style={{ fontSize: '0.82rem', color: 'var(--gray-500)', marginTop: '-0.5rem', marginLeft: '1.55rem' }}>
                    {address.place}
                </p>
            )}
            {provider.phone && (
                <DetailRow icon={<IconPhone size={17} />} text={provider.phone} href={`tel:${provider.phone}`} />
            )}
            {provider.email && (
                <DetailRow icon={<IconMail size={17} />} text={provider.email} href={`mailto:${provider.email}`} />
            )}

            <OpeningHours hours={provider.hours} region={provider.region} />

            {provider.phone && (
                <a
                    href={`tel:${provider.phone}`}
                    className="press"
                    style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                        padding: '0.9rem 1rem', borderRadius: 'var(--radius)',
                        background: 'var(--brand)', color: 'var(--on-brand)',
                        fontWeight: 700, fontSize: '0.92rem', textDecoration: 'none',
                    }}
                >
                    <IconPhone size={17} weight={2} /> {t('drawer.callNow')}
                </a>
            )}

            {website && (
                <a
                    href={website}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="press"
                    style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                        padding: '0.8rem 1rem', borderRadius: 'var(--radius)',
                        border: '1px solid var(--border)', background: 'transparent',
                        color: 'var(--text)', fontWeight: 650, fontSize: '0.9rem', textDecoration: 'none',
                    }}
                >
                    <IconGlobe size={16} weight={2} /> {t('providerPage.website')}
                </a>
            )}

            <a
                href={directionsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="press"
                style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem',
                    padding: '0.8rem 1rem', borderRadius: 'var(--radius)',
                    border: '1px solid var(--border)', background: 'transparent',
                    color: 'var(--text)', fontWeight: 650, fontSize: '0.9rem', textDecoration: 'none',
                }}
            >
                <IconMapPin size={16} weight={2} /> {t('providerPage.getDirections')}
            </a>

            <SocialLinks socials={provider.socials} name={provider.name} />

            {(provider.priceFromMxn != null || (provider.services?.length ?? 0) > 0) && (
                <div data-section="services" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', borderTop: '1px solid var(--border)', paddingTop: '0.9rem' }}>
                    {provider.priceFromMxn != null && (
                        <p style={{ fontSize: '0.9rem', margin: 0 }}>
                            <span style={{ color: 'var(--gray-400)' }}>{t('providerPage.pricesFrom')} </span>
                            <strong style={{ color: 'var(--gold)' }}>
                                {/* Machine-readable amount (always MXN as stored); the text is the localised display. */}
                                <data value={provider.priceFromMxn} data-currency="MXN" data-price-from="true">
                                    {formatPrice(provider.priceFromMxn, i18n.language)}
                                </data>
                            </strong>
                        </p>
                    )}
                    <ServiceList services={provider.services ?? []} />
                    <PriceNote provider={provider} />
                </div>
            )}

            {pin && (
                <div data-section="map" style={{ height: 200, borderRadius: 'var(--radius)', overflow: 'hidden' }}>
                    <Suspense fallback={<MapPlaceholder />}>
                        <ProviderMap
                            lat={pin.lat}
                            lng={pin.lng}
                            name={provider.name}
                            address={provider.address}
                            directionsUrl={directionsUrl}
                        />
                    </Suspense>
                </div>
            )}
        </div>
    );
}

/**
 * Under every price the card shows: the prices are the provider's own and may
 * have changed. For an English reader it also says the dollar figures are our
 * conversion of a peso price at a fixed rate (utils/currency.ts), not what the
 * provider quoted; without it "$59 USD" reads as the clinic's own price.
 * Nothing when the card shows no price.
 */
function PriceNote({ provider }: { provider: Provider }) {
    const { t, i18n } = useTranslation();
    const services = provider.services ?? [];
    const anyPrice = provider.priceFromMxn != null || services.some((s) => s.priceText);
    if (!anyPrice) return null;
    // A dollar figure is drawn only from a peso amount above zero ("Free" and
    // the raw scraped text are not converted).
    const converted = isEnglish(i18n.language)
        && (provider.priceFromMxn != null || services.some((s) => s.priceText && (s.priceMxn ?? 0) > 0));
    return (
        <p data-price-note style={{ margin: 0, fontSize: '0.7rem', color: 'var(--gray-500)', lineHeight: 1.5 }}>
            {t('drawer.serviceDisclaimer')}
            {converted && <> {t('drawer.usdApprox', { rate: MXN_PER_USD })}</>}
        </p>
    );
}

function MapPlaceholder() {
    return (
        <div style={{
            width: '100%', height: '100%', borderRadius: 'var(--radius)',
            border: '1px solid var(--border)', background: 'var(--surface)',
        }} />
    );
}

export function DetailRow({ icon, text, href, muted = false, external = false }: {
    icon: React.ReactNode; text: string; href?: string; muted?: boolean; external?: boolean;
}) {
    const content = (
        <div
            style={{
                display: 'flex', alignItems: 'flex-start', gap: '0.65rem',
                fontSize: '0.9rem', lineHeight: 1.5,
                color: href ? 'var(--gold)' : muted ? 'var(--gray-500)' : 'var(--gray-300)',
                fontWeight: href ? 600 : 400,
                fontStyle: muted ? 'italic' : 'normal',
            }}
        >
            <span style={{ flexShrink: 0, marginTop: 1, color: 'var(--gray-500)', display: 'flex' }}>{icon}</span>
            <span style={{ wordBreak: 'break-word' }}>{text}</span>
        </div>
    );

    if (!href) return content;
    return (
        <a href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
            {content}
        </a>
    );
}

/** Icon buttons for whichever social profiles are known; renders nothing when none are. */
function SocialLinks({ socials, name }: { socials?: Provider['socials']; name: string }) {
    const { t } = useTranslation();
    const entries = SOCIAL_ORDER.filter((k) => /^https?:\/\//i.test(socials?.[k] ?? ''));
    if (entries.length === 0) return null;
    return (
        <div className="ms-socials" role="group" aria-label={t('providerPage.socials.group', { name })}>
            {entries.map((k) => {
                const Icon = SOCIAL_ICONS[k];
                const label = t(`providerPage.socials.${k}`, { name });
                return (
                    <a
                        key={k}
                        href={socials![k]}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ms-social-btn press"
                        aria-label={label}
                        title={label}
                    >
                        <Icon size={18} />
                    </a>
                );
            })}
        </div>
    );
}
