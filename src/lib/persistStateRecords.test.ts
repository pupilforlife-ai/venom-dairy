import { describe, expect, it, vi } from 'vitest';
import { persistStateRecords, type StateMutation } from './persistStateRecords';
const request: StateMutation = { id: 'stable-id', key: 'vejoy_utilityLogs', records: [{ id: 'a', before: null, after: { id: 'a' } }] };
const receipt = { ok: true, patches: [{ key: request.key, baseVersion: 1, version: 2, records: [{ id: 'a' }] }] };
function client(replies: (() => Promise<unknown>)[]) {
  const rpc = vi.fn(() => ({ abortSignal: vi.fn(() => replies.shift()!()) }));
  return { rpc } as unknown as Parameters<typeof persistStateRecords>[0] & { rpc: ReturnType<typeof vi.fn> };
}
describe('acknowledged record transport', () => {
  it('replays a thrown network failure using the identical request', async () => {
    const api = client([async () => { throw Error('Network lost'); }, async () => ({ data: receipt, error: null })]);
    await expect(persistStateRecords(api, request)).resolves.toEqual(receipt);
    expect(api.rpc.mock.calls.map(call => call[1])).toEqual([{ request }, { request }]);
  });
  it('does not retry a confirmed SQL rollback', async () => {
    const api = client([async () => ({ data: null, error: { code: '23514', message: 'Guard rejected' } })]);
    await expect(persistStateRecords(api, request)).rejects.toMatchObject({ uncertain: false, message: 'Guard rejected' });
    expect(api.rpc).toHaveBeenCalledTimes(1);
  });
  it('keeps an unacknowledged operation uncertain after both attempts', async () => {
    const api = client([async () => { throw Error('Offline'); }, async () => { throw Error('Offline'); }]);
    await expect(persistStateRecords(api, request)).rejects.toMatchObject({ uncertain: true });
  });
  it.each([
    { ok: true, patches: [] },
    { ...receipt, patches: [{ ...receipt.patches[0], records: [{ id: 'another' }] }] },
    { ...receipt, patches: [{ ...receipt.patches[0], version: '2' }] },
  ])('rejects incomplete acknowledgements without false success', async data => {
    const api = client([async () => ({ data }), async () => ({ data })]);
    await expect(persistStateRecords(api, request)).rejects.toMatchObject({ uncertain: true });
  });
});
