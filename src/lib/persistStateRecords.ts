import type { SupabaseClient } from '@supabase/supabase-js';
import type { RecordEdit } from '../traceability/server/commit';
import type { StateRecordPatch } from './stateRecordPatch';

export interface StateRecordGroup { key: string; records: RecordEdit[] }
export type StateMutation = { id: string; key: string; records: RecordEdit[] }
  | { id: string; groups: StateRecordGroup[] };
interface StateSaveReceipt {
  ok: true;
  patches: StateRecordPatch[];
  versions?: { key: string; version: number }[];
}
function hasConfirmation(data: unknown, request: StateMutation): data is StateSaveReceipt {
  const receipt = data as Partial<StateSaveReceipt> | null;
  if (!receipt?.ok || !Array.isArray(receipt.patches)) return false;
  const groups = 'groups' in request ? request.groups : [request];
  return groups.every(group => {
    const patch = receipt.patches!.find(item => item.key === group.key);
    return patch && Number.isSafeInteger(patch.version) && patch.version >= 0
      && (patch.baseVersion === null || Number.isSafeInteger(patch.baseVersion))
      && Array.isArray(patch.records)
      && new Set(patch.records.map(record => record.id)).size === patch.records.length
      && group.records.every(record => patch.records!.some(saved => saved.id === record.id));
  });
}
export async function persistStateRecords(
  client: Pick<SupabaseClient, 'rpc'>, request: StateMutation,
): Promise<StateSaveReceipt> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { data, error } = await client.rpc('commit_app_state_records', { request }).abortSignal(controller.signal);
        if (error) {
          // SQL errors confirm rollback. Lost HTTP replies require the same operation ID.
          const definitive = /^[0-9A-Z]{5}$/.test(error.code || '');
          throw Object.assign(new Error(error.message || 'The server did not confirm this save.'), {
            uncertain: !definitive, code: error.code,
          });
        }
        if (!hasConfirmation(data, request)) throw Object.assign(new Error('Incomplete save confirmation. Keep the form open.'), { uncertain: true });
        return data;
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error('Save was not confirmed. Retry the same entry.');
        if (!Object.prototype.hasOwnProperty.call(error, 'uncertain')) Object.assign(error, { uncertain: true });
        if ((error as Error & { uncertain: boolean }).uncertain && attempt === 0 && !controller.signal.aborted) continue;
        throw error;
      }
    }
    throw Object.assign(new Error('Save was not confirmed. Retry the same entry.'), { uncertain: true });
  } finally { clearTimeout(timer); }
}
