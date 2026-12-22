import {
  ProductionPreset, ProductionSettings, SporcheAmount,
  normalizeProductionSettings, productionPresetSettings,
} from './core';

const PRESETS: [ProductionPreset, string, string][] = [
  ['tutto', 'Tutto professionale', 'Consigliato: fa tutto'],
  ['naturale', 'Naturale', 'Voce più vera e leggera'],
  ['trap', 'Trap forte', 'Doppie e sporche più presenti'],
  ['solo-mix-master', 'Solo mix e master', 'Niente voci nuove create'],
  ['personalizzato', 'Personalizzato', 'Scelgo io ogni spunta'],
];

export function productionSummary(
  s: ProductionSettings,
  autotune: boolean,
  options: { context?: 'demo' | 'studio'; separateAvailable?: boolean } = {},
) {
  const context = options.context ?? 'demo';
  const separationBlocked = context === 'demo' && (!s.separate || options.separateAvailable === false);
  if (separationBlocked) {
    return [
      !s.separate
        ? 'non separa: demo originale intatta'
        : 'separazione non disponibile in anteprima web',
      'niente Auto-Tune sul beat',
      'niente doppie, sporche o armonie create',
      s.master ? 'master professionale sulla demo' : '',
      s.finalCheck ? 'controllo finale' : '',
    ].filter(Boolean).join(' · ');
  }
  return [
    context === 'demo' ? 'separa voce e beat' : '',
    s.clean ? 'pulisce la voce' : '',
    autotune ? 'Auto-Tune solo sulla voce' : 'senza Auto-Tune',
    s.doubles ? 'doppia voce' : '',
    s.sporche ? `sporche ${s.sporcheAmount}` : '',
    s.harmonies ? 'armonie/cori' : '',
    s.adlibEnhance ? 'adlib valorizzati' : '',
    s.voiceEffects ? 'effetti voce' : '',
    s.delay ? 'delay a tempo' : '',
    s.reverb ? 'riverbero' : '',
    s.balanceDucking ? 'voce sopra il beat' : '',
    s.mix ? 'mix professionale' : '',
    s.master ? 'master professionale' : 'senza master, solo limiter anti-clipping se serve',
    s.finalCheck ? 'controllo finale' : '',
  ].filter(Boolean).join(' · ');
}

function Choice({ checked, disabled, title, hint, onChange }: {
  checked: boolean; disabled?: boolean; title: string; hint: string;
  onChange: (checked: boolean) => void;
}) {
  return <label className={`${checked ? 'choice on' : 'choice'}${disabled ? ' disabled' : ''}`}>
    <input type="checkbox" checked={checked} disabled={disabled}
      onChange={e => onChange(e.target.checked)} />
    <span><strong>{title}</strong><small>{hint}</small></span>
  </label>;
}

