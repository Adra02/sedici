# Consegna per Muse — Sedici 2.0.1 implementata in locale

Alessandro ha detto: “Vabbè usalo tu il prompt al posto di Claude”. Sedici V2 è stata implementata direttamente in `~/workspace/projects/sedici` seguendo `~/workspace/your_files/prompt-claude-sedici-v2.md`. Non è stato consegnato solo un motore: editor, redesign, Registra multitraccia, export, backup, test e screenshot sono nel progetto.

Backup locale pre-V2 fuori dal repository: `~/workspace/backups/sedici-v1-before-v2-2026-12-22.tar.gz` (senza node_modules/dist/chiave di firma).

## Implementato

1. **Blocco note**: `Project.text` è l'unica fonte di verità. Parser derivato: riga non vuota = barra, riga vuota = separatore, gruppi 1..N, intestazioni senza numero, chip/Struttura/Focus/loop N barre. Esempio terzina+quartina+coppia con barre 1–9 coperto da test e da prova browser con salvataggio esatto.
2. **Redesign completo**: home Beat/Progetti, progetto con navigazione Beat/Scrivi/Registra/Strumenti, player compatto, bottom nav, tastiera aperta senza player/nav, stati e gerarchie coerenti. Secondo giro visivo: player ridotto, pulsante Registra visibile, scroll reset, input file nascosto, track head leggibile.
3. **Registra grezza senza plugin**: 12 tracce predefinite fino a 24, tipi richiesti, take originali in IndexedDB `recordings`, clip waveform non distruttive, drag/snap/taglio/divisione/duplica/elimina/fade, volume/pan/mute/solo, countdown, loop gruppo/take, punch, metronomo, testo corrente, meter/clipping, cuffie, monitoraggio opzionale, latenza manuale, import audio.
4. **Export reali**: mix WAV/MP3, sole voci WAV/MP3, stem WAV per traccia, TXT, backup v2 completo con registrazioni. MP3 via `@breezystack/lamejs` 1.2.7 LGPL-3.0 lazy.
5. **Mantenuti**: libreria beat/BPM/tonalità/offset/waveform/metronomo, rimario offline 123.435 parole, assistente locale non-AI, materiale, versioni/undo/redo/autosave.
6. **Migrazione**: progetti 1.0.0 `sections/quartine` convertiti in testo libero preservando barre/gruppi scritti; backup v1 leggibile; backup v2 importato come nuovo progetto senza sovrascrivere. IndexedDB v4 aggiunge `recordings`.
7. **Android**: package `app.sedici.rap` invariato, package.json 2.0.0, workflow con versionCode 3/versionName 2.0.1, permessi manifest `RECORD_AUDIO` e `MODIFY_AUDIO_SETTINGS`, release `v2.0.1`. Nessuna chiave/segreto nel progetto da pubblicare; `ci/debug.keystore` resta locale ed è in `.gitignore`.

## File principali cambiati/aggiunti

- `src/core.ts`, `src/Studio.tsx` (nuovo), `src/App.tsx`, `src/audio.ts` (nuovo), `src/files.ts` (nuovo), `src/db.ts`, `src/style.css`, `src/core.test.ts`
- `package.json`, `package-lock.json`, `index.html`, `.github/workflows/android.yml`
- `README.md`, `CONSEGNA-PER-MUSE.md`, `THIRD_PARTY_LICENSES.md`
- `screenshots/v2-*.png` (13 screenshot mobile)

## Secondo giro critico qualità (su richiesta di Alessandro)

- Take in loop: le precedenti dello stesso giro vengono disattivate, così non suonano tutte insieme; ogni clip ha Muta/Riattiva take e le clip inattive sono escluse da ascolto ed export.
- Pan export allineato alla legge StereoPanner dell'ascolto; niente boost nascosto/clipping da pan centrale.
- Salvataggio take e modifiche async basati sullo stato più recente, senza sovrascrivere modifiche fatte durante la registrazione.
- Anti doppio avvio registrazione; trasporto/seek/loop/undo/export disabilitati durante la registrazione; microfono chiuso uscendo da Registra se non si sta registrando.
- Selettore esplicito “Registri su”, regione punch visibile in timeline, waveform clip ritagliata sulla porzione reale dopo trim.
- Rimario inserisce sulla barra effettiva anche se il cursore è su riga vuota/intestazione; chip gruppo posiziona il cursore nel testo.
- Waveform beat cliccabile, input file accessibili da tastiera, grammatica contatori, normalizzazione robusta di backup/progetti con valori malformati.
- Modifiche a BPM/offset/volume/pan/mute/solo/clip/metronomo durante il play vengono riascoltate senza riavvio manuale; stop durante decodifica non fa partire l'audio in ritardo.

