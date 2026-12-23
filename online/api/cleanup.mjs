import {json,runCleanup} from './_lib.mjs';
// Backup giornaliero: su Hobby il cron puo' girare al massimo una volta al
// giorno (schedule piu' frequenti fanno fallire il deploy, niente Pro).
// La pulizia frequente e' opportunistica in create/start/status/download.
export default async function handler(req,res){
 if(req.headers.authorization!==`Bearer ${process.env.CRON_SECRET||''}`)return json(res,401,{error:'Non autorizzato'});
 try{return json(res,200,await runCleanup())}
 catch(e){return json(res,500,{error:e.message})}
}
