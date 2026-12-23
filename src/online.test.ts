import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { __setOnlineTransportForTests, ackOnlineDownload, onlineConfigured, produceOnline } from './online';
const bg = vi.hoisted(() => ({
  watchOnlineJob: vi.fn(async (_options: any) => ({ watching: true, started: true, notificationsGranted: true })),
  stopOnlineWatch: vi.fn(async (_jobId: string) => true),
  getOnlineWatchState: vi.fn(async (_jobId?: string): Promise<any> => undefined),
}));
vi.mock('./background', () => bg);
describe('produzione online ZENO',()=>{
  it('server nascosto, niente PIN/password/token nell app, HTTP nativo',()=>{
    expect(onlineConfigured()).toBe(true);
    const client=readFileSync('src/online.ts','utf8'); const remix=readFileSync('src/Remix.tsx','utf8');
    expect(client).not.toMatch(/x-zeno-pin|pin/i); expect(remix).not.toMatch(/Indirizzo server|PIN personale|type="password"/);
    expect(client).toContain('CapacitorHttp.request'); expect(client).toContain('Filesystem.downloadFile');
    expect(client).toMatch(/Non riesco a collegarmi/);
    // Regressione 2.2.9: ENOENT cache/zeno-online/<job>-final.wav sul telefono.
    expect(client).toContain("Filesystem.mkdir({path,directory:Directory.Cache,recursive:true})");
    expect(client).toContain("await ensureCacheDir('zeno-online')");
    expect(client.indexOf("await ensureCacheDir('zeno-online')")).toBeLessThan(client.indexOf('Filesystem.downloadFile'));
    expect(client).toContain('Filesystem.stat({path:file,directory:Directory.Cache})');
    expect(client).toContain('blob.size!==info.size');
    expect(client).toContain("responseType:'blob'");
    expect(client).toContain('downloadNativeFallback');
    expect(client.slice(client.indexOf('export async function downloadOnline'))).not.toContain('last?.message');
    const files=readFileSync('src/files.ts','utf8');
    expect(files).toContain('Filesystem.mkdir({ path: dir, directory: Directory.Cache, recursive: true })');
    expect(files.indexOf('Filesystem.mkdir')).toBeLessThan(files.indexOf('Filesystem.writeFile'));
    expect(files).toContain('info.size !== f.blob.size');
    const wf=readFileSync('.github/workflows/android.yml','utf8');
    expect(wf).toContain('android.permission.INTERNET'); expect(wf).toContain('android.permission.ACCESS_NETWORK_STATE');
  });
  it('mock trasporto: crea, carica chunk binario, retry rete, stato done',async()=>{
    const calls:any[]=[];let creates=0,chunks=0;
    __setOnlineTransportForTests(async(path,init)=>{
      calls.push([path,init.method,init.blob?.size,(init.json as any)?.filename]);
      if(path==='/api/jobs'){creates++;if(creates===1)throw new Error('Failed to fetch');return{status:201,data:{jobId:'job-1',chunks:2,chunkBytes:4}}}
      if(path.includes('action=chunk'))return{status:200,data:{received:++chunks}};
      if(path.includes('action=start'))return{status:202,data:{}};
      return{status:200,data:{id:'job-1',status:'done',ratio:1,phase:'Pronta',outputs:{final:true},updatedAt:Date.now()}};
    });
    vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{},removeItem:()=>{}});
    try{
      bg.watchOnlineJob.mockClear(); bg.stopOnlineWatch.mockClear();
      bg.getOnlineWatchState.mockImplementation(async () => undefined);
      const done=await produceOnline({file:new File(['123456'],'demo.wav'),settings:{} as any,lyrics:'',keyText:'',onProgress:()=>{}});
      expect(done.jobId).toBe('job-1');expect(creates).toBe(2);
      // Watcher nativo registrato appena esiste il jobId: titolo dal file,
      // target remix, URL di stato solo interno (mai nel risultato/UI).
      expect(bg.watchOnlineJob).toHaveBeenCalledTimes(1);
      const watchArg=bg.watchOnlineJob.mock.calls[0][0];
      expect(watchArg.jobId).toBe('job-1'); expect(watchArg.title).toBe('demo');
      expect(watchArg.target).toEqual({tab:'remix'});
      expect(watchArg.statusUrl).toMatch(/\/api\/jobs\/job-1$/);
      expect(JSON.stringify(done)).not.toContain('statusUrl');
      expect(bg.stopOnlineWatch).not.toHaveBeenCalled();
      expect(calls.filter(c=>String(c[0]).includes('action=chunk')).map(c=>c[2])).toEqual([4,2]);
    }finally{__setOnlineTransportForTests(null);vi.unstubAllGlobals()}
  },15000);
});

