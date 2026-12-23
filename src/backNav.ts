// Stack unico tasto Indietro (Android + pulsanti UI).
// Ogni sheet/pannello/schermata registra un handler: l'ultimo registrato
// (il più interno) viene eseguito per primo. Handler che ritorna true =
// indietro gestito (chiusa sheet/pannello); false = passa al livello sotto.
type BackHandler = () => boolean;
const stack: { id: number; handler: BackHandler }[] = [];
let seq = 0;
export function registerBack(handler: BackHandler): () => void {
  const id = ++seq;
  stack.push({ id, handler });
  return () => {
    const i = stack.findIndex(x => x.id === id);
    if (i >= 0) stack.splice(i, 1);
  };
}
export function handleBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    try { if (stack[i].handler()) return true; } catch { /* continua sotto */ }
  }
  return false;
}
export const backStackDepth = () => stack.length;
