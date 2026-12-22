# Consegna per Muse — Sedici 2.1.1 pronta in locale

Sedici 2.1.1 è pronta in `~/workspace/projects/sedici`, partendo dalla 2.1.0. **Non è stata pubblicata su GitHub da questo lavoro**: caricamento, Actions, APK e verifica release restano all'agente principale.

## 2.1.1 — Attacchi reali

Problema corretto: la strofa non è più ancorata per scontato all'inizio/offset del beat.

- Modello `Project.attacks`: ancore `beat` (primo 1/drop), `voce` (prima voce), `gruppo` (sezione/gruppo) e `barra` (singola barra), con tempo, origine automatica/manuale/predefinita, sicurezza, blocco e candidati. Manuale/bloccata vince sempre; migrazione vecchio offset positivo come beat manuale; salvataggio in progetto/versioni/duplicazione/backup.
- `src/attacks.ts`: timeline reale con intro, pause, ripartenze e pickup; singola barra senza spostare altre o con opzione sposta seguenti; range gruppo/sezione, snap e metronomo su confini reali.
- Riconoscimento beat locale: onset/flux spettrale, transienti, energia sostenuta, fase BPM; distingue silenzio, tag/intro, fade-in, pickup e drop, con candidati/sicurezza.
- Riconoscimento voce locale: frasi da Voce principale/Cori attive, porzione clip reale, respinge respiri/rumore; Adlib/Sporche non definiscono attacco strofa; prima frase anche dopo intro lunga e sezioni dopo pause.
- Sicurezza bassa = **attacco incerto**, marker gialli e note oneste; nessuna finzione.
- Pannello Attacchi in Beat/Registra/Strumenti: waveform zoomabile con regioni/marker trascinabili, lista tempo/origine/sicurezza, singole barre, “L'attacco è qui” durante ascolto, −/+10/100 ms, aggancia al beat, ascolta da qui, blocca/sblocca, usa automatico, candidati, sposta seguenti.
- Applicazione coerente: barra corrente/Intro/Pausa, Struttura/Focus, loop gruppo/sezione, transport ±1 barra reale, countdown/punch/registrazione, snap clip, marker multitraccia, metronomo, mappa Auto-Tune e zone render/export. In intro/pausa senza barra Auto-Tune non corregge; scelte Auto-Tune restano di Alessandro.
- Cache Studio include attacchi.

## 2.1.1 — Audit completo: difetti trovati e correzioni

- Dati/backup: normalizzazione robusta progetto/beat/clip/materiale/studio, ID duplicati rigenerati, valori NaN/enormi clampati, legacy corrotto tollerato; backup valida JSON/base64/sorgenti duplicate/mancanti e rifiuta incompleti; export solo sorgenti usate/deduplicate; duplicazione con cleanup su errore; home filtra record corrotti.
- Import/upload: limiti 250 MB/60 min beat/audio, 512 MB backup; dedup batch; analisi beat su mix tutti i canali; AudioContext chiuso su errore; formati/durate non validi con messaggi chiari; analisi attacchi dopo import/take.
- Player/registrazione: clamp posizione/loop/sourceStart, metronomo a finestra scorrevole, latenza clamp/NaN, selezioni stale pulite, flush autosave prima di uscire, errori microfono/MediaRecorder chiari, stream interrotto gestito, take salvata anche se decode fallisce, sorgenti mancanti/corrotte con errori chiari, clip drag `pointercancel`, focus/cursor/attacco clampati, metriche Studio vecchie azzerate, undo slider Studio, hint stem mute.
- Studio/export/cache: cache max 4 render/circa 96 MB PCM, guard doppio export/backup, beat assente senza crash, metrica nota parzialmente corretta a cavallo barra, nomi export sanitizzati, annullamento share non errore, guard PCM/WAV/MP3, beat corrotto chiaro.
- UI/mobile/accessibilità: waveform Beat da tastiera, marker aria/testo incerto, etichetta Versioni/export corretta, zoom attacchi iniziale su tutto il brano, marker compatti e Prima voce sfalsata se coincide con Strofa, testi allineati.

## 2.1.1 — File, prove, versione

Creati: `src/attacks.ts`, `src/attacks.test.ts`, `src/audit.test.ts`.
Modificati: `src/core.ts`, `src/App.tsx`, `src/Studio.tsx`, `src/studioFx.ts`, `src/audio.ts`, `src/files.ts`, `src/db.ts`, `src/style.css`, test esistenti, `package.json`, `package-lock.json`, workflow, README e questa consegna.

