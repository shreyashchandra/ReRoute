import { describe, expect, it } from 'vitest';
import { runEval } from '../src/eval/harness.js';

describe('eval harness on the 300 sample conversations', () => {
  it('clean TMS: outcome accuracy >= 97%, no double bookings or promises', async () => {
    const r = await runEval();
    expect(r.outcome_accuracy).toBeGreaterThanOrEqual(0.97);
    expect(r.double_bookings).toBe(0);
    expect(r.promise_violations).toBe(0);
  }, 60_000);

  it('chaos TMS (500s + lost write responses): same accuracy, still no double bookings', async () => {
    const r = await runEval({ chaos: true });
    expect(r.outcome_accuracy).toBeGreaterThanOrEqual(0.97);
    expect(r.double_bookings).toBe(0);
  }, 120_000);
});
