export interface StateRecordPatch {key:string;baseVersion:number|null;version:number;records?:{id:string;[key:string]:unknown}[];value?:unknown}
export function applyRecordPatch<T>(current:T,patch:StateRecordPatch):T {
 if(Object.prototype.hasOwnProperty.call(patch,'value'))return patch.value as T;
 if(!Array.isArray(current)||!Array.isArray(patch.records))throw Error('Incomplete confirmed save response.');
 const records=new Map(patch.records.map(x=>[x.id,x]));
 if(records.size!==patch.records.length||patch.records.some(x=>!x.id))throw Error('Invalid confirmed record IDs.');
 const result=current.map(x=>records.get(x.id)||x),ids=new Set(current.map(x=>x.id));
 for(const record of patch.records)if(!ids.has(record.id))result.push(record);
 return result as T;
}
export function dispatchConfirmedState(data:{patches?:StateRecordPatch[];rows?:unknown[];versions?:unknown[]}){
 for(const patch of data.patches||[])window.dispatchEvent(new CustomEvent('vejoy:committed-app-patch',{detail:patch}));
 for(const row of data.rows||[])window.dispatchEvent(new CustomEvent('vejoy:committed-app-state',{detail:row}));
 if(Array.isArray(data.versions))window.dispatchEvent(new CustomEvent('vejoy:server-state-versions',{detail:data.versions}));
}
