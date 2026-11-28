import { useCallback, useSyncExternalStore } from 'react';

/**
 * Saved providers: a list of provider ids kept in this browser only. There is
 * no account for patients and no table behind it, so a saved heart does not
 * follow someone to another device.
 */
const KEY = 'ms-saved-providers';

const listeners = new Set<() => void>();

function read(): Set<string> {
    try {
        const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
        return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
    } catch {
        // Blocked storage or a mangled value: nothing is saved.
        return new Set();
    }
}

let saved = read();

function subscribe(onChange: () => void) {
    // Another tab changed the list.
    const onStorage = (e: StorageEvent) => {
        if (e.key !== KEY && e.key !== null) return;
        saved = read();
        onChange();
    };
    listeners.add(onChange);
    window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(onChange);
        window.removeEventListener('storage', onStorage);
    };
}

export function useSaved(id: string): [boolean, () => void] {
    const isSaved = useSyncExternalStore(subscribe, () => saved.has(id));
    const toggle = useCallback(() => {
        const next = new Set(saved);
        if (!next.delete(id)) next.add(id);
        saved = next;
        try {
            localStorage.setItem(KEY, JSON.stringify([...next]));
        } catch {
            // Private mode or a full quota: the heart still works until reload.
        }
        listeners.forEach((l) => l());
    }, [id]);
    return [isSaved, toggle];
}
