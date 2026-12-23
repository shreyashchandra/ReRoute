import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Folder locations, worked out from this file so the server runs the same from any working directory.
 * This file lives in server/src (tsx) or server/dist (compiled), so one level up is always server/.
 */
export const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = join(SERVER_DIR, '..');
export const CLIENT_DIST = join(REPO_DIR, 'client', 'dist');
export const PILOT_PACK = join(REPO_DIR, 'pilot_pack');
