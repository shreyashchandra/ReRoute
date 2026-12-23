import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Folder locations, worked out from this file so the server runs the same from any working directory.
 * This file lives in server/src (tsx) or server/dist (compiled), so one level up is always server/.
 */
export const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Sample data from the pilot pack, used by the fake TMS, tests and the eval harness. */
export const FIXTURES = join(SERVER_DIR, 'fixtures');