## Verifiche eseguite

- `npm test` → **12/12 superati**: esempio obbligatorio, gruppi 1–8, CRLF/righe vuote/intestazioni, 300 testi casuali roundtrip, migrazione 1.0.0, BPM/sillabe, rime/rimario, assistente, split/trim/snap clip, mix mute/solo/volume/pan/fade/stem, WAV/MP3 sintetici, backup v2+v1, filtri/duplicazione/12 tracce.
- `npm run build` → superata (TypeScript + Vite). Avvisi noti: chunk rimario lazy ~1,42 MB (gzip ~549 kB) e chunk MP3 lazy ~169 kB (gzip ~58 kB), caricati solo quando servono.
- Preview locale + Chrome headless shell mobile 390×844 con beat/progetto/voci di prova: home beat, progetti, Scrivi, Struttura, Focus, Beat, Registra, multitraccia, Rimario, Assistente, Materiale, Importa, Versioni/export. **Zero errori console/pageerror**. Screenshot controllati visivamente in due giri.
- Prova funzionale browser dopo il secondo giro: digitazione esempio obbligatorio → chip Strofa Terzina 1–3, Strofa Quartina 4–7, Ritornello Coppia 8–9; testo salvato in IndexedDB identico all'input. Registrazione con microfono simulato Chromium → clip da 3 a 4, esattamente una nuova take, zero errori. Screenshot rigenerati e ricontrollati.

## Limiti non provabili qui

- Microfono, latenza, monitoraggio, MediaRecorder e permessi su telefono Android vero: da provare sull'APK. Capacitor Android gestisce `onPermissionRequest` per AUDIO_CAPTURE, ma il manifest generato deve contenere i permessi: il workflow li inserisce.
- Loop registrazione tra take: possibile piccolo stacco MediaRecorder.
- Firma aggiornamento: senza secret `ANDROID_DEBUG_KEYSTORE_B64` uguale alla chiave dell'APK 1.0.0 installato, Android può rifiutare l'aggiornamento sopra. Prima di pubblicare: impostare/verificare il secret fuori dal repository oppure avvisare Alessandro di fare backup completo prima di reinstallare. Non pubblicare `ci/debug.keystore` né il suo base64 nel repo pubblico.
- BPM/sillabe/rime restano stime.

## Procedura esatta per GitHub/APK (agente principale)

1. Controllare che nel caricamento pubblico NON entrino `ci/`, `node_modules/`, `dist/`, `android/`, chiavi, token o dati personali. `.gitignore` già esclude `ci/debug.keystore`, `ci/*.b64`, `node_modules/`, `dist/`, `android/`, `screenshots/`, `assets/icon-only.png`.
2. Caricare su `Adra02/sedici` branch `main` i sorgenti aggiornati, incluso `.github/workflows/android.yml` (se il connettore non ha permesso workflow, caricarlo dal browser come per la V1).
3. Verificare/impostare il secret `ANDROID_DEBUG_KEYSTORE_B64` fuori dal repository se si vuole aggiornamento sopra la 1.0.0; non incollarlo in chat/repo.
4. Seguire GitHub Actions `APK Android` fino a successo; controllare nei log versionCode 2, versionName 2.0.0, applicationId `app.sedici.rap` e permessi nel manifest stampato dal workflow.
5. Scaricare `sedici.apk` dalla release `v2.0.1`, verificare dimensione, SHA-256, integrità ZIP/APK, package e presenza `RECORD_AUDIO`; consegnare APK + link release ad Alessandro.
6. Chiedere prova su telefono: apertura progetto esistente, testo/gruppi, permesso microfono, registrazione voce principale/doppia/sporche, playback, export mix e backup.
