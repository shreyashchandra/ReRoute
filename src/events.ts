import { EventEmitter } from 'node:events';

/** In-process change feed: the ops console listens over SSE and refreshes what changed. */
export const bus = new EventEmitter();
bus.setMaxListeners(200);

export function emit(conversationId: string) {
  bus.emit('change', { conversation_id: conversationId });
}