describe('watcher nativo background: notifica sincronizzata senza aprire ZENO',()=>{
  const stubStorage=()=>vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{},removeItem:()=>{}});
  it('stato done nativo consumato da JS: scarica subito senza altro giro server',async()=>{
    bg.watchOnlineJob.mockClear(); bg.stopOnlineWatch.mockClear();
    bg.getOnlineWatchState.mockImplementation(async (jobId?:string)=>({found:true,jobId,status:'done',phase:'Traccia pronta da scaricare',ratio:1,outputs:{final:true,meta:true},notified:true,updatedAt:123}));
    const calls:any[]=[];
    __setOnlineTransportForTests(async(path,init)=>{
      calls.push([path,init.method]);
      if(path==='/api/jobs')return{status:201,data:{jobId:'job-2',chunks:1,chunkBytes:99}};
      if(path.includes('action=chunk'))return{status:200,data:{received:1}};
      if(path.includes('action=start'))return{status:202,data:{}};
      return{status:200,data:{id:'job-2',status:'running',ratio:.5,phase:'x',updatedAt:Date.now()}};
    });
    stubStorage();
    try{
      const done=await produceOnline({file:new File(['123'],'Piano piano.wav'),settings:{} as any,lyrics:'',keyText:'',onProgress:()=>{}});
      expect(done.state.status).toBe('done'); expect(done.state.outputs?.final).toBe(true);
      expect(calls.filter(c=>c[1]==='GET')).toEqual([]);
      expect(bg.watchOnlineJob.mock.calls[0][0].title).toBe('Piano piano');
    }finally{__setOnlineTransportForTests(null);vi.unstubAllGlobals();bg.getOnlineWatchState.mockImplementation(async()=>undefined)}
  },15000);
  it('errore nativo: JS lo riceve, watcher resta per dedupe/ripresa',async()=>{
    bg.stopOnlineWatch.mockClear();
    bg.getOnlineWatchState.mockImplementation(async (jobId?:string)=>({found:true,jobId,status:'error',errorKind:'server',error:'Produzione online fallita sul server',notified:true,updatedAt:124}));
    __setOnlineTransportForTests(async(path)=>{
      if(path==='/api/jobs')return{status:201,data:{jobId:'job-3',chunks:1,chunkBytes:99}};
      if(path.includes('action=chunk'))return{status:200,data:{received:1}};
      if(path.includes('action=start'))return{status:202,data:{}};
      return{status:200,data:{id:'job-3',status:'running',ratio:.5,phase:'x',updatedAt:Date.now()}};
    });
    stubStorage();
    try{
      await expect(produceOnline({file:new File(['123'],'demo.wav'),settings:{} as any,lyrics:'',keyText:'',onProgress:()=>{}}))
        .rejects.toThrow('Produzione online fallita sul server');
      expect(bg.stopOnlineWatch).not.toHaveBeenCalled();
    }finally{__setOnlineTransportForTests(null);vi.unstubAllGlobals();bg.getOnlineWatchState.mockImplementation(async()=>undefined)}
  },15000);
  it('annulla esplicito rimuove il watcher nativo',async()=>{
    bg.stopOnlineWatch.mockClear();
    bg.getOnlineWatchState.mockImplementation(async()=>undefined);
    const ctrl=new AbortController();
    __setOnlineTransportForTests(async(path)=>{
      if(path==='/api/jobs')return{status:201,data:{jobId:'job-4',chunks:1,chunkBytes:99}};
      ctrl.abort(); throw new Error('Failed to fetch');
    });
    stubStorage();
    try{
      await expect(produceOnline({file:new File(['123'],'demo.wav'),settings:{} as any,lyrics:'',keyText:'',signal:ctrl.signal,onProgress:()=>{}}))
        .rejects.toMatchObject({name:'AbortError'});
      expect(bg.stopOnlineWatch).toHaveBeenCalledWith('job-4');
    }finally{__setOnlineTransportForTests(null);vi.unstubAllGlobals()}
  },15000);
  it('statico: polling nativo persistito, dedupe una sola volta, permessi workflow',()=>{
    const svc=readFileSync('native/android/app/src/main/java/app/sedici/rap/ZenoBackgroundService.java','utf8');
    const plugin=readFileSync('native/android/app/src/main/java/app/sedici/rap/ZenoBackgroundPlugin.java','utf8');
    const background=readFileSync('src/background.ts','utf8');
    const client=readFileSync('src/online.ts','utf8');
    const remix=readFileSync('src/Remix.tsx','utf8');
    const wf=readFileSync('.github/workflows/android.yml','utf8');
    // Thread nativo fuori dalla WebView, ~5s, backoff rete, JSON robusto.
    for(const marker of ['zeno-online-watch','SharedPreferences','.commit()','START_STICKY','POLL_MS = 5000','MAX_BACKOFF_MS','HttpURLConnection','new JSONObject(body.replace','ACTION_WATCH','loadWatcher','registerWatcher','clearWatcher','claimTerminalNotification','CLAIM_SUPPRESS','finishTerminal','Traccia pronta','onTimeout','intent == null','Caricamento in pausa'])
      expect(svc).toContain(marker);
    // Claim prima di notificare: done/errore una sola volta anche dopo kill.
    expect(svc.indexOf('w.notified = true')).toBeLessThan(svc.indexOf('showTerminalNotification(w)'));
    for(const marker of ['watchOnlineJob','stopOnlineWatch','onlineWatchState','claimOnlineNotification','emitOnlineWatch','ACTION_WATCH'])
      expect(plugin).toContain(marker);
    expect(plugin).not.toContain('edit().clear()');
    for(const marker of ['watchOnlineJob','stopOnlineWatch','getOnlineWatchState','consumeOnlineWatchState','trackTitle'])
      expect(background).toContain(marker);
    expect(client).toContain('registerWatcher(jobId)');
    expect(client).toContain('getOnlineWatchState(jobId)');
    expect(client).toContain('stopOnlineWatch(seenJobId)');
    expect(remix).not.toContain('statusUrl');
    for(const marker of ['POST_NOTIFICATIONS','FOREGROUND_SERVICE_DATA_SYNC','WAKE_LOCK','foregroundServiceType','watchOnlineJob','zeno-online-watch'])
      expect(wf).toContain(marker);
  });
});

