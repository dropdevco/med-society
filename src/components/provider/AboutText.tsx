import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { aboutTextOf, isLongAbout } from '../../utils/aboutText';

/**
 * What the clinic or doctor wrote about the practice, in the language they wrote
 * it in. Nothing when they wrote nothing. A long text is folded, so photos and
 * the message form stay near the top.
 */
export function AboutText({ text: raw }: { text: unknown }) {
    const { t } = useTranslation();
    const id = useId();
    const [open, setOpen] = useState(false);
    const text = aboutTextOf(raw);
    if (!text) return null;
    const long = isLongAbout(text);

    return (
        <section data-section="about" className={`ms-about${long && !open ? ' is-folded' : ''}`} aria-labelledby={`${id}-h`}>
            <h2 id={`${id}-h`}>{t('providerPage.about')}</h2>
            <p id={id} dir="auto">{text}</p>
            {long && (
                <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
                    {open ? t('drawer.showLess') : t('drawer.readMore')}
                </button>
            )}
        </section>
    );
}
