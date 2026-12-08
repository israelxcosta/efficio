// Fee periods (vigências de honorários): one year each, back to back, the first one starting on the
// client's contract start date. Since 08/12/2026 (migration 0041) each period keeps its own dates: they
// are filled with these 12 months and the owner may change them (a period ended early, a new one in the
// middle of the year when the client changes regime). `feePeriod` gives the default dates.

import { addDays, addMonths, parseISODate, type ISODate } from './dates';

export interface FeePeriod {
  /** 0-based: 0 is the first year of the contract. */
  index: number;
  startDate: ISODate;
  /** Inclusive: the day before the next period starts. */
  endDate: ISODate;
}

/** Period `index` of a contract started on `contractStart` (Feb 29 anchors fall on Feb 28). */
export function feePeriod(contractStart: ISODate, index: number): FeePeriod {
  const anchor = parseISODate(contractStart).day;
  return {
    index,
    startDate: addMonths(contractStart, index * 12, anchor),
    endDate: addDays(addMonths(contractStart, (index + 1) * 12, anchor), -1),
  };
}

/** Index of the period that contains `date` (negative before the contract starts). */
export function feePeriodIndexAt(contractStart: ISODate, date: ISODate): number {
  const index = parseISODate(date).year - parseISODate(contractStart).year;
  return feePeriod(contractStart, index).startDate > date ? index - 1 : index;
}

/** The default dates of a period starting on `startDate`: 12 months, the last day included. */
export function twelveMonthsFrom(startDate: ISODate): { startDate: ISODate; endDate: ISODate } {
  const anchor = parseISODate(startDate).day;
  return { startDate, endDate: addDays(addMonths(startDate, 12, anchor), -1) };
}

/** The period that contains `date` (each period keeps its own dates), or undefined. */
export function feeCovering<T extends { startDate: ISODate; endDate: ISODate }>(fees: readonly T[], date: ISODate): T | undefined {
  return fees.find((f) => f.startDate <= date && date <= f.endDate);
}

/**
 * The period after `last` (the first one when there is none): while `last` keeps its default dates the
 * contract's calendar goes on (`feePeriod`, so a 29/02 contract comes back to the 29th); once its dates
 * were changed, 12 months from the day after it ends. One rule for the screen, "+ nova vigência" and the
 * yearly adjustment (audit 08/12/2026).
 */
export function nextFeePeriod(
  contractStart: ISODate,
  last?: { index: number; startDate: ISODate; endDate: ISODate } | null,
): FeePeriod {
  if (!last) return feePeriod(contractStart, 0);
  const standard = feePeriod(contractStart, last.index);
  if (standard.startDate === last.startDate && standard.endDate === last.endDate) return feePeriod(contractStart, last.index + 1);
  return { index: last.index + 1, ...twelveMonthsFrom(addDays(last.endDate, 1)) };
}
