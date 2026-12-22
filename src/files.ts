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
    for (const [i,f] of safeFiles.entries()) {
      const written = await Filesystem.writeFile({ path: `zeno-export/${stamp}/${i}-${f.name}`, data: await blobToBase64(f.blob), directory: Directory.Cache, recursive: true });
      uris.push(written.uri);
    }
    try {
      await Share.share({ title: safeFiles[0]?.name ?? APP_NAME, files: uris });
    } catch (e) {
      // Annullare il foglio di condivisione non è un errore dell'app.
      if (/cancel|annull/i.test(String((e as Error)?.message ?? e))) return 'cancelled';
      throw e;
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
