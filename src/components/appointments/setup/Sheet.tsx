import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronLeft, IconClose } from '../../icons/Icons';

/**
 * A small overlay. Modal: in the middle with the page dimmed, and from the bottom on a phone. Not modal: beside what
 * was clicked (`style`), with the calendar still there to drag on. Escape, the cross and the dimmed page all ask to
 * leave; whether it does is the page's to say, so nothing half typed is lost by a stray click.
 */
export function Sheet({ title, dot, modal = true, wide = false, style, onLeave, onBack, children, foot }: {
    title: string; /** The service's colour class. */ dot?: string; modal?: boolean; wide?: boolean; style?: CSSProperties; onLeave: () => void; onBack?: () => void; children: ReactNode; /** Save and Cancel, always in sight. */ foot?: ReactNode;
}) {
    const { t } = useTranslation();
    const box = useRef<HTMLDialogElement>(null);
    const leave = useRef(onLeave);
    useEffect(() => { leave.current = onLeave; });
    useEffect(() => {
        const el = box.current!;
        const before = document.activeElement;
        if (!el.open) { if (modal) el.showModal(); else el.show(); }
        el.querySelector('h2')?.focus({ preventScroll: true });
        const onKey = (e: KeyboardEvent) => {
            // A question on top of it closes first.
            if (e.key !== 'Escape' || document.querySelector('dialog.ms-confirm[open]')) return;
            e.preventDefault();
            leave.current();
        };
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('keydown', onKey);
            el.close();
            if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
        };
    }, [modal]);
    return (
        <dialog ref={box} className={`su-sheet${modal ? ' is-modal' : ''}${wide ? ' is-wide' : ''}`} style={style} aria-label={title}
            onCancel={(e) => e.preventDefault()} onClick={(e) => { if (modal && e.target === e.currentTarget) onLeave(); }}>
            <div className="su-sheet-in">
                <header>
                    {onBack && <button type="button" className="su-round" aria-label={t('appointments.back')} onClick={onBack}><IconChevronLeft size={18} /></button>}
                    {dot && <span aria-hidden="true" className={`su-dot ${dot}`} />}
                    <h2 tabIndex={-1}>{title}</h2>
                    <button type="button" className="su-round" aria-label={t('appointments.setup.close')} onClick={onLeave}><IconClose size={18} /></button>
                </header>
                <div className="su-sheet-body">{children}</div>
                {foot && <footer>{foot}</footer>}
            </div>
        </dialog>
    );
}
