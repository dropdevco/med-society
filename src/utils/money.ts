/**
 * US-dollar prices, always with the currency code: "$674.96 USD". A bare "$"
 * reads as pesos to someone browsing in Spanish. The space before "USD" is a
 * non-breaking one (written as \u00a0 so it stays visible in the source), so
 * the code never wraps onto a line of its own.
 */
export function usd(amount: number, language: string): string {
    const locale = language.startsWith('es') ? 'es-US' : 'en-US';
    return `${new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(amount)}\u00a0USD`;
}
