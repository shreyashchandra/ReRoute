/**
 * Eval harness over the 300 sample conversations.
 *   npm run eval                 clean TMS
 *   npm run eval -- --chaos      20% 500s + 30% lost write responses (idempotency check)
 *   npm run eval -- --llm        allow the OpenAI fallback (needs OPENAI_API_KEY)
 * Writes server/eval/out/report.json and report.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runEval } from '../src/eval/harness.js';
import { SERVER_DIR } from '../src/paths.js';

process.env.NODE_ENV = 'test'; // silence logs
const args = new Set(process.argv.slice(2));
const r = await runEval({ chaos: args.has('--chaos'), useLlm: args.has('--llm') });

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const lines = [
  `# Eval report (${r.mode}${r.llm ? ', LLM fallback on' : ', rules only'})`,
  '',
  `- Conversations: **${r.n}**`,
  `- Outcome accuracy (action + fields + behaviour): **${pct(r.outcome_accuracy)}**`,
  `- Action accuracy: ${pct(r.action_accuracy)}`,
  `- Reply in customer's language: ${pct(r.reply_language_match)}`,
  `- Double bookings: ${r.double_bookings} · Promise violations: ${r.promise_violations}`,
  `- Cost: LLM ₹${r.cost.llm_inr.toFixed(2)} (${r.cost.llm_calls} calls) + channel ₹${r.cost.channel_inr.toFixed(2)} = ₹${r.cost.total_inr.toFixed(2)}; rescued ${r.rescued}; **₹${(r.cost.per_rescued_inr ?? 0).toFixed(2)} per rescued shipment**`,
  '',
  '| Gold action | n | accuracy |',
  '|---|---|---|',
  ...Object.entries(r.by_action).map(([k, v]) => `| ${k} | ${v.n} | ${pct(v.accuracy)} |`),
  '',
  '| Language | n | accuracy |',
  '|---|---|---|',
  ...Object.entries(r.by_language).map(([k, v]) => `| ${k} | ${v.n} | ${pct(v.accuracy)} |`),
  '',
  `## Failures (${r.failures.length})`,
  ...r.failures.slice(0, 30).map((f) => `- ${f.id} gold=${f.gold} predicted=${JSON.stringify(f.predicted)} failed=${f.failed.join(',')}`),
];
const outDir = join(SERVER_DIR, 'eval', 'out');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'report.json'), JSON.stringify(r, null, 2));
writeFileSync(join(outDir, 'report.md'), lines.join('\n') + '\n');
console.log(lines.slice(0, 22).join('\n'));
if (r.failures.length) console.log('\nFirst failures:\n' + r.failures.slice(0, 15).map((f) => `  ${f.id} ${f.gold} -> ${JSON.stringify(f.predicted)} [${f.failed}]\n     ${f.replies.join(' || ').slice(0, 300)}`).join('\n'));
