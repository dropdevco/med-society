/**
 * US-dollar prices, always with the currency code: "$674.96 USD". A bare "$"
 * reads as pesos to someone browsing in Spanish.
 */
export function usd(amount: number, language: string): string {
    const locale = language.startsWith('es') ? 'es-US' : 'en-US';
    return `${new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(amount)} USD`;
}
