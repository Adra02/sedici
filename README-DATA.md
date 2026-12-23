# ZENO nativa — data layer (`app.zeno.data`)

Solo dati: niente UI, niente DSP. Zero dipendenze aggiuntive (solo Android SDK
+ Kotlin stdlib; `org.json` è nel SDK). Le chiamate rete/disco sono
**bloccanti**: eseguirle fuori dal main thread, tranne dove indicato.
Le interfacce per la UI stanno in `DataInterfaces.kt` (contratto esistente);
questo layer le implementa e aggiunge il client online per il motore.

## File

| File | Cosa |
|---|---|
| `DataLayer.kt` | Implementazioni interfacce UI + factory `createZenoData(context)` |
| `NotesStore.kt` | Blocco note multi-nota persistente (CRUD, ricerca, pin) |
| `Rimario.kt` | Rimario offline italiano + inglesismi rap/trap |
| `OnlineSeparationClient.kt` | Client separazione/produzione online esistente |
| `GitHubUpdateChecker.kt` | Aggiornamento automatico da GitHub Releases |
| `ApkFileProvider.kt` | Provider minimo per l'installer (niente androidx FileProvider) |
| `app/src/main/assets/rimario.txt.gz` | Dizionario rimario (~123k parole, ~0,5 MB) |

## Manifest richiesto

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />

<application ...>
    <provider
        android:name="app.zeno.data.ApkFileProvider"
        android:authorities="${applicationId}.updateprovider"
        android:exported="false"
        android:grantUriPermissions="true" />