- `npm test`: **66/66** (core 16, studioFx 33, attacks 12, audit 5).
- `npm run build`: superata, 45 moduli; JS principale circa 310,60 kB/gzip 104,24 kB, CSS 28,39/gzip 6,63, rimario lazy 1.421,47/gzip 548,72, MP3 lazy 168,95/gzip 58,47.
- Preview Chrome headless mobile 390×844 DPR2 con beat intro/drop 44 s, Strofa 0:18 manuale, Ritornello 0:26 incerto 44%, Auto-Tune solo ritornello: due giri visivi, zero errori console/pageerror, overflow assente.
- Screenshot locali esclusi da Git: `screenshots/v211-beat-attacchi.png`, `v211-beat-pannello-attacchi.png`, `v211-attacchi-incerto-lista.png`, `v211-editor-attacco-manuale.png`, `v211-registra-attacchi.png`, `v211-registra-studio.png`, `v211-strumenti-attacchi.png`, `v211-mappa-autotune-attacchi.png`.
- Versione 2.1.1, workflow `versionCode 5`, `versionName "2.1.1"`, release `v2.1.1`, artifact `sedici-v2.1.1-apk`, package `app.sedici.rap`.

Limiti residui: in canzoni complesse l'automatico può sbagliare (intro/tag ambigui, fade/drop morbidi, pickup, pause, voce effettata); sicurezza/candidati/manuale sempre disponibili e manuale vince. Senza voce principale/cori riconoscibile attacchi sezione provvisori/incerti. BPM/tonalità da verificare; microfono/latenza/MediaRecorder su telefono vero da confermare; loop take possibile piccolo stacco; Studio locale non identico a plugin commerciali; dati locali/backup necessario; firma Android può impedire update sopra 2.1.0 se diversa.

Procedura APK agente principale: scan segreti/diff senza `ci/`, `node_modules/`, `dist/`, `android/`, screenshot; carica `Adra02/sedici` main; attendi Actions con test 66/66/build/Capacitor/Gradle; verifica release `v2.1.1`, APK package/versionCode 5/versionName 2.1.1/permessi microfono/SHA-256; avvisa backup prima installazione; prova telefono intro/drop, pausa ritornello, marker manuale/incerto, loop/punch, Auto-Tune solo dove acceso, export e backup/import.

---

## Storico 2.1.0

Sedici 2.1.0 era pronta in locale partendo dalla 2.0.1.

Correzione decisiva di Alessandro applicata sopra il brief iniziale:

> “Decido io se renderlo attivo o no l autotune e decido io dove metterlo e in quelli barre e se metterlo o no nel ritornello”

Quindi l'Auto-Tune **non** è imposto ovunque e **non** viene reso automaticamente più forte nel ritornello. L'analisi locale decide nota per nota come correggere solo dove Alessandro lo accende.

## Implementato

### Studio automatico — unico plugin

- Pannello premium **Studio automatico** in Registra e come primo strumento in Strumenti.
- Testo semplice in UI: Alessandro decide se/dove usare Auto-Tune; mix/master separati; nessun cloud; analisi sul telefono; originali intoccabili.
- **Mix & Master ON/OFF separato da Auto-Tune ON/OFF**:
  - entrambi spenti = bypass grezzo vero;
  - Auto-Tune acceso + mix/master spenti = solo correzione dove accesa, senza catena mix, ducking o master;
  - mix/master accesi + Auto-Tune spento = mix/master senza pitch correction.
- A/B:
  - **A · Come ho scelto** ripristina le scelte precedenti di mix/master e Auto-Tune;
  - **B · Tutto grezzo** spegne entrambi senza perdere scope, barre o tipi traccia scelti.
- Preset grandi **Naturale / Professionale / Trap forte**.
- Slider semplici: **Intensità Auto-Tune**, **Velocità**, **Mix & Master**, **Spazio**.
- Tonalità automatica da beat + voce oppure manuale nota/scala: minore, maggiore, minore armonica, dorica, cromatica.
- Reset automatico.
- Impostazioni salvate nel progetto, autosave e backup; progetti legacy ricevono default validi.
- Metriche reali dopo render: tonalità e sicurezza, note corrette/totali, mediana correzione in cent, LUFS e dBTP.
- Progresso render con fase/percentuale e pulsante **Annulla**; cache massimo 8 render; invalidazione tramite chiave che include impostazioni complete, scope/barre/tipi traccia, BPM/offset/tonalità/testo, beat, tracce, clip, mode e sorgenti usate.
- Ascolto ed export mix usano lo stesso PCM processato in cache. Prima di registrare, il render viene preparato per non perdere allineamento.

