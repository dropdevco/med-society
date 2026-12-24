/** Is the report about the page the visitor is on, or about MedSociety as a whole? */
export type Scope = 'page' | 'site';
export const SCOPES: Scope[] = ['page', 'site'];

/**
 * The `path` the widget sends to /api/feedback. A report about the whole site
 * carries no page: api/feedback.ts then stores `page_path` and `page_key` as
 * null, leaves it out of the "same page" count, and titles the alert "site".
 */
export function reportPath(scope: Scope, pathname: string): string {
    return scope === 'site' ? '' : pathname;
}
