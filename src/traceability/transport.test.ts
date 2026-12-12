import {beforeEach,describe,expect,it,vi} from 'vitest';
const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('../lib/supabase',()=>({supabase:{functions:{invoke}}}));
vi.mock('../lib/stateRecordPatch',()=>({dispatchConfirmedState:vi.fn()}));
import {runTraceCommand} from './transport';
describe('paneer save transport',()=>{
 beforeEach(()=>invoke.mockReset());
 it('keeps the original command and timestamp after a lost response',async()=>{
  const payload={roundId:'retry-round',expectedRound:{status:'coagulation'},updates:{status:'pressing',pressingStartedAt:'2026-12-12T10:00:00Z'},event:{type:'pressing',stage:'Pressing',source:'workflow',details:'Start pressing'}};
  invoke.mockResolvedValueOnce({error:Error('Network response lost')}).mockResolvedValueOnce({data:{ok:true,result:'confirmed',patches:[]}});
  await expect(runTraceCommand('activity',payload)).rejects.toThrow('Network response lost');
  await expect(runTraceCommand('activity',{...payload,updates:{...payload.updates,pressingStartedAt:'2026-12-12T10:01:00Z'}})).resolves.toBe('confirmed');
  expect(invoke.mock.calls[1][1].body).toEqual(invoke.mock.calls[0][1].body);
  expect(invoke.mock.calls[0][1].timeout).toBe(17_000);
 });
 it('clears an attempt only after the server confirms it was rejected',async()=>{
  const payload={roundId:'rejected-round'};
  invoke.mockResolvedValueOnce({error:{message:'Conflict',context:{json:async()=>({error:'Record changed',uncertain:false})}}}).mockResolvedValueOnce({data:{ok:true,result:'saved'}});
  await expect(runTraceCommand('trays',payload)).rejects.toThrow('Record changed');
  await runTraceCommand('trays',payload);
  expect(invoke.mock.calls[1][1].body.id).not.toBe(invoke.mock.calls[0][1].body.id);
 });
});