### Auto-Tune deciso da Alessandro

- Interruttore generale ON/OFF.
- Scelte rapide: **Tutto il brano / Solo ritornello / Solo strofe / Personalizzato / Nessuna barra**.
- Mappa derivata da testo, gruppi liberi e sezioni riconosciute, incluso ritornello automatico dalla parte ripetuta della 2.0.1.
- Tocco su gruppo/strofa/ritornello per accendere o spegnere tutte le sue barre.
- Tocco su singole barre; verde = ON, scuro = OFF, giallo = gruppo parziale.
- Passando a Personalizzato, le barre attive correnti vengono materializzate e poi modificate una a una.
- Scelta separata per tipo traccia: Voce principale, Doppia, Sporche, Adlib, Cori, Altra voce.
- Nessun boost automatico nel ritornello e nessuna intensità diversa per sezione/tipo: amount/speed sono quelli di preset/slider ovunque Alessandro accende la correzione.
- Fuori dalle zone attive i campioni restano identici; transizione a campana circa 21 ms ai confini per evitare click/salti.

### DSP locale

Nuovo motore puro `src/studioFx.ts` (1.719 righe), sviluppato adattando e migliorando YIN/TD-PSOLA/gate/de-esser/limiter della bozza originale, senza copiarla alla cieca:

- parsing tonalità italiano/inglese, senza inventare tonalità da frasi comuni;
- rilevamento tonalità: manuale vince, poi campo tonalità valido, poi chroma FFT beat + voce con profili Krumhansl; scelta conservativa e confidence dichiarata se incerta/silenzio;
- YIN 65–900 Hz su segnale decimato con FIR anti-alias, confidence/RMS, correzione ottava/mediana;
- segmentazione nota per nota e target nella scala;
- TD-PSOLA stereo coerente, stessi pitch mark, grani da 2 periodi, formanti preservate il più possibile;
- attacco/ritorno musicali da velocità, vibrato ridotto in proporzione;
- consonanti, respiri, rumore e parti non intonate protetti: zone unvoiced identiche;
- correzioni estreme limitate per evitare voce stranissima/robotica involontaria;
- originali mai mutati.

### Mix e master

- Catena per tipo traccia/sezione/spettro: gate con isteresi e lookahead, high-pass, de-esser, EQ correttiva/mud/presenza/aria adattata allo spettro, compressore soft-knee, saturazione leggera, controllo dinamica.
- Doubler/larghezza modulata incrociata per doppie/cori.
- Delay ping-pong a ottavo puntato sul BPM e riverbero Freeverb-like con predelay; spazio modulato da tipo/sezione/slider, senza cambiare intensità Auto-Tune.
- Tail massimo 2 secondi; fade clip e volume/pan traccia applicati nel mix.
- Ducking leggero del beat sotto la voce solo in mix con mix/master attivo.
- Mute/solo/onlyTrack rispettati.
- Master: EQ leggera, glue compression, gain verso circa **-14 LUFS integrati**, limiter lookahead con ceiling circa **-1 dBTP**.
- Loudness K-weighting BS.1770 approssimata con gating assoluto/relativo; true peak con interpolazione sinc circa 8× sui picchi rilevanti.
- Stem processati con limiter di sicurezza, senza loudness master aggressivo.
- Export mix WAV/MP3, sole voci WAV/MP3 e stem WAV processati secondo le scelte; bypass grezzo quando mix/master e Auto-Tune sono entrambi spenti.
- Nomi export con suffisso `studio`, `autotune` o `grezzo` coerente con le scelte.

### Non regredito

- Editor blocco note: `Project.text` unica fonte di verità, riga non vuota = barra, riga vuota = separatore, gruppi liberi, intestazioni senza numero.
- Ritornello automatico dalla sequenza ripetuta, anche con piccola variazione; singola frase ripetuta non inventa un ritornello.
- Redesign mobile Beat / Scrivi / Registra / Strumenti.
- Registra multitraccia: 12 tracce predefinite fino a 24, take originali, clip non distruttive, waveform, drag/snap, taglio/divisione/duplicazione/fade, volume/pan/mute/solo, countdown, loop, punch, metronomo, testo corrente, meter/clipping, cuffie, monitoraggio opzionale, latenza manuale, import audio.
- Rimario offline, assistente locale, materiale, versioni, undo/redo, autosave.
- Migrazione progetti 1.0.0, backup v1 leggibile, backup v2 completo con registrazioni e impostazioni Studio.

## File cambiati/creati per 2.1.0

Modificati:

