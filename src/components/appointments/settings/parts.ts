import type { BookingDraft, DraftProblem } from '../../../lib/bookingDraft';
import type { AppointmentWords } from '../words';

/** What every section of the appointment settings is given: the form so far, and how to change it. Saving is the page's. */
export interface PartProps { d: BookingDraft; words: AppointmentWords; problems: DraftProblem[]; change: (next: Partial<BookingDraft>) => void }

/** The choices on offer, with the one already set among them. */
export const plus = (list: number[], current: number) => (list.includes(current) ? list : [...list, current].sort((a, b) => a - b));
