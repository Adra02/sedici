import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regressione UI home ZENO 2.5 (stringhe, come audit.test.ts):
// visibile solo Blocco note+rimario, Registra ora, Demo già fatta,
// editor/plugin. Niente tab Beat/Progetti/Strumenti separati.
const app = readFileSync('src/App.tsx', 'utf8');
const css = readFileSync('src/style.css', 'utf8');
const studio = readFileSync('src/Studio.tsx', 'utf8');
const remix = readFileSync('src/Remix.tsx', 'utf8');

describe('home 2.5: tre scelte grandi, nient’altro visibile', () => {
  it('tre scelte grandi in ordine: Blocco note+rimario, Registra ora, Demo già fatta', () => {
    const choices = app.indexOf('className="home-choices"');
    const blocco = app.indexOf("'Blocco note + rimario'");
    const registra = app.indexOf("'Registra ora'");
    const demo = app.indexOf('<strong>Demo già fatta</strong>');
    expect(choices).toBeGreaterThan(-1);
    expect(blocco).toBeGreaterThan(choices);
    expect(registra).toBeGreaterThan(blocco);
    expect(demo).toBeGreaterThan(registra);
    expect(css).toContain('.home-choices{grid-template-columns:minmax(0,1fr)}');
    expect(css).toContain('grid-template-columns:repeat(3,minmax(0,1fr))');
    expect(css).toContain('.home-choice{min-height:118px}');
  });

  it('niente tab/sezioni Beat, Progetti, Strumenti o Demo pronta visibili', () => {
    for (const gone of [
      'home-tabs', '> Beat</button>', '> Progetti</button>', '> Demo pronta</button>',
      'demo-home', 'Vai a Demo pronta', '+ Carica i tuoi beat', 'Cerca beat…',
      'Cerca progetto…', 'Nuovo progetto su questo beat', 'Continua da dove eri',
      'Backup automatici locali', 'Importa backup',
      'Attiva in background · stato sempre salvato',
    ]) expect(app).not.toContain(gone);
    expect(studio).not.toContain("'Strumenti'");
    expect(studio).not.toContain("['beat', '♪', 'Beat']");
    expect(app).toContain("else if (target.tab === 'beat' || target.tab === 'progetti') { setOpen(undefined); setPickerMode(undefined); setTab('beat'); }");
    // Infrastruttura invisibile resta: libreria, backup, duplicazione.
    for (const infra of ['async function upload(', 'async function importBackupFile',
      'async function duplicate(', 'makeAutoBackups', "db.all<Beat>('beats')"])
      expect(app).toContain(infra);
  });

  it('beat picker e progetti recenti solo dentro Blocco note/Registra', () => {
    const picker = app.indexOf('className="entry-picker"');
    const recenti = app.indexOf('<h3>Progetti recenti</h3>');
    const scegliBeat = app.indexOf('<h3>Scegli il beat</h3>');
    expect(picker).toBeGreaterThan(-1);
    expect(recenti).toBeGreaterThan(picker);
    expect(scegliBeat).toBeGreaterThan(recenti);
    // Una sola occorrenza visibile ciascuno: niente liste in home.
    expect(app.split('Progetti recenti').length - 1).toBe(1);
    expect(app.split('Scegli il beat').length - 1).toBe(1);
    expect(app).toContain("aria-label={pickerMode === 'registra' ? 'Registra ora' : 'Blocco note + rimario'}");
    expect(app).toContain('onClick={() => setPickerMode(mode)}');
    expect(app).toContain('Apri in Registra');
    expect(app).toContain('Apri nel Blocco note');
    expect(app).toContain('onClick={() => openOnBeat(b, pickerMode).catch(fail)}');
    expect(app).toContain('Apri progetto · ${existing.title}');
    expect(app).toContain("'Nuovo progetto'");
  });

  it('senza beat: Blocco note e Registra ora caricano il beat e aprono lì', () => {
    expect(app).toContain('Carica un beat e scrivi con il rimario');
    expect(app).toContain('Carica un beat e parti subito in Registra');
    expect(app).toContain('Scrivi sul beat, rime sempre a portata');
    expect(app).toContain('Scegli un beat e parti subito in Registra');
    expect(app).toContain('uploadAndOpen(e.target.files, mode).catch(fail)');
    expect(app).toContain('uploadAndOpen(e.target.files, pickerMode).catch(fail)');
    expect(app).toContain('if (fresh) await openOnBeat(fresh, mode);');
    expect(app).toContain('ids:string[]');
    expect(app).toContain('return {added,duplicates,failed,ids};');
    // Crea/apri atterra nella sezione scelta (sessione letta al mount).
    expect(app).toContain("patchStudioSession(p.id, { tab: mode, scrollY: 0 })");
    expect(app).toContain('if (openTab) patchStudioSession(p.id, { tab: openTab, scrollY: 0 });');
    expect(app).toContain('else { setPickerMode(undefined); await create(b, mode); }');
  });

  it('Demo già fatta va alla tab remix con separazione automatica, con ritorno Home', () => {
    expect(app).toContain('Separazione automatica voce/beat, pulizia, mix e master');
    expect(app).toContain("onClick={() => { setPickerMode(undefined); setTab('remix'); }}");
    expect(app).toContain("tab !== 'remix'");
    expect(app).toContain('← Home');
    expect(remix).toContain('separazione e produzione sono automatiche');
    expect(remix).toContain('Produci tutto automaticamente');
  });

  it('nel progetto visibile solo Blocco note+rimario, Registra, editor/plugin', () => {
    expect(studio).toContain("type Tab = 'scrivi' | 'registra' | 'editor';");
    expect(studio).toContain("['scrivi', '✎', 'Blocco note']");
    expect(studio).toContain("['registra', '●', 'Registra']");
    expect(studio).toContain("['editor', '◆', 'Editor']");
    expect(studio).toContain('Blocco note + rimario');
    expect(studio).toContain('Blocco note intelligente');
    expect(studio).toContain('{rimarioPanel}');
    expect(studio).toContain('Rimario offline');
    expect(studio).toContain('Editor · plugin');
    expect(studio).toContain('Editor e plugin');
    expect(studio).toContain('{studioPanel}');
  });
});
