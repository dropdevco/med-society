import { Children, isValidElement, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconCheck, IconChevronDown, IconSearch } from '../icons/Icons';
import { LONG_LIST, nameMatches } from '../../utils/nameSearch';

/**
 * Our dropdown, used everywhere instead of the browser's <select>. It takes the
 * same children (<option>, <optgroup>) so it reads like one, and `onChange`
 * gets the value. With `name` or `required` a hidden input carries the value,
 * so forms still submit and validate it (FormNotices shows the message).
 *
 * Keyboard: arrows, Home/End, typing the first letters, Enter or Space to
 * choose, Escape to close. The list is drawn on <body> (or the open dialog) so
 * no card or modal can clip it.
 *
 * `search`: a list that can grow long (people, say) gets a box to type part of a name in,
 * once it is long enough to need one.
 */
interface Option { value: string; label: string; disabled: boolean; group?: string }

interface Props {
    value?: string | number;
    defaultValue?: string;
    onChange?: (value: string) => void;
    children: ReactNode;
    id?: string;
    name?: string;
    required?: boolean;
    disabled?: boolean;
    className?: string;
    style?: React.CSSProperties;
    search?: { label: string; none: (typed: string) => string };
    'aria-label'?: string;
}

const textOf = (node: ReactNode): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : '';
};

function readOptions(children: ReactNode, group?: string, out: Option[] = []): Option[] {
    Children.forEach(children, (child) => {
        if (!isValidElement<{ value?: string | number; disabled?: boolean; label?: string; children?: ReactNode }>(child)) return;
        const { props } = child;
        if (child.type === 'option') {
            const label = textOf(props.children);
            out.push({ value: String(props.value ?? label), label, disabled: Boolean(props.disabled), group });
        } else {
            readOptions(props.children, child.type === 'optgroup' ? props.label : group, out);
        }
    });
    return out;
}

