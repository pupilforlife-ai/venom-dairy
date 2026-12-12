import {beforeEach,describe,expect,it,vi} from 'vitest';
import {FunctionRegion} from '@supabase/supabase-js';
const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('../lib/supabase',()=>({supabase:{functions:{invoke}}}));
vi.mock('../lib/stateRecordPatch',()=>({dispatchConfirmedState:vi.fn()}));
import {runTraceCommand} from './transport';
describe('paneer save transport',()=>{
 beforeEach(()=>invoke.mockReset());
 it('keeps the original command and timestamp after a lost response',async()=>{
  const payload={roundId:'retry-round',expectedRound:{status:'coagulation'},updates:{status:'pressing',pressingStartedAt:'2026-12-12T10:00:00Z'},event:{type:'pressing',stage:'Pressing',source:'workflow',details:'Start pressing'}};
  invoke.mockResolvedValueOnce({error:Error('Network response lost')}).mockResolvedValueOnce({error:Error('Network response lost')}).mockResolvedValueOnce({data:{ok:true,result:'confirmed',patches:[]}});
  await expect(runTraceCommand('activity',payload)).rejects.toThrow('Network response lost');
  await expect(runTraceCommand('activity',{...payload,updates:{...payload.updates,pressingStartedAt:'2026-12-12T10:01:00Z'}})).resolves.toBe('confirmed');
  expect(invoke.mock.calls[2][1].body).toEqual(invoke.mock.calls[0][1].body);
  expect(invoke.mock.calls[0][1].region).toBe(FunctionRegion.ApSouth1);
  expect(invoke.mock.calls[0][1].timeout).toBe(8_000);
  expect(invoke.mock.calls[1][1].region).toBeUndefined();
  expect(invoke.mock.calls[1][1].timeout).toBeLessThanOrEqual(9_000);
 });
 it('clears an attempt only after the server confirms it was rejected',async()=>{
  const payload={roundId:'rejected-round'};
  invoke.mockResolvedValueOnce({error:{message:'Conflict',context:{status:400,json:async()=>({error:'Record changed',uncertain:false})}}}).mockResolvedValueOnce({data:{ok:true,result:'saved'}});
  await expect(runTraceCommand('trays',payload)).rejects.toThrow('Record changed');
  await runTraceCommand('trays',payload);
  expect(invoke.mock.calls[1][1].body.id).not.toBe(invoke.mock.calls[0][1].body.id);
 });
 it('reroutes an unavailable region with the identical save reference',async()=>{
  invoke.mockResolvedValueOnce({error:{message:'Region unavailable',context:{status:503}}}).mockResolvedValueOnce({data:{ok:true,result:'once'}});
  await expect(runTraceCommand('trays',{roundId:'regional-retry'})).resolves.toBe('once');
  expect(invoke.mock.calls[1][1].body).toEqual(invoke.mock.calls[0][1].body);
  expect(invoke.mock.calls[0][1].region).toBe(FunctionRegion.ApSouth1);
  expect(invoke.mock.calls[1][1].region).toBeUndefined();
 });
 it('does not reroute an authentication refusal',async()=>{
  invoke.mockResolvedValueOnce({error:{message:'Sign in',context:{status:401,json:async()=>({error:'Sign in',uncertain:false})}}});
  await expect(runTraceCommand('trays',{roundId:'auth-refused'})).rejects.toThrow('Sign in');
  expect(invoke).toHaveBeenCalledTimes(1);
 });
 it('does not start a fallback after the total save deadline',async()=>{
  const now=vi.spyOn(Date,'now').mockReturnValueOnce(0).mockReturnValueOnce(17_001);
  try{
   invoke.mockResolvedValueOnce({error:Error('Network timeout')});
   await expect(runTraceCommand('trays',{roundId:'regional-deadline'})).rejects.toThrow('Network timeout');
   expect(invoke).toHaveBeenCalledTimes(1);
  }finally{now.mockRestore();}
 });
});
