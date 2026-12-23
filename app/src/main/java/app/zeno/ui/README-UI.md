# ZENO — UI Jetpack Compose nativa

UI in `app/src/main/java/app/zeno/ui/`, design Voloco: nero piatto, bianco,
blu waveform (`#3B82F6`), rosso record (`#FF2D2D`). Niente DSP, niente rete,
niente disco nella UI: parla solo con le interfacce `app.zeno.audio` e
`app.zeno.data` descritte sotto.

## Schermate

- **Home** (`HomeScreen.kt`): 3 scelte grandi — *Blocco note + rimario*,
  *Registra ora*, *Demo già fatta* (apre il selettore file audio). In più:
  banner aggiornamento (se `UpdateChecker` ne trova uno), stato Online/Offline,
  versione.
- **Blocco note** (`NotesScreen.kt`): testo libero esatto a tutto schermo,
  salvataggio automatico a ogni modifica, barra rimario che segue l'ultima
  parola scritta (o una parola cercata a mano); toccando una rima la aggiunge
  al testo.
- **Editor** (`EditorScreen.kt`): timeline grande con playhead centrale fisso
  (la timeline scorre sotto, trascina per cercare, tocca il righello per
  saltare, zoom −/+), tracce **Vocals 1-4 + Beat** con waveform blu, Mute/Solo
  e volume della traccia selezionata; riga **preset** (+ salva preset tuo);
  chip Live Vocals / Key & Scale / BPM; banner "Importa beat" se manca il beat;
  catena **5 cerchi FX → Compressor → EQ → Echo → Reverb** (tocca = regola,
  tieni premuto = accendi/spegni, arco blu = intensità); transport con
  −10s / Play-Pausa grande bianco / Record rosso pulsante / +10s; nome traccia
  toccabile per rinominare, ↩ annulla, **Esporta**. Overlay con progresso e
  Annulla durante separazione demo/export; dialogo in caso di errore.
- **Live Vocals** (`Sheets.kt`): switch, slider **Pitch correction**,
  **Hard/Natural**, volume in cuffia, riga Key & Scale che apre la sheet sotto.
- **Key & Scale** (`Sheets.kt`): due **ruote** (Key: Auto, C, C#, … B;
  Scale: Major, Minor, Harmonic Minor, Dorian, Pentatonic Major/Minor,
  Chromatic). Scorri o tocca: la voce al centro è selezionata subito.
- **Sheet effetto**: switch + slider Intensità per ciascun anello della catena.

## Indietro: sempre funzionante

- Freccia ← in ogni barra superiore + tasto indietro di sistema.
- Editor: indietro chiude prima lo sheet aperto (pila: Live Vocals → Key &
  Scale torna a Live Vocals), durante un lavoro lungo lo annulla, altrimenti
  torna in Home. Dialoghi chiusi dal loro indietro.
