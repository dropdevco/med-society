export * from '../../shared/filters.js';

/**
 * The "Clinics only" filter (`clinic=1`) is built but off: it shows only in
 * builds with VITE_CLINIC_FILTER=on, and the server reads `clinic=1` only with
 * CLINIC_FILTER=on (api/agent.ts). Switch both on together.
 */
export const CLINIC_FILTER_ON = import.meta.env?.VITE_CLINIC_FILTER === 'on';
