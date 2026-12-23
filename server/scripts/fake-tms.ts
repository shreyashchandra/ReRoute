import { join } from 'node:path';
import { PILOT_PACK } from '../src/paths.js';
/** Run the fake TMS standalone for local development: npm run fake-tms (port 4010). */
import { FakeTms } from '../src/fake-tms/server.js';

const fake = new FakeTms({
  seedFile: join(PILOT_PACK, 'ndr_events.jsonl'),
  failRate: Number(process.env.FAIL_RATE ?? 0.1),
  lostWriteRate: Number(process.env.LOST_WRITE_RATE ?? 0.1),
  rpm: Number(process.env.RPM ?? 30),
});
const url = await fake.start(Number(process.env.PORT ?? 4010));
console.log(`fake TMS on ${url}  (any Bearer key works; POST /v1/sandbox/tenants for one)`);
