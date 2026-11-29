import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from './Select';

/**
 * A date of birth as day, month and year. A calendar is the wrong tool for a
 * date decades back: three short fields are quicker and never ambiguous.
 * `onChange` gets YYYY-MM-DD, or '' until all three make a real date that is
 * not in the future. The order follows the language.
 */
export function BirthDateField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (iso: string) => void; disabled?: boolean }) {
    const { t, i18n } = useTranslation();
    const es = i18n.language.startsWith('es');
    const id = useId();
    const [parts, setParts] = useState(() => {
        const [y = '', m = '', d = ''] = value.split('-');
        return { y, m, d };
    });

    const set = (patch: Partial<typeof parts>) => {
        const next = { ...parts, ...patch };
        setParts(next);
        const iso = `${next.y}-${next.m}-${next.d.padStart(2, '0')}`;
        const date = new Date(`${iso}T00:00:00Z`);
        const real = /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
        onChange(real && iso >= '1900-01-01' && iso <= new Date().toISOString().slice(0, 10) ? iso : '');
    };
    const complete = parts.d && parts.m && parts.y.length === 4;
    const wrong = Boolean(complete) && !value;
    const month = (i: number) => new Intl.DateTimeFormat(es ? 'es-MX' : 'en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, i, 1))).replace('.', '');
    const digits = (v: string, max: number) => v.replace(/\D/g, '').slice(0, max);

    const dayBox = (
        <input key="d" aria-label={t('form.day')} placeholder={t('form.day')} inputMode="numeric" autoComplete="bday-day" required disabled={disabled}
            pattern="0?[1-9]|[12][0-9]|3[01]" value={parts.d} onChange={(e) => set({ d: digits(e.target.value, 2) })} />
    );
    const monthBox = (
        <Select key="m" aria-label={t('form.month')} required disabled={disabled} value={parts.m} onChange={(m) => set({ m })}>
            <option value="">{t('form.month')}</option>
            {Array.from({ length: 12 }, (_, i) => <option key={i} value={String(i + 1).padStart(2, '0')}>{month(i)}</option>)}
        </Select>
    );
    const yearBox = (
        <input key="y" aria-label={t('form.year')} placeholder={t('form.year')} inputMode="numeric" autoComplete="bday-year" required disabled={disabled}
            pattern="(19|20)[0-9]{2}" value={parts.y} onChange={(e) => set({ y: digits(e.target.value, 4) })} />
    );

    return (
        <div className="ms-birth" role="group" aria-labelledby={id}>
            <span id={id} className="ms-birth-label">{label}</span>
            <div className="ms-birth-parts">{es ? [dayBox, monthBox, yearBox] : [monthBox, dayBox, yearBox]}</div>
            {wrong && <span className="ms-birth-error" role="alert">{t('form.badDate')}</span>}
        </div>
    );
}
