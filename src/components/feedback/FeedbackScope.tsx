import { useTranslation } from 'react-i18next';
import { SCOPES, type Scope } from './scope';

/** The "This page / The whole site" choice in the feedback form, styled like the kind pills. */
export function FeedbackScope({ name, scope, onChange }: { name: string; scope: Scope; onChange: (s: Scope) => void }) {
    const { t } = useTranslation();
    return (
        <fieldset className="fb-kinds">
            <legend>{t('feedback.scopeLabel')}</legend>
            {SCOPES.map((s) => (
                <label key={s} className={scope === s ? 'is-on' : ''}>
                    <input type="radio" name={name} value={s} checked={scope === s} onChange={() => onChange(s)} />
                    {t(`feedback.scopes.${s}`)}
                </label>
            ))}
        </fieldset>
    );
}
