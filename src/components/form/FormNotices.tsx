import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

/**
 * Replaces the browser's "Please fill out this field" bubble on every form of
 * the site, with ours and in the site's language. Mounted once: it listens for
 * `invalid`, so `required`, `type=email`, `minLength` and the rest keep working
 * and no form needs changes.
 */
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The thing to point at: a hidden input points at the control standing in for it. */
function shownFor(field: Field): HTMLElement {
    if (field.classList.contains('ms-select-proxy')) return field.previousElementSibling as HTMLElement;
    return field;
}

function problemKey(field: Pick<Field, 'validity'> & { type?: string }): string {
    const v = field.validity;
    if (v.valueMissing) return field.type === 'checkbox' ? 'check' : field.type === 'radio' ? 'pick' : field.type === 'file' ? 'file' : 'missing';
    if (v.typeMismatch) return field.type === 'email' ? 'email' : field.type === 'url' ? 'url' : 'format';
    if (v.tooShort) return 'short';
    if (v.tooLong) return 'long';
    if (v.rangeUnderflow) return 'low';
    if (v.rangeOverflow) return 'high';
    return 'format';
}

export function FormNotices() {
    const { t } = useTranslation();
    const [notice, setNotice] = useState<{ field: Field; key: string; top: number; left: number; host: HTMLElement } | null>(null);

    useEffect(() => {
        // One submit reports every bad field; only the first gets the message.
        let first = true;
        const onInvalid = (e: Event) => {
            e.preventDefault();
            const field = e.target as Field;
            const shown = shownFor(field);
            shown.setAttribute('aria-invalid', 'true');
            if (!first) return;
            first = false;
            setTimeout(() => { first = true; }, 0);
            shown.focus({ preventScroll: true });
            shown.scrollIntoView({ block: 'center' });
            const r = shown.getBoundingClientRect();
            const host = shown.closest('dialog') ?? document.body;
            setNotice({
                field, key: problemKey(field), host,
                top: r.bottom + window.scrollY + 8,
                left: Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - 280)),
            });
        };
        const onChange = (e: Event) => {
            const el = e.target as HTMLElement;
            el.removeAttribute?.('aria-invalid');
            setNotice((n) => (n && (n.field === el || shownFor(n.field) === el) ? null : n));
        };
        const dismiss = () => setNotice(null);
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss(); };
        document.addEventListener('invalid', onInvalid, true);
        document.addEventListener('input', onChange, true);
        document.addEventListener('mousedown', dismiss);
        document.addEventListener('keydown', onKey);
        window.addEventListener('popstate', dismiss);
        return () => {
            document.removeEventListener('invalid', onInvalid, true);
            document.removeEventListener('input', onChange, true);
            document.removeEventListener('mousedown', dismiss);
            document.removeEventListener('keydown', onKey);
            window.removeEventListener('popstate', dismiss);
        };
    }, []);

    // A custom dropdown changes its hidden value without an input event, and a field can leave the page.
    useEffect(() => {
        if (!notice) return;
        const watch = setInterval(() => {
            if (!notice.field.isConnected || notice.field.validity.valid) {
                shownFor(notice.field)?.removeAttribute('aria-invalid');
                setNotice(null);
            }
        }, 300);
        return () => clearInterval(watch);
    }, [notice]);

    if (!notice) return null;
    const { field, key } = notice;
    const limits = { min: field.getAttribute('minlength') ?? field.getAttribute('min') ?? '', max: field.getAttribute('maxlength') ?? field.getAttribute('max') ?? '' };
    const fixed = notice.host !== document.body;
    return createPortal(
        <p className="ms-notice" role="alert" style={fixed ? { position: 'fixed', top: notice.top - window.scrollY, left: notice.left } : { top: notice.top, left: notice.left }}>
            <span aria-hidden="true">!</span>
            {t(`form.err.${key}`, limits)}
        </p>,
        notice.host,
    );
}
