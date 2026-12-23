import { Capacitor } from '@capacitor/core';
import { APP_NAME, APP_SLUG } from './branding';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const safeName = (s: string) => (s || APP_SLUG).replace(/[^\wàèéìòù -]+/gi, '').trim().replace(/\s+/g, '-') || APP_SLUG;
const blobToBase64 = (blob: Blob) => new Promise<string>((ok, ko) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] ?? '');
  r.onerror = () => ko(r.error);
  r.readAsDataURL(blob);
});
export async function deliverFiles(files: { name: string; blob: Blob }[]): Promise<'shared'|'cancelled'|'downloaded'> {
  if (!files.length) throw new Error('Nessun file da consegnare.');
  const safeFiles = files.map(f => ({
    ...f,
    name: (f.name.split(/[\\/]/).pop() || APP_SLUG).replace(/[\u0000-\u001f]/g, '').trim() || APP_SLUG,
  }));
  if (Capacitor.isNativePlatform()) {
    const uris: string[] = []; const stamp = `${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
    const dir = `zeno-export/${stamp}`;
    // Crea prima la cartella: recursive:true da solo non basta su alcuni Android.
    try { await Filesystem.mkdir({ path: dir, directory: Directory.Cache, recursive: true }); }
    catch {
      const info = await Filesystem.stat({ path: dir, directory: Directory.Cache }).catch(() => null);
      if (info?.type !== 'directory') throw new Error('Non riesco a preparare il file da condividere. Riprova.');
    }
    for (const [i,f] of safeFiles.entries()) {
      const path = `${dir}/${i}-${f.name}`; const data = await blobToBase64(f.blob);
      let uri = '';
      for (let attempt = 0; attempt < 3 && !uri; attempt++) {
        try {
          const written = await Filesystem.writeFile({ path, data, directory: Directory.Cache, recursive: true });
          const info = await Filesystem.stat({ path, directory: Directory.Cache });
          if (info.type !== 'file' || info.size !== f.blob.size) throw new Error('File incompleto');
          uri = written.uri;
        } catch {
          if (attempt === 2) throw new Error('Non riesco a preparare il file da condividere. Riprova.');
          await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
        }
      }
      uris.push(uri);
    }
    try {
      await Share.share({ title: safeFiles[0]?.name ?? APP_NAME, files: uris });
    } catch (e) {
      // Annullare il foglio di condivisione non è un errore dell'app.
      if (/cancel|annull/i.test(String((e as Error)?.message ?? e))) return 'cancelled';
      throw new Error('Non riesco a condividere il file. Riprova.');
    }
    return 'shared';
  }
  for (const f of safeFiles) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob); a.download = f.name; a.click();
    await new Promise(r => setTimeout(r, 250));
    URL.revokeObjectURL(a.href);
  }
  return 'downloaded';
}
export const deliverFile = (name: string, blob: Blob) => deliverFiles([{ name, blob }]);
