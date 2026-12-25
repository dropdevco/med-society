import { Card, HBars } from './charts';
import { fmt } from './format';
import { regionName } from './labels';
import { completenessHint, completenessView, type ByRegionGap, type RegionCompleteness } from '../../utils/adminCompleteness';

const FIELD_LABEL: Record<string, string> = {
    phone: 'Phone number', website: 'Website', email: 'Email', address: 'Street address', hours: 'Opening hours',
    description: 'Description', photo: 'Photo', languages: 'Languages spoken', insurances: 'Insurances accepted',
    services: 'Services listed', prices: 'Services with a price', socials: 'Social links', coordinates: 'Map location',
    reviews: 'Has reviews', licensed: 'Licence published or checked', detail_profile: 'Doctoralia detail profile',
};

/**
 * Admin → Directory, "What we know about each live clinic", for the Region
 * filter's choice: 0102's per-region counts when they came, else 0026's
 * all-region figures, with a hint that says which (utils/adminCompleteness.ts).
 * Kept apart from SitePanel.tsx so scripts/admin-completeness-selftest.ts can
 * render it under tsx (SitePanel's Select pulls in image assets).
 */
export function CompletenessCard({ region, overall, rows, gap }: {
    region: string;
    overall: Record<string, number>;
    rows: RegionCompleteness[] | null;
    gap?: ByRegionGap;
}) {
    const known = completenessView(region, overall, rows);
    return (
        <Card title="What we know about each live clinic" hint={completenessHint(known, region, regionName, gap)} wide>
            <HBars
                rows={Object.keys(FIELD_LABEL)
                    // `prices` and `licensed` come only with 0102's per-region rows.
                    .filter((k) => k in known.counts)
                    .map((k) => ({ label: FIELD_LABEL[k], value: known.counts[k] ?? 0, sub: `of ${fmt(known.live)}` }))
                    .sort((a, b) => b.value - a.value)}
                total={known.live || undefined}
            />
        </Card>
    );
}
