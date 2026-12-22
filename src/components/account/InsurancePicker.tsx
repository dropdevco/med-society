import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconClose } from '../icons/Icons';
import { insurerSections } from '../../utils/insurers';
import { INSURERS, MAX_INSURER_NAME, addInsurers, canonicalInsurer } from '../../utils/insurerNames';

/** Matches shown while typing: enough to choose from, few enough for a phone. */
const MATCHES_SHOWN = 10;

/**
 * "Insurance you accept" in the clinic's profile form. The clinic picks from the
 * names the directory already uses, so the insurance filter finds it, and can
 * add any other by typing it. Saved with the form's own Save.
 */
export function InsurancePicker({ value, onChange, limit }: {
    value: string[];
    onChange: (next: string[]) => void;
    limit: number;
}) {
    const { t } = useTranslation();
    const [typed, setTyped] = useState('');
    const full = value.length >= limit;

    const add = (name: string) => {
        const next = addInsurers(value, name, limit);
        if (next.length !== value.length) onChange(next);
        setTyped('');
    };

    // Nothing typed: the most listed and the US plans, which patients here ask about. Typing: the matches.
    const offered = insurerSections(INSURERS, typed, [])
        .filter((s) => s.key !== 'all')
        .flatMap((s) => (s.key === 'us' ? s.names.slice(0, 6) : s.names))
        .filter((n) => !value.includes(n))
        .slice(0, typed.trim() ? MATCHES_SHOWN : undefined);
    const own = canonicalInsurer(typed);

    return (
        <div>
            {value.length > 0 && (
                <ul className="acct-chips acct-picked" aria-label={t('account.insurance.yours')}>
                    {value.map((name) => (
                        <li key={name}>
                            <button type="button" className="acct-chip is-on" onClick={() => onChange(value.filter((n) => n !== name))}
                                aria-label={t('account.insurance.remove', { name })}>
                                {name} <IconClose size={13} weight={2.4} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {full ? (
                <p className="acct-status">{t('account.insurance.max', { max: limit })}</p>
            ) : (
                <>
                    <div className="acct-field">
                        <label htmlFor="acct-insurer">{t('account.insurance.add')}</label>
                        <div className="acct-addrow">
                            <input
                                id="acct-insurer" value={typed} maxLength={MAX_INSURER_NAME * 5} autoComplete="off"
                                placeholder={t('account.insurance.placeholder')}
                                onChange={(e) => setTyped(e.target.value)}
                                // Enter adds the insurer; it must not save the whole form.
                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(typed); } }}
                            />
                            <button type="button" className="acct-btn acct-btn--ghost" disabled={!own} onClick={() => add(typed)}>
                                {t('account.insurance.addButton')}
                            </button>
                        </div>
                    </div>
                    {offered.length > 0 && (
                        <div className="acct-chips acct-offered" role="group" aria-label={t('account.insurance.suggested')}>
                            {offered.map((name) => (
                                <button key={name} type="button" className="acct-chip" onClick={() => add(name)}>+ {name}</button>
                            ))}
                        </div>
                    )}
                    {typed.trim() && <p className="acct-hint acct-addhint" role="status">{t('account.insurance.pending')}</p>}
                </>
            )}
            {value.length === 0 && <p className="acct-status is-empty">{t('account.insurance.none')}</p>}
        </div>
    );
}
