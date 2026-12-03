/**
 * Try one briefing by hand:  npm run brief -- someone@avvaiyarpadasalai.org
 * Prints the briefing; sends nothing unless --send is given (then SUGA_BRIEFING decides: preview goes to SUGA_PREVIEW_TO).
 * Uses the real Dashboard and model from .env, and counts toward the monthly cap.
 */
import { loadConfig, configWarnings } from './config';
import { buildDeps } from './app';
import { runBriefing } from './briefing';

async function cli(argv: string[]): Promise<void> {
  const [cmd, email, ...rest] = argv;
  if (cmd !== 'brief' || !email) { console.log('Usage: npm run brief -- <staff e-mail> [--send]'); process.exitCode = 2; return; }
  const cfg = loadConfig();
  for (const w of configWarnings(cfg)) console.warn('[Config] ' + w);
  if (!rest.includes('--send')) cfg.briefing = 'off'; // print only
  const d = buildDeps(cfg);
  await d.store.ensure();
  const row = await runBriefing(d, email.toLowerCase());
  if (!row) { console.log('Not a staff member on the Dashboard — no briefing.'); return; }
  console.log('\n' + row.subject + '\n' + '-'.repeat(row.subject.length) + '\n' + row.text + '\n\n(' + (row.deliveredTo ? row.status + ' to ' + row.deliveredTo : 'printed only') + ')');
  const b = await d.budget.status(); console.log('Budget ' + b.month + ': $' + b.spentUsd.toFixed(4) + ' of $' + b.capUsd + ' used.');
}

void cli(process.argv.slice(2)).catch((e) => { console.error(String((e as Error).message || e)); process.exitCode = 1; });
