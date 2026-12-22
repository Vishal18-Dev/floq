import { it, expect } from 'vitest';
import { businessDate, businessDayRange, businessHour, shiftDate } from '@floq/utils';

it('the business day runs from 4 am to 4 am IST', () => {
  // 00:15 IST on 25 Nov: a late-night sale belongs to the evening of the 24th.
  expect(businessDate(new Date('2026-11-24T18:45:00.000Z'))).toBe('2026-11-24');
  // 03:59:59 IST, then 04:00 IST.
  expect(businessDate(new Date('2026-11-24T22:29:59.999Z'))).toBe('2026-11-24');
  expect(businessDate(new Date('2026-11-24T22:30:00.000Z'))).toBe('2026-11-25');
  // 05:00 IST is still the day before in UTC (H7).
  expect(businessDate(new Date('2026-11-24T23:30:00.000Z'))).toBe('2026-11-25');
  expect(businessDayRange('2026-11-25')).toEqual({ start: '2026-11-24T22:30:00.000Z', end: '2026-11-25T22:29:59.999Z' });
  // Hours on the clock don't shift.
  expect(businessHour('2026-11-24T19:00:00.000Z')).toBe(0);
  expect(businessHour('2026-11-25T08:30:00.000Z')).toBe(14);
  expect(shiftDate('2027-01-03', -7)).toBe('2026-12-27');
});