- `src/core.ts`
- `src/core.test.ts`
- `src/Studio.tsx`
- `src/App.tsx`
- `src/style.css`
- `package.json`
- `package-lock.json`
- `.github/workflows/android.yml`
- `README.md`
- `THIRD_PARTY_LICENSES.md`
- `CONSEGNA-PER-MUSE.md`

Creati:

- `src/studioFx.ts`
- `src/studioFx.test.ts`
- `screenshots/v21-home.png`
- `screenshots/v21-studio-registra.png`
- `screenshots/v21-autotune-mappa.png`
- `screenshots/v21-studio-misure.png`
- `screenshots/v21-export.png`
- `screenshots/v21-studio-strumenti.png`

Screenshot locali esclusi da `.gitignore`, come gli screenshot precedenti: non vanno necessariamente nel repository pubblico.

## Verifiche eseguite

### Test automatici

Comando:

```bash
cd ~/workspace/projects/sedici
npm test
```

Esito finale: **49/49 superati** in 2 file:

- `src/core.test.ts`: 16/16;
- `src/studioFx.test.ts`: 33/33.

Copertura rilevante:

- editor gruppi liberi, roundtrip 300 testi, ritornello automatico con variazione, migrazione 1.0.0;
- Studio default, impostazioni manuali in backup, migrazione legacy e normalizzazione valori malformati;
- Auto-Tune tutto on, tutto off, solo ritornello, ritornello off/strofe on, singole barre personalizzate, nessuna barra, tipo traccia off;
- separazione mix/master e Auto-Tune in entrambe le direzioni;
- pitch correction sintetica, protezione rumore/non intonato identico campione per campione;
- zone spente identiche e confine senza click;
- nessun boost automatico nel ritornello: stessa correzione in strofa e ritornello entro 3 Hz nel test;
- tonalità manuale/testo/automatica/conservativa;
- catena mix per tipi traccia e adattamento spettro/sezione;
- limiter, LUFS, true peak, silenzio/debole senza esplosione;
- bypass grezzo identico a `mixPcm` campione per campione, tail 0;
- render processato, voices senza beat, stem singola traccia, mute/solo;
- progresso monotono, abort e invalidazione cache su 18 varianti rilevanti;
- export WAV/MP3 sintetici, backup v2/v1, clip split/trim/snap, mix mute/solo/volume/pan/fade/stem.

Misure sintetiche riportate dai test/benchmark VM:

- nota 455 Hz, circa +57 cent su La4, corretta a circa 440 Hz;
- rumore bianco identico campione per campione;
- master su segnale con transienti sopra 0 dBTP: dopo LUFS nell'intervallo circa [-15,5, -12,5] e true peak ≤ -0,85 dBTP nel test;
- preview con beat/voce sintetici: tonalità **La minore, 96% sicurezza**, note corrette **4/16**, mediana **29 cent**, master **-14,4 LUFS**, picco **-1,3 dBTP**;
- benchmark VM, non telefono: Auto-Tune 10 s stereo 44,1 kHz circa 0,55 s; loudness 10 s circa 80 ms; render mix completo 10 s/1 clip circa 1,3 s, tail 0,82 s, -14,4 LUFS.

### Build

Comando:

```bash
cd ~/workspace/projects/sedici
npm run build
```

Esito: **superata** (TypeScript + Vite 6.4.6, 44 moduli). Avviso noto: chunk rimario lazy circa 1,42 MB, gzip circa 549 kB; chunk MP3 lazy circa 169 kB, gzip circa 58 kB. Caricati solo quando servono.

### Preview e screenshot

Preview locale della build con beat sintetico 32 s a 140 BPM in La minore, voce sintetica fuori intonazione, progetto con strofa + ritornello ripetuto + strofa + ritornello, Auto-Tune Personalizzato solo sulle barre ritornello 5–8 e 13–16, Adlib OFF e altri tipi ON.

Screenshot mobile 390×844 CSS, deviceScaleFactor 2:

- `screenshots/v21-home.png`
- `screenshots/v21-studio-registra.png`
- `screenshots/v21-autotune-mappa.png`
- `screenshots/v21-studio-misure.png`
- `screenshots/v21-export.png`
- `screenshots/v21-studio-strumenti.png`

Controllo visivo in più giri. Difetti trovati e corretti:

- pill Auto-Tune tagliata a destra;
- bottom nav e player con controlli fuori schermo;
- tab Strumenti e preset con overflow/spezzature brutte;
- mappa Auto-Tune non inquadrata nel primo screenshot.

