import { useTranslation } from 'react-i18next';
import { IconClose, IconSearch } from '../icons/Icons';

/** Narrows the long list under it to the names that match. */
export function FindBox({ value, onChange, label }: { value: string; onChange: (text: string) => void; label: string }) {
    const { t } = useTranslation();
    return (
        <div className="msg-search ap-find">
            <IconSearch size={16} />
            {/* Enter would send the form around it. */}
            <input type="text" value={value} placeholder={label} aria-label={label} autoComplete="off" maxLength={100}
                onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
            {value && <button type="button" className="msg-search-clear" aria-label={t('messaging.clearSearch')} onClick={() => onChange('')}><IconClose size={14} /></button>}
        </div>
    );
}
