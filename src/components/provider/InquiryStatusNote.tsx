import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { supabase } from '../../lib/supabase';
import { IconCheck } from '../icons/Icons';
import { inquiryNote, langOf, type InquiryRow } from '../../utils/inquiryStatus';

/**
 * Off unless VITE_INQUIRY_STATUS=on. Off, InquiryForm does not render the note,
 * so nothing is read and the message box is exactly as before.
 */
export const INQUIRY_STATUS_ON = import.meta.env.VITE_INQUIRY_STATUS === 'on';

/**
 * Above the message box on a profile, for a signed-in patient who already asked
 * this listing something: where that question stands (src/utils/inquiryStatus.ts).
 * Reads my_patient_inquiries(), which returns only the account's own questions and
 * never their text. If the read fails, nothing is shown and the box works as before.
 * After a send the form shows its "sent" view instead, so this mounts again and
 * reads afresh when the patient comes back to the box.
 */
export function InquiryStatusNote({ providerId, userId }: { providerId: string; userId: string }) {
    const { t, i18n } = useTranslation();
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
    const note = inquiryNote(rows.rows, providerId, rows.at, lang, (k, v) => t(`inquiry.status.${k}`, v));
    if (!note) return null;
    return (
        <div className="inq-line is-in inq-status" data-stage={note.stage}>
            <span className="inq-avatar is-brand" aria-hidden="true"><IconCheck size={16} weight={2.4} /></span>
            <div className="inq-bubble is-in">
                <span className="inq-sender">{t('inquiry.status.title')}</span>
                {note.lines.map((l) => <p key={l}>{l}</p>)}
                {note.contact && <p><Link to="/contact">{t('inquiry.status.contactLink')} →</Link></p>}
            </div>
        </div>
    );
}
