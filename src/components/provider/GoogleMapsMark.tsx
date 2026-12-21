import { GOOGLE_MAPS_MARK } from '../../utils/googleAttribution';

/**
 * The "Google Maps" credit next to content from Google Places, as the text
 * mark Google's attribution rules allow
 * (developers.google.com/maps/documentation/places/web-service/policies):
 * never translated or re-capitalised, on one line, Roboto 400 or a sans-serif,
 * 12 to 16 px, #5E5E5E on light or white on dark (`--gmaps-mark`).
 *
 * Google asks for its logo where there is room. The official file is in
 * Google's attribution assets (Google_Maps_Attribution_Assets.zip on
 * developers.google.com) and is not in this repository yet; once it is, the
 * unaltered logo goes here (16 to 19 px high, aria-label "Google Maps",
 * clear space 10 px left, right and top, 5 px below), with this text kept for
 * tight spots. Never redraw the logo.
 */
export function GoogleMapsMark() {
    return (
        <span
            data-google-mark
            translate="no"
            style={{
                fontFamily: 'Roboto, Arial, sans-serif',
                fontWeight: 400,
                fontStyle: 'normal',
                fontSize: '12px',
                color: 'var(--gmaps-mark)',
                whiteSpace: 'nowrap',
            }}
        >
            {GOOGLE_MAPS_MARK}
        </span>
    );
}
