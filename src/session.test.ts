import { describe, expect, it } from 'vitest';
import { jobProgress, loadSession, normalizeSession, saveSession, shouldResumeJob, type ProductionJob } from './session';
import { readFileSync } from 'node:fs';

const fakeStorage = () => { const m = new Map<string,string>(); return { getItem:(k:string)=>m.get(k)??null, setItem:(k:string,v:string)=>{m.set(k,v)}, map:m }; };
describe('sessione ZENO: rientro esatto dopo cambio app/processo ucciso', () => {
  it('round-trip schermata progetto testo cursore player loop scelte plugin job', () => {
    const storage = fakeStorage();
    const session = normalizeSession({ app:{tab:'remix',openProjectId:'p1',beatQuery:'drill',folder:'Trap',onlyFav:true,projectQuery:'come',scrollY:812},
      studio:{p1:{tab:'strumenti',tool:'studio',cursorLine:9,selectionStart:120,selectionEnd:124,playhead:42.5,loop:{start:40,end:48,label:'Ritornello'},selectedTrack:'t1',abMode:'grezzo'}},
      remix:{lyrics:'[Ritornello]\nbarra',settings:{preset:'trap',production:{sporche:true}},job:{id:'j1',kind:'demo',title:'Come',status:'in-corso',phase:'Separazione',ratio:.4,startedAt:1,updatedAt:2}} });
    saveSession(session, storage as any);
    const restored = loadSession(storage as any);
    expect(restored.app).toMatchObject({tab:'remix',openProjectId:'p1',scrollY:812});
    expect(restored.studio.p1).toMatchObject({tool:'studio',selectionStart:120,playhead:42.5,abMode:'grezzo'});
    expect(restored.remix.job?.status).toBe('in-corso');
  });
  it('copia backup se snapshot principale corrotto', () => {
    const storage = fakeStorage(); const good = normalizeSession({app:{tab:'progetti'}});
    saveSession(good, storage as any); saveSession({...good,app:{...good.app,tab:'remix'}}, storage as any);
    storage.map.set('zeno-session-v1','{rotto');
    expect(loadSession(storage as any).app.tab).toBe('progetti');
  });
  it('job kill simulato in ogni fase: riprende, progresso monotono, pronta no duplicati', () => {
    for (const ratio of [0,.2,.55,.88,.94,.99]) {
      const job: ProductionJob = {id:'j',kind:'demo',title:'Come',status:'in-corso',phase:'x',ratio,startedAt:1,updatedAt:1};
      expect(shouldResumeJob(job)).toBe(true);
      expect(jobProgress(job,'y',ratio-.1).ratio).toBe(ratio);
    }
    expect(shouldResumeJob({id:'j',kind:'demo',title:'Come',status:'pronta',phase:'ok',ratio:1,startedAt:1,updatedAt:1})).toBe(false);
  });
  it('Android: foreground service, notifica pronta, configChanges e permessi nel workflow', () => {
    const wf = readFileSync('.github/workflows/android.yml','utf8');
    const svc = readFileSync('native/android/app/src/main/java/app/sedici/rap/ZenoBackgroundService.java','utf8');
    const plugin = readFileSync('native/android/app/src/main/java/app/sedici/rap/ZenoBackgroundPlugin.java','utf8');
    for (const marker of ['INTERNET','ACCESS_NETWORK_STATE','POST_NOTIFICATIONS','FOREGROUND_SERVICE_DATA_SYNC','FOREGROUND_SERVICE_MICROPHONE','WAKE_LOCK','singleTask','configChanges','ZenoBackgroundService','versionCode 13','v2.2.7']) expect(wf).toContain(marker);
    expect(svc).toContain('startForeground'); expect(svc).toContain('PARTIAL_WAKE_LOCK'); expect(svc).toContain('Annulla');
    expect(plugin).toContain('requestNotificationPermission'); expect(plugin).toContain('consumeNotificationTarget');
    const remix = readFileSync('src/Remix.tsx','utf8');
    expect(remix).toContain('notifyTrackReady'); expect(remix).toContain('demo-current'); expect(remix).toContain('shouldResumeJob');
    const studio = readFileSync('src/Studio.tsx','utf8');
    expect(studio).toContain('partial-take:'); expect(studio).toContain('notifyTrackReady');
  });
});
