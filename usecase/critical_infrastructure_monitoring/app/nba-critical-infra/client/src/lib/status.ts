import { formatStamp, toDate } from './format';
import type { OpsStatusRow } from './rows';

/** A run older than this is shown as stale rather than "current". */
export const STALE_AFTER_MINUTES = 90;

/**
 * Feed freshness against the page's own clock, so the status, the hero time and the handover all
 * agree. (The warehouse's minutes_since_run is measured on a different clock and is not used.)
 */
export function feedHealth(ops: OpsStatusRow | null | undefined, now: Date) {
  if (!ops) return { current: false, label: 'Checking feeds', tone: 'muted' as const };
  const runAt = toDate(ops.run_ts);
  const minutes = runAt ? (now.getTime() - runAt.getTime()) / 60000 : Number.NaN;
  if (Number.isFinite(minutes) && minutes <= STALE_AFTER_MINUTES) return { current: true, label: 'All feeds current', tone: 'ok' as const };
  return { current: false, label: `Data as of ${formatStamp(ops.run_ts, now)}`, tone: 'warn' as const };
}


/** Turn warehouse/UC errors into something an officer (or a demo audience) can act on. */
export function friendlyError(message: string): string {
  if (/TABLE_OR_VIEW_NOT_FOUND|SCHEMA_NOT_FOUND/i.test(message)) {
    return 'The governed gold tables were not found. Run the critical infrastructure monitoring pipeline job, then refresh.';
  }
  if (/PERMISSION_DENIED|INSUFFICIENT_PERMISSIONS|does not have/i.test(message)) {
    return 'Your account does not have access to this data in Unity Catalog. Ask the data owner for SELECT on the operations schema.';
  }
  if (/timeout|timed out/i.test(message)) return 'The SQL warehouse took too long to respond. Try refreshing in a moment.';
  return message;
}

