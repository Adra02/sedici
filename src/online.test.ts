import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { __setOnlineTransportForTests, onlineConfigured, produceOnline } from './online';
describe('produzione online ZENO',()=>{
  it('server nascosto, niente PIN/password/token nell app, HTTP nativo',()=>{
    expect(onlineConfigured()).toBe(true);
    const client=readFileSync('src/online.ts','utf8'); const remix=readFileSync('src/Remix.tsx','utf8');
    expect(client).not.toMatch(/x-zeno-pin|pin/i); expect(remix).not.toMatch(/Indirizzo server|PIN personale|type="password"/);
    expect(client).toContain('CapacitorHttp.request'); expect(client).toContain('Filesystem.downloadFile');
    expect(client).toMatch(/Non riesco a collegarmi/);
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
      const done=await produceOnline({file:new File(['123456'],'demo.wav'),settings:{} as any,lyrics:'',keyText:'',onProgress:()=>{}});
      expect(done.jobId).toBe('job-1');expect(creates).toBe(2);
      expect(calls.filter(c=>String(c[0]).includes('action=chunk')).map(c=>c[2])).toEqual([4,2]);
    }finally{__setOnlineTransportForTests(null);vi.unstubAllGlobals()}
  },15000);
});
