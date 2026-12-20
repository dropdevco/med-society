import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../../lib/supabase';
import { IconCheck } from '../icons/Icons';
import { inquiryNote, langOf, noteText, type InquiryRow } from '../../utils/inquiryStatus';

/**
 * Above the message box on a profile, for a signed-in patient who already asked
 * this listing something: where that question stands (src/utils/inquiryStatus.ts).
 * Reads my_patient_inquiries(), which returns only the account's own questions and
 * never their text. If the read fails, nothing is shown and the box works as before.
 * After a send the form shows its "sent" view instead, so this mounts again and
 * reads afresh when the patient comes back to the box.
 */
export function InquiryStatusNote({ providerId, userId }: { providerId: string; userId: string }) {
    const { i18n } = useTranslation();
    // `at`: when the rows were read, so "more than a day" is judged then, not on every render.
    const [rows, setRows] = useState<{ key: string; rows: InquiryRow[]; at: number } | null>(null);
    const key = userId;

    useEffect(() => {
        if (!supabase) return;
        let live = true;
        supabase.rpc('my_patient_inquiries').then(
            (r) => { if (live) setRows({ key, rows: r.error ? [] : ((r.data ?? []) as InquiryRow[]), at: Date.now() }); },
            () => { if (live) setRows({ key, rows: [], at: 0 }); },
        );
        return () => { live = false; };
    }, [key]);

    // Rows read for another account are never shown.
    if (!rows || rows.key !== key) return null;
    const lang = langOf(i18n.language);
    const note = inquiryNote(rows.rows, providerId, rows.at, lang);
    if (!note) return null;
    const text = noteText(lang);
    return (
        <div className="inq-line is-in inq-status" data-stage={note.stage}>
            <span className="inq-avatar is-brand" aria-hidden="true"><IconCheck size={16} weight={2.4} /></span>
            <div className="inq-bubble is-in">
                <span className="inq-sender">{text.title}</span>
                {note.lines.map((l) => <p key={l}>{l}</p>)}
                {note.contact && <p><Link to="/contact">{text.contactLink} →</Link></p>}
            </div>
        </div>
    );
}
