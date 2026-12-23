import {json,readBody,requireWorker,loadState,saveState,deleteJob,expiryFor,OUTPUT_BASE} from '../_lib.mjs';
export default async function handler(req,res){
 try{requireWorker(req);const b=JSON.parse((await readBody(req)).toString()||'{}');
  const s=await loadState(b.jobId);if(!s)return json(res,404,{error:'Job scaduto'});
  if(s.expiresAt&&s.expiresAt<Date.now()){await deleteJob(s.id).catch(()=>{});return json(res,404,{error:'Job scaduto'})}
  Object.assign(s,{status:b.status||s.status,phase:String(b.phase||s.phase).slice(0,240),
   ratio:Math.max(s.ratio||0,Math.min(1,Number(b.ratio||0))),
   outputs:b.outputs?Object.fromEntries(Object.entries(b.outputs).filter(([k,v])=>OUTPUT_BASE[k]&&typeof v==='string'&&v.startsWith(`jobs/${s.id}/output/`))):s.outputs,
   error:b.error?String(b.error).slice(0,500):undefined,updatedAt:Date.now()});
  if(s.status==='done'&&!s.doneAt)s.doneAt=Date.now();
  if(s.status==='done')s.expiresAt=expiryFor(s.createdAt||s.doneAt,s.doneAt);
  // Terminale: testo/lyrics non servono piu', via dallo stato Blob.
  if(s.status==='done'||s.status==='error'){s.lyrics='';s.keyText=''}
  await saveState(s);return json(res,200,{ok:true});
 }catch(e){return json(res,e.status||500,{error:e.message})}
}