</application>
```

## Collegamento UI

```kotlin
val data: ZenoData = createZenoData(context) // precarica il rimario in background
// data.notes: NotesRepository   data.rhymes: RhymingDictionary
// data.updates: UpdateChecker   data.connectivity: ConnectivityMonitor
```

- `FileNotesRepository`: testo unico, `saveNote()` con debounce 400 ms su
  thread dedicato (mai blocca la UI, anche a ogni tasto), scrittura atomica
  con backup `.bak` in `filesDir/zeno-data/blocco-note.txt`.
  `flush()` per forzare la scrittura (es. `onPause`).
- `OfflineRhymingDictionary.rhymesFor(word, limit) { words -> ... }`:
  rime piene poi assonanze, inglesismi inclusi, callback su thread worker.
- `GitHubUpdateChecker` come `UpdateChecker`: `checkForUpdate { info -> }`
  (null se niente/offline), `downloadAndInstall(info)` scarica, verifica e
  apre installer o impostazioni permesso. Errori in silenzio, si riprova.
- `AndroidConnectivityMonitor`: `isOnline` + listener su cambi di rete.

## Blocco note multi-nota (`NotesStore`)

Per un eventuale elenco note oltre al testo unico UI. JSON atomico con
backup in `filesDir/zeno-data/notes.json`, thread-safe, listener di modifica.

```kotlin
val store = NotesStore(context)
val note = store.create(title = "Idea", body = "...")
store.save(note.id, "Idea", "testo aggiornato", pinned = true) // autosave
store.list()          // fissate in alto, poi recenti
store.search("testo") // titolo+corpo, case-insensitive
store.delete(note.id)
```

## Rimario (`Rimario`)

Porting 1:1 della logica di `sedici/src/core.ts`
(cleanWord/phonetic/rhymeKey/searchRhymes): stesse rime della vecchia app.
Asset generato da `sedici/node_modules/an-array-of-italian-words`
(1.2.0, MIT) + lista inglesismi curata in `sedici/src/rimario.ts`;
parole pulite ≥3 lettere, deduplicate: 123.435 (292 inglesismi marcati
`\t1`). Rigenerazione: script Python una tantum (vedi header nell'asset).

```kotlin
val rimario = Rimario.load(context) // una volta, fuori dal main thread; singleton
val r = rimario.search("ho il cuore", includeEnglish = true, syllables = null, limit = 80)
r.exact     // List<RhymeEntry(word, english, syllables, key, assonance)>: rima piena
r.assonant  // stesse vocali finali
```

Dopo il load la ricerca è lookup su mappa (istantanea). Il load indicizza
123k parole: farlo in background all'avvio (`createZenoData` lo precarica).

## Separazione online (`OnlineSeparationClient`)

Stesso protocollo di `sedici/src/online.ts` su
`https://zeno-online.vercel.app`: create → chunk (3 paralleli) → start →
poll ogni 3 s → download `final`/`vocals`/`beat`/`meta` → ack.
Retry automatici rete/5xx/409 con backoff; errori 4xx subito come
`OnlineException` col messaggio del server. Ripresa job salvata in
SharedPreferences: richiamare con gli stessi argomenti dopo un crash/caduta
rete riprende lo stesso job (ricarica i blocchi se l'upload era incompleto).

```kotlin
val client = OnlineSeparationClient(context)
val token = OnlineSeparationClient.CancelToken() // token.cancel() per annullare

val result = client.produceAndDownload(
    file = demoFile,
    settings = settingsJson,   // JSONObject opaco: schema server (quality, preset, production, ...)
    lyrics = lyrics, keyText = keyText,
    destDir = File(context.filesDir, "online"),
    token = token,
    onProgress = { ratio, phase -> /* ratio 0..1, fase IT; thread worker durante upload */ },
)
// result.state, result.meta (JSONObject), result.files: Map<kind, File>
// SOLO dopo aver decodificato e salvato tutto sul telefono:
client.ack(result.jobId) // il server cancella subito il job; false = scade da solo in ~2h
```

Metodi singoli se serve controllo fine: `produce(...)` (ritorna `JobState`
done), `downloadMeta(jobId, dir)`, `download(jobId, kind, dest)`,
`downloadAll(jobId, kinds, dir, extensionFor)`, `ack(jobId)`,
`clearResume()`. Download in streaming su file `.part` + rename, mai in RAM.
**Mai ack prima di aver salvato**: dopo l'ack il job non esiste più.

## Aggiornamento (`GitHubUpdateChecker`)

GitHub Releases `Adra02/sedici`, come `sedici/src/update.ts`: ignora
draft/prerelease/tag non semver, accetta solo asset `zeno.apk`
(+ `zeno.apk.sha256` se presente) da
`github.com/Adra02/sedici/releases/download/...`.

```kotlin
val updates = GitHubUpdateChecker(context)
if (updates.shouldCheck(GitHubUpdateChecker.CheckReason.STARTUP)) {
    val release = updates.check()          // null se già aggiornato; UpdateException se offline
    if (release != null && !updates.isSnoozed(release.version)) {
        val apk = updates.download(release) { percent -> /* 0..100 */ }
        when (updates.install(apk)) {
            GitHubUpdateChecker.InstallResult.INSTALLER_OPENED -> { /* decide l'utente */ }
            GitHubUpdateChecker.InstallResult.NEEDS_PERMISSION -> { /* impostazioni aperte: dopo il consenso richiamare install(apk) */ }
        }
    }
}
updates.snooze(version) // "Più tardi": avviso nascosto 24h per quella versione
```

`download` verifica: dimensione, SHA-256 (file `.sha256` e/o digest GitHub,
se presenti; se entrambi devono coincidere), package uguale, versionCode
più nuovo, **stessa firma** dell'app installata. Mismatch → file scartato e
`UpdateException` con `code` (`checksum_mismatch`, `signature_mismatch`,
`package_mismatch`, `not_newer`, `size_mismatch`, `download_failed`).
APK già scaricato e valido per la stessa versione viene riusato.
Throttle: startup 10 min, ritorno in primo piano 30 min, intervallo
consigliato `CHECK_INTERVAL_MS` (6 h) — rate limit GitHub 60/ora/IP.

## Note

- Nessun dato personale lascia il telefono tranne demo/testo/impostazioni
  inviati al server ZENO su azione esplicita di produzione online, e le
  richieste GET a GitHub per il controllo aggiornamenti.
- `settings` online è volutamente opaco: schema e valori li possiede il
  motore/UI, il data layer lo inoltra com'è.