Dopo le correzioni: pill completa, navigazione/player dentro lo schermo, preset leggibili, mappa con strofe OFF e ritornelli ON, metriche ed export leggibili. Console/pageerror finali: **zero**.

## Versione e workflow

- `package.json` / `package-lock.json`: **2.1.0**.
- `.github/workflows/android.yml`:
  - `versionCode 4`;
  - `versionName "2.1.0"`;
  - package invariato `app.sedici.rap`;
  - permessi `RECORD_AUDIO` e `MODIFY_AUDIO_SETTINGS`;
  - release `v2.1.0`;
  - artifact `sedici-v2.1-apk`;
  - note release con scelta utente Auto-Tune e separazione mix/master.
- Nessuna libreria DSP aggiuntiva, nessun plugin commerciale/crackato, nessun costo/account/cloud.
- Licenze aggiornate in `THIRD_PARTY_LICENSES.md`.

## Limiti onesti

- Analisi locale sul telefono, non cloud AI; non promettere identità con plugin commerciali a pagamento.
- Qualità Auto-Tune, latenza, monitoraggio, MediaRecorder e permessi su telefono Android vero non ancora provati: serve prova APK con microfono e voce reale di Alessandro.
- Rilevamento automatico tonalità: solo maggiore/minore; dorica, minore armonica e cromatica sono disponibili da manuale/testo. Beat molto percussivo, armonia ambigua o modulazioni possono far sbagliare l'analisi: confidence mostrata e manuale/testo vincono.
- LUFS e true peak sono approssimazioni BS.1770; true peak calcolato sui picchi locali rilevanti, non oversampling integrale. Ceiling con margine di sicurezza.
- TD-PSOLA preserva le formanti in modo approssimato; correzioni oltre circa 2 semitoni sono limitate per scelta.
- Se una sorgente ha sample rate diverso dal beat, ricampionamento lineare; nel flusso normale il decode avviene allo stesso rate.
- Brano lungo multit traccia sul telefono può richiedere secondi o decine di secondi: progresso, annulla e cache sono implementati, ma tempi reali vanno provati sul dispositivo.
- BPM, sillabe e rime restano stime.
- Dati solo locali: backup completo prima di disinstallare o cambiare telefono.
- Firma APK: senza secret fisso uguale alla versione installata, Android può rifiutare l'aggiornamento sopra. Prima di eventuale reinstallazione serve backup completo.
- La chiave locale `ci/debug.keystore` e il suo base64 non vanno pubblicati nel repository pubblico.

## Procedura esatta per GitHub/APK (agente principale)

1. Controllare che nel caricamento pubblico **non** entrino:
   - `ci/`;
   - `node_modules/`;
   - `dist/`;
   - `android/` generata;
   - chiavi, token, password o dati personali.
   `.gitignore` esclude già `ci/debug.keystore`, `ci/*.b64`, `node_modules/`, `dist/`, `android/`, `screenshots/` e `assets/icon-only.png`.
2. Caricare su `Adra02/sedici`, branch `main`, i sorgenti 2.1.0 elencati sopra, incluso `.github/workflows/android.yml`. Se il connettore non ha permesso workflow, caricare il workflow dal browser come nelle versioni precedenti.
3. Verificare fuori dal repository il secret `ANDROID_DEBUG_KEYSTORE_B64` se si vuole aggiornamento sopra la versione installata; non incollarlo in chat o nel repo. Se la firma non coincide, avvisare Alessandro di fare backup completo prima di reinstallare.
4. Seguire GitHub Actions **APK Android** fino a successo.
5. Nei log verificare:
   - test 49/49;
   - build riuscita;
   - `versionCode 4`;
   - `versionName "2.1.0"`;
   - `applicationId app.sedici.rap`;
   - permessi `RECORD_AUDIO` e `MODIFY_AUDIO_SETTINGS` nel manifest stampato.
6. Scaricare `sedici.apk` e `sedici.apk.sha256` dalla release `v2.1.0`; verificare dimensione, SHA-256, integrità ZIP/APK, package e permessi.
7. Consegnare ad Alessandro APK + link release, avvisandolo del backup se la firma non consente aggiornamento sopra.
8. Chiedere prova su telefono vero:
   - apertura progetto esistente e testo/gruppi/ritornello;
   - permesso microfono e registrazione voce principale/doppia/sporche;
   - Auto-Tune tutto on/off, solo ritornello, ritornello off/strofe on, singole barre, tipo traccia off;
   - mix/master on con Auto-Tune off e viceversa;
   - A/B grezzo/processato;
   - export mix/sole voci/stem e backup;
   - tempi render e qualità voce reale.
