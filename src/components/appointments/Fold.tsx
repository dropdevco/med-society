import { useId, useState, type ReactNode } from 'react';
import { IconChevronDown } from '../icons/Icons';

/**
 * One line that opens to the rest. Once opened, the rest stays in the page while it is closed (`hidden`),
 * so what was chosen in it is still there when it opens again.
 */
export function Fold({ id, open, onToggle, lead, title, sub, mark, action, off = false, children }: {
    /** To find the line by, from elsewhere on the page. */
    id?: string;
    open: boolean; onToggle: () => void;
    /** Before the name: its time. */
    lead?: ReactNode;
    title: ReactNode; sub: ReactNode; mark?: ReactNode;
    /** What opening it does, in a word; without it, an arrow. */
    action?: string;
    /** Out of sight for now (not among the ones shown), with its choices kept. */
    off?: boolean;
    children: ReactNode;
}) {
    const body = useId();
    const [seen, setSeen] = useState(open);
    if (open && !seen) setSeen(true);
    return (
        <li id={id} className="ap-fold" hidden={off}>
            <button type="button" className="ap-line" aria-expanded={open} aria-controls={seen ? body : undefined} onClick={onToggle}>
                {lead && <span className="ap-line-lead">{lead}</span>}
                <span className="ap-line-main"><strong>{title}</strong><small>{sub}</small></span>
                {mark}
                {action ? <em>{action}</em> : <IconChevronDown size={18} className="ap-line-arrow" />}
            </button>
            {seen && <div id={body} className="ap-fold-body" hidden={!open}>{children}</div>}
        </li>
    );
}
