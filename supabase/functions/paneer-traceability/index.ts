import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.98.0';
import {prepareTraceCommand,traceKeys,traceReadKeysV2,prepareTraceCommit} from '../_shared/paneerCommands.js';
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type, x-region','Content-Type':'application/json'};
Deno.serve(async(request)=>{
 if(request.method==='OPTIONS')return new Response('ok',{headers});
 const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
 const deadline=new AbortController(),timer=setTimeout(()=>deadline.abort(),15_000);
 const fetchWithinDeadline=(input,init)=>fetch(input,{...init,signal:deadline.signal});
 let commitUncertain=false;
 try{
  if(request.method!=='POST')return reply({error:'POST required'},405);
  const auth=request.headers.get('Authorization');if(!auth?.startsWith('Bearer '))return reply({error:'Sign in before saving.'},401);
  const userClient=createClient(Deno.env.get('SUPABASE_URL'),Deno.env.get('SUPABASE_ANON_KEY'),{global:{headers:{Authorization:auth},fetch:fetchWithinDeadline},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:authError}=await userClient.auth.getUser();if(authError||!user)return reply({error:'Your session could not be verified. Keep the form open and retry.'},401);
  const db=createClient(Deno.env.get('SUPABASE_URL'),Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),{global:{fetch:fetchWithinDeadline},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:profile,error:profileError}=await db.from('profiles').select('username,role,status').eq('id',user.id).single();
  if(profileError)throw profileError;
  if(profile?.status!=='approved'||!['owner','admin','staff'].includes(profile.role))return reply({error:'Approved production access required.'},403);
  const submittedBody=await request.json();if(JSON.stringify(submittedBody).length>2_000_000)return reply({error:'The save is too large.'},400);
  const {replyMode,...submitted}=submittedBody,command={...submitted,_role:profile.role};
  if(command.kind==='ping'){const {error}=await db.from('paneer_traceability_commands').select('id').limit(0);if(error)throw error;return reply({ok:true,ready:true,protocol:'record_patch_v2'});}
  const compatibleReply=async(data)=>{
   if(replyMode==='record_patch_v2')return reply(data);
   // Older clients receive their expected shape. The full read happens AFTER
   // the transaction has committed and released its locks, never inside it.
   const {data:rows,error}=await db.from('app_state').select('key,value,version').in('key',traceKeys);if(error)throw error;
   return reply({ok:true,rows,result:data.result,replayed:data.replayed});
  };
  const {data:receipt,error:receiptError}=await db.from('paneer_traceability_commands').select('id').eq('id',command.id).maybeSingle();if(receiptError)throw receiptError;
  if(receipt){commitUncertain=true;const {data,error}=await db.rpc('commit_paneer_traceability_v2',{actor_id:user.id,command,expected:[],changes:{},command_result:null});if(error){if(/^[0-9A-Z]{5}$/.test(error.code||''))commitUncertain=false;throw error;}const response=await compatibleReply(data);commitUncertain=false;return response;}
  for(let attempt=0;attempt<2;attempt++){
   const readKeys=traceReadKeysV2(command);
   const {data:rows,error:readError}=await db.from('app_state').select('key,value,version').in('key',readKeys);if(readError)throw readError;
   const documents=Object.fromEntries(traceKeys.map(key=>[key,rows.find(x=>x.key===key)?.value||(key==='vejoy_traceability'?{schema:1,lots:{},rounds:{},prefixes:{}}:[])]));
   if(readKeys.includes('vejoy_productionShifts'))documents.vejoy_productionShifts=rows.find(x=>x.key==='vejoy_productionShifts')?.value||[];
   const prepared=prepareTraceCommand(documents,command,profile.username,profile.role,new Date().toISOString());
   const {expected,changes}=prepareTraceCommit(documents,prepared.documents,command,rows);
   commitUncertain=true;
   const {data,error}=await db.rpc('commit_paneer_traceability_v2',{actor_id:user.id,command,expected,changes,command_result:prepared.result});
   if(!error){const response=await compatibleReply(data);commitUncertain=false;return response;}
   if(/^[0-9A-Z]{5}$/.test(error.code||''))commitUncertain=false;
   if(error.code!=='40001'||attempt===1)throw error;
   await new Promise(resolve=>setTimeout(resolve,50+Math.random()*100));
  }
 }catch(error){return reply({error:deadline.signal.aborted?'The server did not confirm the save within 15 seconds. Retry this same save; do not enter it again.':error?.message||'Save was not confirmed.',uncertain:commitUncertain},error?.code==='40001'?409:deadline.signal.aborted?503:400);}
 finally{clearTimeout(timer);}
});
