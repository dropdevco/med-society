import { useTranslation } from 'react-i18next';
import { MIN_CREDIBLE_PRICE_MXN, type ServiceDraft, type ServiceRowError } from '../../utils/serviceEdits';

/**
 * "Services & prices" rows in the clinic's profile form. Saved with the form's
 * own Save; the rules (and the "From $X" price) are in utils/serviceEdits.ts.
 * Prices are typed in pesos only: the site converts them for English readers.
 * `limit` is serviceLimit() of the saved list. On a phone the name has a line of its own (.acct-svc-row).
 */
export function ServicesEditor({ value, onChange, errors, showErrors, limit }: {
    value: ServiceDraft[];
    onChange: (rows: ServiceDraft[]) => void;
    errors: (ServiceRowError | null)[];
    showErrors: boolean;
    limit: number;
}) {
    const { t } = useTranslation();
    const edit = (i: number, patch: Partial<ServiceDraft>) => onChange(value.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const remove = (i: number) => onChange(value.filter((_, j) => j !== i));
    const add = () => onChange([...value, { name: '', price: '', isFrom: false }]);

    return (
        <div>
            {value.length > 0 && (
                <div className="acct-svc-row acct-svc-head" aria-hidden="true">
                    <span className="acct-hint">{t('account.services.name')}</span>
                    <span className="acct-hint">{t('account.services.price')}</span>
                </div>
            )}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.5rem' }}>
                {value.map((r, i) => {
                    const err = showErrors ? errors[i] : null;
                    const errId = `acct-service-${i}-err`;
                    return (
                        <li key={i}>
                            <div className="acct-svc-row">
                                <input
                                    id={i === 0 ? 'acct-service-0' : undefined}
                                    value={r.name}
                                    maxLength={120}
                                    onChange={(e) => edit(i, { name: e.target.value })}
                                    aria-label={t('account.services.nameN', { n: i + 1 })}
                                    aria-invalid={err === 'name' || undefined}
                                    aria-describedby={err ? errId : undefined}
                                    placeholder={t('account.services.namePlaceholder')}
                                />
                                <input
                                    value={r.price}
                                    inputMode="numeric"
                                    onChange={(e) => edit(i, { price: e.target.value })}
                                    aria-label={t('account.services.priceN', { n: i + 1 })}
                                    aria-invalid={err === 'price' || err === 'tooLow' || undefined}
                                    aria-describedby={err ? errId : undefined}
                                    placeholder="MXN"
                                />
                                <label className="acct-hint" style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', whiteSpace: 'nowrap' }}>
                                    <input
                                        type="checkbox"
                                        checked={r.isFrom}
                                        disabled={!r.price.trim()}
                                        onChange={(e) => edit(i, { isFrom: e.target.checked })}
                                    />
                                    {t('account.services.from')}
                                </label>
                                <button type="button" className="acct-btn acct-btn--ghost" onClick={() => remove(i)}
                                    aria-label={t('account.services.removeN', { n: i + 1, name: r.name.trim() || '' })}>
                                    {t('account.services.remove')}
                                </button>
                            </div>
                            {err && (
                                <p id={errId} className="acct-msg acct-msg--error" style={{ margin: '0.25rem 0 0' }}>
                                    {t(`account.services.err.${err}`, { min: MIN_CREDIBLE_PRICE_MXN })}
                                </p>
                            )}
                        </li>
                    );
                })}
            </ul>
            {value.length < limit
                ? <button type="button" className="acct-btn acct-btn--ghost" style={{ marginTop: '0.6rem' }} onClick={add}>{t('account.services.add')}</button>
                : <p className="acct-hint" style={{ marginTop: '0.6rem' }}>{t('account.services.max', { max: limit })}</p>}
        </div>
    );
}
