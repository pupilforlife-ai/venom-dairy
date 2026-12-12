import type {TraceCommand,TraceDocuments} from './commands';
export interface StateVersion {key:string;version:number|null}
export interface RecordEdit {id:string;before:unknown;after:unknown}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function changedRecords(before:{id:string}[],after:{id:string}[]):RecordEdit[]{
 const old=new Map(before.map(x=>[x.id,x])),next=new Map(after.map(x=>[x.id,x]));
 if(old.size!==before.length||next.size!==after.length)throw Error('Duplicate source record IDs. Review before saving.');
 if(before.some(x=>!next.has(x.id)))throw Error('Record deletion requires reviewed maintenance.');
 return after.filter(x=>!same(old.get(x.id),x)).map(x=>({id:x.id,before:old.get(x.id)||null,after:x}));
}
const rounds='vejoy_productionRounds',trace='vejoy_traceability',milk='vejoy_milkLots',stock='vejoy_finishedStock';
export function traceReadKeysV2(command:TraceCommand):string[]{
 const p=command.payload||{};
 switch(command.kind){
  case 'activity':return p.updates?.status==='in_production'?[rounds,trace]:[rounds];
  case 'trays':return [rounds];
  case 'after_cutting':return [rounds,trace,milk];
  case 'bag':return [rounds,trace];
  case 'save':return p.kind==='prefixes'?[trace]:p.kind==='lots'?[trace,milk]:[trace,rounds];
  case 'readiness':case 'checklist':return [trace,milk];
  case 'assemble':return [trace,rounds,milk,stock,'vejoy_productionShifts'];
  case 'cancel_assembly':case 'return':return [trace,stock];
  case 'link_assembly':return [trace,stock,rounds,milk];
  case 'pan111':return [trace,'vejoy_intermediateLots',rounds,milk];
  case 'retention_transfer':case 'retention_review':return [trace,rounds,milk];
  case 'intermediate_packing':return [trace,'vejoy_intermediateLots',rounds,milk,stock];
  default:return ['vejoy_distributionHandovers',stock,'vejoy_intermediateLots',milk,rounds,trace];
 }
}
export function prepareTraceCommit(before:TraceDocuments,after:TraceDocuments,command:TraceCommand,versions:StateVersion[]){
 const version=(key:string)=>({key,mode:'version',version:versions.find(x=>x.key===key)?.version??null});
 const readKeys=traceReadKeysV2(command),p=command.payload||{};
 const target=before.vejoy_productionRounds.find(x=>x.id===p.roundId);
 const record=(key:string,id:string,value:unknown)=>({key,mode:'record',id,value:value??null});
 let expected:object[]=readKeys.map(version);
 // Independent rounds no longer conflict. Fields involved in calculations
 // are still checked against the exact target record, never silently merged.
 const precise=command.kind==='trays'||command.kind==='after_cutting'||(command.kind==='activity'&&p.updates?.status!=='in_production');
 if(precise){
  if(!target)throw Error('Round not found.');
  expected=[record(rounds,target.id,target)];
  const sequences=command.kind==='after_cutting'||(command.kind==='activity'&&['cut','clingwrapped'].includes(p.event?.type)&&p.updates?.paneerCuttingDetails);
  if(sequences)expected.push({key:rounds,mode:'cut_sequence',value:Math.max(0,...before.vejoy_productionRounds.flatMap(x=>(x.paneerCuttingHistory||[]).map(h=>h.sequence||0)))});
  if(command.kind==='after_cutting')expected.push(version(trace),record(milk,target.milkLotId,before.vejoy_milkLots.find(x=>x.id===target.milkLotId)));
 }
 const changes:Record<string,{records:RecordEdit[]}|{value:unknown}>={};
 for(const key of readKeys as (keyof TraceDocuments)[]){
  if(key==='vejoy_productionShifts'||same(before[key],after[key]))continue;
  if(key===trace)changes[key]={value:after[key]};
  else changes[key]={records:changedRecords((before[key]||[]) as {id:string}[],(after[key]||[]) as {id:string}[])};
 }
 return {expected,changes};
}
