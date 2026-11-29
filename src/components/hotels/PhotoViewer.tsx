import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Full-screen photos, one at a time: arrows or swipe to move, Escape or the
 * button to close. A native modal dialog, so focus stays inside it.
 */
export function PhotoViewer({ title, photos, onClose }: { title: string; photos: string[]; onClose: () => void }) {
    const { t } = useTranslation();
    const dialog = useRef<HTMLDialogElement>(null);
    const touch = useRef<number | null>(null);
    const [index, setIndex] = useState(0);
    const move = (by: number) => setIndex((i) => (i + by + photos.length) % photos.length);

    useEffect(() => {
        const d = dialog.current;
        if (d && !d.open) d.showModal();
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = prev; };
    }, []);

    return (
        <dialog
            ref={dialog}
            className="ms-viewer"
            aria-label={title}
            onClose={onClose}
            onKeyDown={(e) => {
                if (e.key === 'ArrowRight') move(1);
                if (e.key === 'ArrowLeft') move(-1);
            }}
            onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
            onTouchEnd={(e) => {
                const dx = e.changedTouches[0].clientX - (touch.current ?? e.changedTouches[0].clientX);
                if (Math.abs(dx) > 40) move(dx < 0 ? 1 : -1);
                touch.current = null;
            }}
        >
            <header>
                <p><b>{title}</b> <span aria-live="polite">{index + 1} / {photos.length}</span></p>
                <button type="button" onClick={() => dialog.current?.close()}>{t('book.close')}</button>
            </header>
            <div className="ms-viewer-stage">
                {photos.length > 1 && <button type="button" onClick={() => move(-1)} aria-label={t('book.prevPhoto')}>‹</button>}
                <img src={photos[index]} alt={t('book.photoOf', { n: index + 1, name: title })} />
                {photos.length > 1 && <button type="button" onClick={() => move(1)} aria-label={t('book.nextPhoto')}>›</button>}
            </div>
        </dialog>
    );
}
