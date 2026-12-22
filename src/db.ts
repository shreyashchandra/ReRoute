import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

let db: DatabaseSync | null = null;

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  tenant TEXT NOT NULL,          -- hash of the TMS key the NDR came from
  api_key TEXT NOT NULL,         -- TMS key needed for write-back (sandbox key; never logged)
  source TEXT NOT NULL,          -- poller | webhook | eval | demo
  awb TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  brand TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  courier_remark TEXT,
  attempt_no INTEGER,
  attempted_at TEXT,
  payment_mode TEXT,
  cod_amount REAL,
  item TEXT,
  customer_name TEXT,
  phone_hash TEXT,
  phone_masked TEXT,
  city TEXT,
  address_json TEXT,
  language TEXT NOT NULL,
  state TEXT NOT NULL,           -- awaiting | collecting | confirming | resolved | closed | opted_out | handed_off
  takeover INTEGER NOT NULL DEFAULT 0,
  pending_json TEXT,
  outcome_json TEXT,
  handoff_reason TEXT,
  reminder_sent_at INTEGER,
  last_customer_at INTEGER,
  last_bot_at INTEGER,
  first_reply_at INTEGER,
  resolved_at INTEGER,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  llm_cost_inr REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conv_awb ON conversations(tenant, awb);
CREATE INDEX IF NOT EXISTS conv_state ON conversations(state);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  sender TEXT NOT NULL,          -- bot | customer | agent | system
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS timeline (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT,
  tenant TEXT NOT NULL,
  awb TEXT NOT NULL,
  event TEXT NOT NULL,
  detail TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tl_awb ON timeline(tenant, awb, id);
CREATE TABLE IF NOT EXISTS writes (
  idempotency_key TEXT NOT NULL,
  tenant TEXT NOT NULL,
  awb TEXT NOT NULL,
  action TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,          -- pending | done | failed | unknown
  response TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant, idempotency_key)
);
CREATE TABLE IF NOT EXISTS optouts (
  phone_hash TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS seen_ndrs (
  tenant TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (tenant, ndr_id)
);
`;

export function getDb(): DatabaseSync {
  if (!db) {
    if (config.dbPath !== ':memory:') mkdirSync(dirname(config.dbPath), { recursive: true });
    db = new DatabaseSync(config.dbPath);
    db.exec(SCHEMA);
  }
  return db;
}

/** Tests and the eval harness use a fresh in-memory DB. */
export function resetDb(path = ':memory:') {
  db?.close();
  config.dbPath = path;
  db = null;
  return getDb();
}
