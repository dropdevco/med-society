/**
 * One review as the provider page shows it, whatever it came from (Google
 * Places, or the Doctoralia reviews we store). Field names follow Google's
 * because the card was written for those first.
 */
export interface ReviewItem {
    author_name: string;
    rating: number;
    text: string;
    relative_time_description: string;
    profile_photo_url?: string;
    /** When it was written, in ms since 1970. Only used to order reviews from different sources; not shown. */
    published_ms?: number;
    /** `text` is a translation into the visitor's language, not what the patient wrote. */
    translated?: boolean;
    /**
     * 'google' on reviews fetched live from Google Places. Google's terms ask
     * for that content to be credited to Google Maps and set apart from ours,
     * so the card labels it. Unset on the reviews we store.
     */
    source?: 'google';
    /** The author's Google profile; the card links their name to it (Google's author attribution). */
    author_url?: string;
}