- Home: indietro di sistema normale (esce dall'app), nessun handler che lo blocca.
- La schermata corrente sopravvive alla rotazione (`rememberSaveable`).

## Dipendenze (solo queste)

```kotlin
dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.foundation:foundation") // via BOM; già transitivo di material3
    implementation("androidx.compose.material3:material3")
}
```

Niente navigation-compose, niente icone material (simboli testuali/Canvas),
niente librerie extra. `kotlinx.coroutines` arriva solo come dipendenza
transitiva di Compose (serve a `LaunchedEffect`/animazioni scroll), non va
dichiarata per la UI.

## Collegamento (MainActivity)

```kotlin
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val engine: AudioEngine = /* adattatore sul motore vero */
        val data: ZenoData = createZenoData(applicationContext)
        setContent {
            ZenoApp(engine = engine, data = data, versionName = "3.0.0")
        }
    }
}
```

Per provare la UI senza motore: `ZenoApp(FakeAudioEngine(), fakeZenoData())`
(`Fakes.kt`, solo anteprima: niente audio vero).

Permessi (RECORD_AUDIO ecc.) e richiesta runtime restano a chi integra:
la UI chiama `startRecording` e basta; se il permesso manca, il motore deve
mettere un messaggio in `ProjectState.errorMessage`.

## Interfacce `app.zeno.audio` (`AudioInterfaces.kt`)

Unica interfaccia: **`AudioEngine`**. Stato immutabile **`ProjectState`**
(titolo, durata/posizione, playing/recording, BPM, key/scale, clip con peaks
già calcolati, traccia selezionata, mute/solo/volumi, preset attivo, catena
FX, Live Vocals, processing/progresso, errore). Tipi di supporto: `TrackId`
(VOCALS_1..4, BEAT), `EffectKind` (FX, COMPRESSOR, EQ, ECHO, REVERB),
`ClipUi`, `EffectState`, `FxChainState`, `LiveVocalsState`, `PresetUi`,
`PitchMode` (HARD/NATURAL). `MusicalKey`/`Scale` sono quelli del motore
(`Params.kt`); la UI aggiunge solo le `label` e usa **key = null per "Auto"**.

Contratto per chi implementa:

- `state` è l'unica fonte di verità; ogni cambio va notificato con i listener
  di `addListener` (chiamabili da qualsiasi thread).
- I controlli (slider/switch/preset/key) si riflettono in `state` in modo
  **sincrono** anche se il DSP li applica dopo: la UI non tiene copie locali,
  quindi se lo slider si muove, l'effetto deve cambiare davvero.
- Play/Pausa immediati: aggiorna `isPlaying` subito, mai render/decode
  bloccanti prima.
- `importDemo(uri)`: importa, separa voce/beat, prepara il progetto
  modificabile; aggiorna `isProcessing/processingLabel/processingProgress`.
  Prendi tu il permesso persistente sull'URI (`takePersistableUriPermission`).
  Idem `importBeat(uri)`.
- `exportMix(onDone)`: `onDone(uri)` a fine export, `onDone(null)` se fallito
  (più `errorMessage` se vuoi spiegare perché).
- `cancelProcessing`, `clearError`, `undo`, `renameProject`, `selectTrack`,
  `setTrackMuted/Solo/Volume`, `applyPreset`, `savePreset`, `setEffect`,
  `setLiveVocals`, `setKeyScale(key?, scale)`, `setBpm`, `play/pause/seekTo`,
  `startRecording(track)/stopRecording`, `release`.

## Interfacce `app.zeno.data` (`DataInterfaces.kt`)

Contenitore **`ZenoData(notes, rhymes, updates, connectivity)`**:

- `NotesRepository`: `loadNote(): String`, `saveNote(text)` chiamata a ogni
  modifica — debounce/scrittura asincrona a carico dell'implementazione.
- `RhymingDictionary`: `rhymesFor(word, limit, onResult)` asincrona; la UI
  scarta risposte di parole non più correnti.
- `UpdateChecker`: `checkForUpdate(onResult)` (null = niente/offline),
  `downloadAndInstall(info)` — FileProvider e permesso installazione a carico
  dell'implementazione. La UI mostra solo il banner Installa/Dopo.
- `ConnectivityMonitor`: `isOnline` + listener, mostrato in Home.

## File

| File | Contenuto |
|---|---|
| `ZenoApp.kt` | Radice: navigazione Home/Note/Editor, indietro, selettori file, osservazione stato |
| `HomeScreen.kt` | Le 3 scelte, banner update, online/versione |
| `NotesScreen.kt` | Blocco note + barra rimario |
| `EditorScreen.kt` | Timeline, preset, catena 5 cerchi, transport, dialoghi, overlay |
| `Sheets.kt` | Live Vocals, Key & Scale (ruote), sheet effetto |
| `Components.kt` | Top bar con ←, chip, waveform Canvas, slider, Hard/Natural, ruota |
| `Theme.kt` | Palette Voloco + Material3 dark |
| `Fakes.kt` | Motore/dati finti per anteprima UI |
