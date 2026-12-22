import {json,list,del} from './_lib.mjs';
export default async function handler(req,res){
 if(req.headers.authorization!==`Bearer ${process.env.CRON_SECRET||''}`)return json(res,401,{error:'Non autorizzato'});
 const cutoff=Date.now()-24*3600*1000;let deleted=0,cursor;
 do{const page=await list({prefix:'jobs/',cursor,limit:1000});cursor=page.cursor;
  const old=page.blobs.filter(b=>new Date(b.uploadedAt).getTime()<cutoff).map(b=>b.url);
  if(old.length){await del(old);deleted+=old.length}
 }while(cursor);
 return json(res,200,{deleted});
}
