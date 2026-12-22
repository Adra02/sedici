# Branding ZENO NOIR — finale

Nome visibile: **ZENO**. Icona scelta da Alessandro: **1 NOIR**
(Z geometrica argento su nero/grafite, onda vocale lime/verde).

Source finale: `branding/zeno-icon-noir.svg` e
`branding/zeno-icon-noir.png` 1024×1024, copiati anche in
`assets/zeno-icon-noir.svg`. La prima icona blu/viola/magenta è stata
respinta e non va usata.

## Asset applicati

- `assets/icon-only.png` 1024×1024 — fallback, copia fedele della source;
- `assets/icon-foreground.png` 1024×1024 — adaptive icon foreground
  trasparente in safe zone, stessa geometria/gradienti NOIR;
- `assets/icon-background.png` 1024×1024 — adaptive icon background
  nero/grafite;
- `assets/splash.png` / `splash-dark.png` 2732×2732 — fondo nero,
  marchio NOIR, wordmark ZENO argento e onda lime;
- gemelli `.png.b64` per il workflow GitHub;
- logo/header UI e favicon con la stessa geometria SVG NOIR.

## Palette obbligatoria tutta l’app

- Fondi: nero `#07080a`, grafite `#111318` / `#17181c`;
- superfici scure neutre, bordi bianchi trasparenti;
- testo: bianco `#f4f5f7`, argento `#d7dae0`, grigio `#a7adb8`;
- accento lime `#b7ff2e` → verde `#42ff9e` solo per azioni principali,
  stati attivi, playhead/waveform selezionata, slider/badge attivi e
  dettagli logo;
- tracce/clip: argento/grigi/lime; colori vecchi dei progetti Sedici
  vengono rimappati alla palette NOIR in normalizzazione;
- semantici sobri: avviso ambra spento `#e6c15c`/`#f0d48a`, errore
  `#ff7a7a`, registrazione rosso scuro `#b91c1c`/`#7f1d1d`;
- vietati viola/blu/magenta/ciano della vecchia Sedici.

Contrasti principali verificati: testo/fondo 18,37:1, grigio/fondo
8,88:1, lime/fondo 16,56:1, nero su lime 16,26:1, nero su argento
14,04:1, avviso/fondo 13,82:1, errore/fondo 7,93:1.

## Compatibilità da non rompere

- package Android `app.sedici.rap`;
- database IndexedDB `sedici` v4;
- formati interni `sedici-backup`, `sedici-voice-training`;
- import legacy `.sedici.json`; nuovi export `.zeno.json`/slug zeno;
- plugin nativi `SediciAlignment` / `SediciSeparation`;
- release visibile `ZENO 2.2.0`, tag `v2.2.0`, APK `zeno.apk`.
