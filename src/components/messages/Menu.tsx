import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface MenuItem { label: string; onSelect: () => void; danger?: boolean; current?: boolean }

/**
 * A small "more actions" menu: a button that opens a short list. Escape or a
 * click elsewhere closes it; arrow keys move between items. Used to keep the
 * rarely needed actions (closing, take a doctor off) out of plain view.
 */
export function Menu({ label, items, children, className = '' }: {
    /** What the button does, for screen readers (and its tooltip). */
    label: string;
    items: MenuItem[];
    /** The button's face; "⋯" when not given. */
    children?: ReactNode;
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const id = useId();

    useEffect(() => {
        if (!open) return;
        box.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
        const close = (e: MouseEvent | KeyboardEvent) => {
            if (e instanceof KeyboardEvent) {
                if (e.key === 'Escape') setOpen(false);
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    const all = [...(box.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
                    const at = all.indexOf(document.activeElement as HTMLButtonElement);
                    all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
                    e.preventDefault();
                }
            } else if (!box.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', close);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', close);
        };
    }, [open]);

    if (items.length === 0) return null;
    return (
        <div className={`msg-menu ${className}`} ref={box}>
            <button
                type="button"
                className="ms-mytrips-ghost msg-menu-button"
                aria-label={label}
                title={label}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setOpen((v) => !v)}
            >
                {children ?? <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>}
            </button>
            {open && (
                <div id={id} className="msg-menu-list" role="menu">
                    {items.map((it) => (
                        <button
                            key={it.label}
                            type="button"
                            role="menuitem"
                            className={`msg-menu-item${it.danger ? ' is-danger' : ''}`}
                            aria-current={it.current || undefined}
                            onClick={() => { setOpen(false); it.onSelect(); }}
                        >
                            {it.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
