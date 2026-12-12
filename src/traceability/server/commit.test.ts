import {describe,it,expect} from 'vitest';
import {changedRecords,prepareTraceCommit,traceReadKeysV2} from './commit';
import {prepareTraceCommand,type TraceDocuments} from './commands';
import {makePaneerQaFixture} from '../testing/qaFixture';
import {applyRecordPatch} from '../../lib/stateRecordPatch';
const fixture=():TraceDocuments=>{const q=makePaneerQaFixture();return {vejoy_productionRounds:q.rounds,vejoy_milkLots:q.lots,vejoy_traceability:q.state,vejoy_finishedStock:[],vejoy_intermediateLots:[],vejoy_distributionHandovers:[]};};
describe('record commit safety',()=>{
 it('includes only changed records, preserves additions, and refuses deletion/duplicate identities',()=>{
  const a={id:'a',weight:72},b={id:'b',weight:80};
  expect(changedRecords([a,b],[a,{...b,weight:81},{id:'c',weight:5}])).toEqual([{id:'b',before:b,after:{id:'b',weight:81}},{id:'c',before:null,after:{id:'c',weight:5}}]);
  expect(()=>changedRecords([a,b],[a])).toThrow('deletion');
  expect(()=>changedRecords([a],[a,a])).toThrow('Duplicate');
 });
 it('compares only the target record for a normal stage change, retaining full shared checks at production start',()=>{
  const d=fixture();d.vejoy_productionRounds[0]={...d.vejoy_productionRounds[0],status:'cut'};const r=d.vejoy_productionRounds[0],q={id:'stage',kind:'activity',payload:{roundId:r.id,expectedRound:r,updates:{status:'chiller_storage'},event:{type:'chiller',source:'workflow'}}};
  const after=prepareTraceCommand(d,q,'team','staff','2026-12-12T12:00:00Z').documents;
  const p=prepareTraceCommit(d,after,q,[{key:'vejoy_productionRounds',version:7}]);
  expect(p.expected).toEqual([{key:'vejoy_productionRounds',mode:'record',id:r.id,value:r}]);
  expect(Object.keys(p.changes)).toEqual(['vejoy_productionRounds']);
  expect(traceReadKeysV2({...q,payload:{...q.payload,updates:{status:'in_production'}}})).toEqual(['vejoy_productionRounds','vejoy_traceability']);
 });
 it('does not consume a version gap as though a partial record reply were a complete collection',()=>{
  const original=[{id:'a',weight:72},{id:'b',weight:80}],patch={key:'rounds',baseVersion:5,version:6,records:[{id:'a',weight:70}]};
  expect(applyRecordPatch(original,patch)).toEqual([{id:'a',weight:70},{id:'b',weight:80}]);
  expect(original[0].weight).toBe(72);
  expect(()=>applyRecordPatch(original,{...patch,records:undefined})).toThrow('Incomplete');
  expect(()=>applyRecordPatch(original,{...patch,records:[{id:'a'},{id:'a'}]})).toThrow('Invalid');
 });
});