export default function ProductionChoices({
  value, onChange, autotune, onAutotuneChange,
  showSeparate = true, showResult = true, disabled = false,
  context = showSeparate ? 'demo' : 'studio', separateAvailable = true,
}: {
  value: ProductionSettings;
  onChange: (next: ProductionSettings) => void;
  autotune: boolean;
  onAutotuneChange?: (next: boolean) => void;
  showSeparate?: boolean;
  showResult?: boolean;
  disabled?: boolean;
  context?: 'demo' | 'studio';
  separateAvailable?: boolean;
}) {
  const s = normalizeProductionSettings(value, true);
  const set = (patch: Partial<ProductionSettings>) =>
    onChange({ ...s, ...patch, preset: 'personalizzato' });
  const choice = (keyName: keyof ProductionSettings, title: string, hint: string, choiceDisabled = false) =>
    <Choice key={keyName} checked={Boolean(s[keyName])} disabled={disabled || choiceDisabled}
      title={title} hint={hint}
      onChange={checked => set({ [keyName]: checked } as Partial<ProductionSettings>)} />;
  const separationOff = context === 'demo' && !s.separate;
  const separationUnavailable = context === 'demo' && !separateAvailable;
  const voiceOnlyDisabled = separationOff || separationUnavailable;
  const voiceHint = (hint: string) => separationUnavailable
    ? 'Serve l’app Android: in anteprima web non invio la demo online.'
    : separationOff
      ? 'Non disponibile senza separazione: non applico questo al beat.'
      : hint;
  const currentPresetSettings = s.preset === 'personalizzato'
    ? null : productionPresetSettings(s.preset);
  const manuallyChanged = !currentPresetSettings
    || JSON.stringify({ ...s, preset: 'personalizzato' })
      !== JSON.stringify({ ...currentPresetSettings, preset: 'personalizzato' });

  return <section className="production-choices" aria-label="Cosa vuoi che faccia ZENO">
    <p className="eyebrow">Scegli tu</p>
    <h3>Cosa vuoi che faccia?</h3>
    <p className="hint">Tocca un modo rapido oppure cambia le spunte. Se cambi una spunta diventa Personalizzato: non perdo le tue scelte.</p>
    {separationUnavailable && <p className="alert" role="alert">
      In anteprima web separazione, Auto-Tune sulla voce, doppie, sporche e armonie funzionano nell’app Android, offline sul telefono. Qui puoi spegnere “Separa voce e beat” e provare master e controllo finale sulla demo originale.
    </p>}
    {separationOff && !separationUnavailable && <p className="honest-note" role="status">
      Separazione spenta: applico solo master e controllo finale alla demo originale. Non metto Auto-Tune sul beat e non creo doppie, sporche o armonie.
    </p>}
    <div className="preset-grid" role="group" aria-label="Modi rapidi">
      {PRESETS.map(([preset, label, hint]) => <button key={preset} type="button"
        disabled={disabled} aria-pressed={s.preset === preset}
        className={s.preset === preset ? 'on' : ''}
        onClick={() => {
          if (preset === s.preset && !manuallyChanged) return;
          if (preset === 'personalizzato') { onChange({ ...s, preset }); return; }
          if (manuallyChanged && !confirm(`Usare “${label}”? Sostituisce le spunte e le quantità modificate a mano.`)) return;
          onChange(productionPresetSettings(preset));
        }}><strong>{label}</strong><small>{hint}</small></button>)}
    </div>
    <div className="choice-grid">
      {showSeparate && choice('separate', 'Separa voce e beat',
        separationUnavailable
          ? 'Disponibile nell’app Android, offline e senza inviare la demo online.'
          : 'Divide la demo in voce e base, sul telefono e senza internet.',
        false)}
      {choice('clean', 'Pulisci la voce',
        voiceHint('Toglie rumore, respiri forti, artefatti e sibilanti dure.'), voiceOnlyDisabled)}
      <label className={`${autotune ? 'choice on' : 'choice'}${disabled || voiceOnlyDisabled || !onAutotuneChange ? ' disabled' : ''}`}>
        <input type="checkbox" checked={autotune}
          disabled={disabled || voiceOnlyDisabled || !onAutotuneChange}
          onChange={e => onAutotuneChange?.(e.target.checked)} />
        <span><strong>Auto-Tune nota per nota</strong>
          <small>{voiceOnlyDisabled
            ? voiceHint('')
            : autotune
              ? 'Acceso solo sulla voce. Dove, intensità, velocità e tonalità li scegli nei controlli sotto.'
              : 'Spento: la voce non viene intonata. Puoi accenderlo qui.'}</small></span>
      </label>
      {choice('doubles', 'Crea doppia voce',
        voiceHint(context === 'studio'
          ? 'Due copie della tua voce a sinistra e destra. Se non esiste già la traccia, la creo nel render e negli stem.'
          : 'Due copie della tua voce a sinistra e destra, più forti nel ritornello.'), voiceOnlyDisabled)}
      {s.doubles && !voiceOnlyDisabled && <div className="settings-grid">
        <label>Quantità doppie {Math.round(s.doublesAmount * 100)}%<input type="range" min="0" max="1" step="0.01" disabled={disabled} value={s.doublesAmount} onChange={e => set({ doublesAmount: +e.target.value })} /></label>
        <label>Larghezza {Math.round(s.doublesWidth * 100)}%<input type="range" min="0" max="1" step="0.01" disabled={disabled} value={s.doublesWidth} onChange={e => set({ doublesWidth: +e.target.value })} /></label>
      </div>}
      {choice('sporche', 'Crea le sporche',
        voiceHint('Se è attiva, ZENO le crea sempre dai finali reali della tua voce. Se non ci riesce si ferma e te lo dice.'), voiceOnlyDisabled)}
      {s.sporche && !voiceOnlyDisabled && <label>Quante sporche
        <select value={s.sporcheAmount} disabled={disabled} onChange={e => set({ sporcheAmount: e.target.value as SporcheAmount })}>
          <option value="poche">Poche</option><option value="normali">Normali</option><option value="tante">Tante</option>
        </select></label>}
      {choice('harmonies', 'Crea armonie / cori',
        voiceHint(context === 'studio'
          ? 'Voci in tonalità sopra la tua. Se non esiste già la traccia, la creo nel render e negli stem.'
          : 'Voci in tonalità sopra la tua, create dalla tua voce separata.'), voiceOnlyDisabled)}
      {s.harmonies && !voiceOnlyDisabled && <label>Quantità armonie {Math.round(s.harmoniesAmount * 100)}%
        <input type="range" min="0" max="1" step="0.01" disabled={disabled} value={s.harmoniesAmount} onChange={e => set({ harmoniesAmount: +e.target.value })} /></label>}
      {choice('adlibEnhance', 'Valorizza adlib esistenti',
        voiceHint('Rende più chiari e larghi gli adlib già presenti, senza inventare parole. Funziona anche se gli effetti voce generali sono spenti.'), voiceOnlyDisabled)}
      {choice('voiceEffects', 'Effetti voce professionali',
        voiceHint('Presenza, corpo, compressione e saturazione leggera.'), voiceOnlyDisabled)}
      {choice('delay', 'Delay a tempo', voiceHint('Eco musicale agganciata ai BPM del beat.'), voiceOnlyDisabled)}
      {choice('reverb', 'Riverbero', voiceHint('Spazio intorno alla voce, senza coprirla.'), voiceOnlyDisabled)}
      {choice('balanceDucking', 'Bilancia voce e beat',
        voiceHint('La voce resta davanti: il beat si abbassa appena quando canti.'), voiceOnlyDisabled)}
      {choice('mix', 'Mix professionale',
        voiceOnlyDisabled
          ? 'Senza separazione non cambio il mix interno della demo.'
          : 'Volumi, panoramica, larghezza ed effetti di tutte le tracce insieme.',
        voiceOnlyDisabled)}
      {choice('master', 'Master professionale', 'Volume finale pronto per ascoltare e condividere, senza distorsione. Se lo spegni resta solo un limiter anti-clipping quando serve.')}
      {choice('finalCheck', 'Controllo finale prima di esportare', 'Controlla volume, picchi, clipping, silenzio e voce coperta dal beat.')}
    </div>
    {showResult && <><h4>Cosa vuoi alla fine</h4><div className="choice-grid">
      {choice('exportWav', 'Traccia completa WAV', 'Qualità massima, file più grande.')}
      {choice('exportMp3', 'Traccia completa MP3', 'File leggero da condividere.')}
      {choice('exportStems', 'Tracce separate', voiceOnlyDisabled
        ? 'Senza separazione esporto solo la demo originale come traccia unica.'
        : 'Beat, voce, doppie, sporche e armonie come file separati.')}
      {choice('saveProject', 'Salva anche progetto modificabile', 'Lo salvo in background senza aprire una nuova schermata: prima ascolti A/B ed esporti, poi lo apri quando vuoi.')}
    </div></>}
    <div className="summary-box" role="status"><strong>Riepilogo:</strong>
      <p>{productionSummary(s, autotune, { context, separateAvailable })}</p></div>
  </section>;
}
