import {json,readBody,requireWorker,loadState,saveState} from '../_lib.mjs';
export default async function handler(req,res){
 try{requireWorker(req);const b=JSON.parse((await readBody(req)).toString()||'{}');
  const s=await loadState(b.jobId);if(!s)return json(res,404,{error:'Job scaduto'});
  Object.assign(s,{status:b.status||s.status,phase:String(b.phase||s.phase).slice(0,240),
   ratio:Math.max(s.ratio||0,Math.min(1,Number(b.ratio||0))),outputs:b.outputs||s.outputs,
   error:b.error?String(b.error).slice(0,500):undefined,updatedAt:Date.now()});
  await saveState(s);return json(res,200,{ok:true});
 }catch(e){return json(res,e.status||500,{error:e.message})}
}
