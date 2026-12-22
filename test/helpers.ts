import { resetDb } from '../src/db.js';
import { setFixedTime } from '../src/clock.js';
import { config } from '../src/config.js';
import { FakeTms, type FakeTmsOptions } from '../src/fake-tms/server.js';
import { setTmsFactory, TmsClient } from '../src/tms/client.js';

/** Monday 21 Dec 2026, 10:00 IST. */
export const MONDAY_10AM = Date.parse('2026-12-21T04:30:00Z');
export const KEY = 'tms_test_key';

export async function setup(opts: FakeTmsOptions = {}) {
  process.env.NODE_ENV = 'test';
  config.openaiApiKey = '';
  resetDb(':memory:');
  setFixedTime(MONDAY_10AM);
  const fake = new FakeTms(opts);
  await fake.start();
  setTmsFactory((k) => new TmsClient(k, { baseUrl: fake.url, rpm: 1_000_000, baseBackoffMs: 1, maxAttempts: 8 }));
  return {
    fake,
    async teardown() {
      await fake.stop();
      setTmsFactory(null);
      setFixedTime(null);
    },
  };
}
