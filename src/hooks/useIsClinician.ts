import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

/**
 * Whether this user owns at least one published listing as an owner (front-desk
 * staff do not count), which is what makes them a clinician to the forums. Asks
 * the function row security itself uses, so the page and the database never
 * disagree. Pages that need the listings themselves use useMyClinic.
 */
export function useIsClinician(userId: string | null) {
    const [state, setState] = useState<{ userId: string | null; value: boolean }>({ userId: null, value: false });

    useEffect(() => {
        if (!supabase || !userId) return;
        let cancelled = false;
        void supabase
            .rpc('is_clinician')
            .then(({ data }) => { if (!cancelled) setState({ userId, value: data === true }); });
        return () => { cancelled = true; };
    }, [userId]);

    // Derived rather than reset in the effect, so signing out answers `false`
    // on the same render instead of one render later.
    return {
        isClinician: !!userId && state.userId === userId && state.value,
        // Signed in but not answered yet: a gate must wait, not refuse.
        loading: !!supabase && !!userId && state.userId !== userId,
    };
}
