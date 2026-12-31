/** Months of a calendar, as ISO dates ("2027-01-05"), with no time zone in them. */
const pad = (n: number) => String(n).padStart(2, '0');

/** The first day of a date's month. */
export const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;

/** The first day of the month `n` months on (or back). */
export const addMonths = (iso: string, n: number) => {
    const d = new Date(`${monthStart(iso)}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`;
};

/** The cells of one month: blanks up to the first weekday (Sunday first), then each day as an ISO date. */
export function monthCells(first: string): (string | null)[] {
    const d = new Date(`${first}T00:00:00Z`);
    const lead = d.getUTCDay();
    const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${first.slice(0, 8)}${pad(i + 1)}`)];
}
