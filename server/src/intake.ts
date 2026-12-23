import { config } from './config.js';
import { getDb } from './db.js';
import { log } from './log.js';
import { keyHash } from './pii.js';
import { markNdrSeen } from './store.js';
import { getTms, type NdrEvent } from './tms/client.js';
import { startConversation } from './agent/engine.js';

let running = false;

/** True while a poll is walking the TMS feed. */
export const isPolling = () => running;

/**
 * Poll the TMS NDR feed (the webhook drops events, so polling is the source of truth).
 * Walks every page; starts a conversation for each NDR not seen before, up to POLL_MAX_NEW per cycle
 * so a backlog doesn't flood the desk or the TMS rate limit.
 */
export async function pollOnce(apiKey = config.tmsApiKey, maxNew = config.pollMaxNew): Promise<{ scanned: number; started: number }> {
  if (!apiKey) return { scanned: 0, started: 0 };
  if (running) return { scanned: 0, started: 0 };
  running = true;
  const tenant = keyHash(apiKey);
  let scanned = 0;
  let started = 0;
  try {
    for await (const ndr of getTms(apiKey).listNdrs('open')) {
      scanned++;
      if (started >= maxNew) continue;
      if (!markNdrSeen(tenant, ndr.ndr_id)) continue;
      try {
        await startConversation({ apiKey, ndr, source: 'poller' });
        started++;
      } catch (e) {
        getDb().prepare('DELETE FROM seen_ndrs WHERE tenant = ? AND ndr_id = ?').run(tenant, ndr.ndr_id);
        log.warn('poll.start_failed', { ndr_id: ndr.ndr_id, err: String((e as Error).message) });
      }
    }
  } catch (e) {
    log.warn('poll.failed', { err: String((e as Error).message), scanned });
  } finally {
    running = false;
  }
  log.info('poll.done', { scanned, started });
  return { scanned, started };
}

/** Webhook: accepts {event:"ndr.created", data:{...ndr}} or a bare NDR object. Dedupes with the poller. */
export async function onWebhook(body: unknown): Promise<{ accepted: boolean; conversation_id?: string }> {
  const b = body as { event?: string; data?: NdrEvent; ndr?: NdrEvent } & Partial<NdrEvent>;
  const ndr = (b.data ?? b.ndr ?? (b.awb ? (b as NdrEvent) : undefined)) as NdrEvent | undefined;
  if (!ndr?.awb || !ndr.ndr_id || !config.tmsApiKey) return { accepted: false };
  if (!markNdrSeen(keyHash(config.tmsApiKey), ndr.ndr_id)) return { accepted: true };
  const r = await startConversation({ apiKey: config.tmsApiKey, ndr, source: 'webhook' });
  return { accepted: true, conversation_id: r.conversation.id };
}
