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
  if (Capacitor.isNativePlatform()) {
    const uris: string[] = [];
    for (const f of files) {
      const written = await Filesystem.writeFile({ path: f.name, data: await blobToBase64(f.blob), directory: Directory.Cache });
      uris.push(written.uri);
    }
    await Share.share({ title: files[0]?.name ?? 'Sedici', files: uris });
    return;
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob); a.download = f.name; a.click();
    await new Promise(r => setTimeout(r, 250));
    URL.revokeObjectURL(a.href);
  }
}
export const deliverFile = (name: string, blob: Blob) => deliverFiles([{ name, blob }]);