describe('Blob 2.4.0: ack download, FLAC, scadenza 2 ore',()=>{
  it('ack: POST action=ack-download, retry breve, mai eccezione',async()=>{
    const calls:string[]=[];let n=0;
    __setOnlineTransportForTests(async(path)=>{calls.push(path);n++;
      if(n===1)throw new Error('Failed to fetch');
      return{status:200,data:{ok:true,deleted:7}}});
    try{expect(await ackOnlineDownload('job-9')).toBe(true);
      expect(calls).toEqual(['/api/jobs/job-9?action=ack-download','/api/jobs/job-9?action=ack-download']);
    }finally{__setOnlineTransportForTests(null)}
    __setOnlineTransportForTests(async()=>({status:500,data:{error:'x'}}));
    try{expect(await ackOnlineDownload('job-9')).toBe(false)}finally{__setOnlineTransportForTests(null)}
  },15000);
  it('statico: meta prima con formats, ack dopo decode/salvataggio, 2 ore',()=>{
    const client=readFileSync('src/online.ts','utf8');const remix=readFileSync('src/Remix.tsx','utf8');
    expect(client).toContain('action=ack-download');expect(client).toContain('audio/flac');
    expect(client).toContain('per 2 ore');expect(client).not.toContain('24 ore');
    expect(remix).toContain('scadenza automatica di 2 ore');expect(remix).not.toContain('24 ore');
    expect(remix.indexOf("downloadOnline(done.jobId, 'meta'")).toBeLessThan(remix.indexOf('downloadManyOnline(done.jobId, kinds'));
    expect(remix).toContain('meta.formats');expect(remix).toContain('stemsAvailable');
    // Ack solo dopo decode e salvataggio locale, mai al singolo download.
    expect(remix.indexOf('ackOnlineDownload(done.jobId)')).toBeGreaterThan(remix.indexOf('await db.putIn'));
    expect(remix.indexOf('ackOnlineDownload(done.jobId)')).toBeGreaterThan(remix.indexOf('decode(blobs.final)'));
  });
});
