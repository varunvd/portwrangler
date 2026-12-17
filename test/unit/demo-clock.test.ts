import { describe, expect, it } from 'vitest';
import { demoClockShiftSec } from '../../src/discovery/index.js';

describe('the demo clock shift', () => {
  it('is off unless PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS is set to a sensible number of hours', () => {
    expect(demoClockShiftSec({})).toBe(0);
    expect(demoClockShiftSec({ PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS: '51' })).toBe(51 * 3600);
    expect(demoClockShiftSec({ PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS: '0.5' })).toBe(1800);
    for (const bad of ['', 'soon', '-3', '0', 'Infinity', '100000']) {
      expect(demoClockShiftSec({ PORTWRANGLER_DEMO_CLOCK_SHIFT_HOURS: bad })).toBe(0);
    }
  });
});