export function Select({ value, defaultValue, onChange, children, id, name, required, disabled, className, style, search, 'aria-label': ariaLabel }: Props) {
    const auto = useId();
    const options = readOptions(children);
    const [own, setOwn] = useState(defaultValue ?? options[0]?.value ?? '');
    const current = value === undefined ? own : String(value);
    const selected = options.findIndex((o) => o.value === current);
    const [open, setOpen] = useState(false);
    /** Where the list is drawn: the open dialog around the button, else <body>. */
    const [host, setHost] = useState<Element | null>(null);
    const searchable = Boolean(search) && options.length >= LONG_LIST;
    const [query, setQuery] = useState('');
    /** The options in view; `active` counts these. */
    const shown = searchable && query.trim() ? options.filter((o) => nameMatches(o.label, query.trim())) : options;
    const [active, setActive] = useState(0);
    const [box, setBox] = useState<React.CSSProperties>({});
    const button = useRef<HTMLButtonElement>(null);
    const pop = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLUListElement>(null);
    const searchBox = useRef<HTMLInputElement>(null);
    const typed = useRef({ text: '', at: 0 });

    const listId = `${auto}-list`;
    const optId = (i: number) => `${auto}-opt-${i}`;

    const place = () => {
        const r = button.current?.getBoundingClientRect();
        if (!r) return;
        const below = window.innerHeight - r.bottom - 12;
        const above = r.top - 12;
        const up = below < 220 && above > below;
        const width = Math.max(r.width, 180);
        setBox({
            left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
            minWidth: width,
            maxHeight: Math.min(320, up ? above : below),
            ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
        });
    };

    useEffect(() => {
        if (!open) return;
        const outside = (e: MouseEvent) => {
            const to = e.target as Node;
            if (!button.current?.contains(to) && !pop.current?.contains(to)) setOpen(false);
        };
        const moved = (e: Event) => { if (!pop.current?.contains(e.target as Node)) place(); };
        document.addEventListener('mousedown', outside);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', moved, true);
        return () => {
            document.removeEventListener('mousedown', outside);
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', moved, true);
        };
    }, [open]);

    useEffect(() => {
        // Only the list scrolls: scrollIntoView would move the page too.
        const ul = list.current;
        const el = open ? ul?.querySelector<HTMLElement>(`[data-i="${active}"]`) : null;
        if (!ul || !el) return;
        if (el.offsetTop < ul.scrollTop) ul.scrollTop = el.offsetTop;
        else if (el.offsetTop + el.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = el.offsetTop + el.offsetHeight - ul.clientHeight;
    }, [open, active, box]);

    useEffect(() => {
        const input = open ? searchBox.current : null;
        if (!input) return;
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
    }, [open]);

    const openList = (typedFirst = '') => {
        setHost(button.current?.closest('dialog') ?? document.body);
        setQuery(typedFirst);
        setActive(typedFirst ? 0 : Math.max(0, selected));
        place();
        setOpen(true);
    };
    const choose = (i: number) => {
        const o = shown[i];
        if (!o || o.disabled) return;
        setOpen(false);
        button.current?.focus();
        if (o.value === current) return;
        if (value === undefined) setOwn(o.value);
        onChange?.(o.value);
    };
    const move = (from: number, step: 1 | -1) => {
        for (let i = from + step; i >= 0 && i < shown.length; i += step) if (!shown[i].disabled) return setActive(i);
    };
    const typeTo = (key: string) => {
        if (searchable) { openList(key); return; }
        const now = Date.now();
        typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + key.toLowerCase(), at: now };
        const found = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text));
        if (found < 0) return;
        if (!open) openList();
        setActive(found);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); typeTo(e.key); return; }
        if (!open) {
            if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList(); }
            return;
        }
        if (e.key === 'ArrowDown') { e.preventDefault(); move(active, 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(active, -1); }
        else if (e.key === 'Home') { e.preventDefault(); move(-1, 1); }
        else if (e.key === 'End') { e.preventDefault(); move(shown.length, -1); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
        // Only this list closes, not the dialog or panel around it.
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        else if (e.key === 'Tab') setOpen(false);
    };
    /** In the search box the letters, spaces, Home and End are the text's. */
    const onSearchKey = (e: React.KeyboardEvent) => {
        if (['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) onKeyDown(e);
        else if (e.key === 'Escape') { onKeyDown(e); button.current?.focus(); }
        // On to what follows the button, as if the list had never been there.
        else if (e.key === 'Tab') { button.current?.focus(); setOpen(false); }
    };

    return (
        <span className="ms-select">
            <button
                ref={button}
                type="button"
                id={id}
                className={`ms-select-btn${className ? ` ${className}` : ''}`}
                style={style}
                disabled={disabled}
                role="combobox"
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-activedescendant={open ? optId(active) : undefined}
                aria-label={ariaLabel}
                aria-required={required || undefined}
                onClick={() => (open ? setOpen(false) : openList())}
                onKeyDown={onKeyDown}
            >
                <span className="ms-select-value">{options[selected]?.label ?? ''}</span>
                <IconChevronDown size={15} />
            </button>
            {(name || required) && (
                <input
                    className="ms-select-proxy"
                    tabIndex={-1}
                    aria-hidden="true"
                    name={name}
                    required={required}
                    disabled={disabled}
                    value={current}
                    onChange={() => { /* set by choosing from the list */ }}
                    onFocus={() => button.current?.focus()}
                />
            )}
            {open && host && createPortal(
                <div
                    ref={pop}
                    className="ms-select-list"
                    style={box}
                    // The list sits outside any <label> or backdrop in the page, but React still bubbles to them.
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    onMouseDown={(e) => { if (e.target !== searchBox.current) e.preventDefault(); e.stopPropagation(); }}
                >
                {searchable && (
                    <div className="ms-select-search">
                        <IconSearch size={15} />
                        <input ref={searchBox} type="text" role="combobox" aria-autocomplete="list" aria-expanded aria-controls={listId} aria-activedescendant={shown[active] ? optId(active) : undefined}
                            aria-label={search!.label} placeholder={search!.label} autoComplete="off" maxLength={100} value={query}
                            onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onSearchKey} />
                    </div>
                )}
                <ul ref={list} id={listId} role="listbox" aria-label={ariaLabel}>
                    {shown.length === 0 && <li className="ms-select-none" role="presentation">{search!.none(query.trim())}</li>}
                    {shown.map((o, i) => (
                        <li key={`${o.group ?? ''}:${o.value}`} role="presentation">
                            {o.group && o.group !== shown[i - 1]?.group && <span className="ms-select-group">{o.group}</span>}
                            <div
                                id={optId(i)}
                                data-i={i}
                                role="option"
                                aria-selected={o.value === current}
                                aria-disabled={o.disabled || undefined}
                                className={`ms-select-opt${i === active ? ' is-active' : ''}${o.value === current ? ' is-selected' : ''}`}
                                onMouseEnter={() => !o.disabled && setActive(i)}
                                onClick={() => choose(i)}
                            >
                                <span>{o.label}</span>
                                {o.value === current && <IconCheck size={14} />}
                            </div>
                        </li>
                    ))}
                </ul>
                </div>,
                host,
            )}
        </span>
    );
}
