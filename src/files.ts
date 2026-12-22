import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const safeName = (s: string) => (s || 'sedici').replace(/[^\wàèéìòù -]+/gi, '').trim().replace(/\s+/g, '-') || 'sedici';
const blobToBase64 = (blob: Blob) => new Promise<string>((ok, ko) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] ?? '');
  r.onerror = () => ko(r.error);
  r.readAsDataURL(blob);
});
export async function deliverFiles(files: { name: string; blob: Blob }[]) {
  if (!files.length) throw new Error('Nessun file da consegnare.');
  const safeFiles = files.map(f => ({
    ...f,
    name: (f.name.split(/[\\/]/).pop() || 'sedici').replace(/[\u0000-\u001f]/g, '').trim() || 'sedici',
  }));
  if (Capacitor.isNativePlatform()) {
    const uris: string[] = [];
    for (const f of safeFiles) {
      const written = await Filesystem.writeFile({ path: f.name, data: await blobToBase64(f.blob), directory: Directory.Cache });
      uris.push(written.uri);
    }
    try {
      await Share.share({ title: safeFiles[0]?.name ?? 'Sedici', files: uris });
    } catch (e) {
      // Annullare il foglio di condivisione non è un errore dell'app.
      if (/cancel|annull/i.test(String((e as Error)?.message ?? e))) return;
      throw e;
    }
    return;
  }
  for (const f of safeFiles) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob); a.download = f.name; a.click();
    await new Promise(r => setTimeout(r, 250));
    URL.revokeObjectURL(a.href);
  }
}
export const deliverFile = (name: string, blob: Blob) => deliverFiles([{ name, blob }]);
