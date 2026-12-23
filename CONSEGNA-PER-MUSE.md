## ZENO 2.9.0 — design Voloco vero (2026-12-23)
- Design da screenshot ufficiali Voloco: fondo nero piatto, testo bianco, waveform/selezioni blu, record rosso tondo al centro, cuffie sinistra, Add Beat destra. Nome ZENO, blocco note + rimario unico extra.
- Timeline enorme con playhead centrale (la timeline scorre sotto), Vocals 1 + Add Layer fino a Vocals 4, Beat sotto, righello battute.
- Catena 5 cerchi FX/Compressor/EQ/Echo/Reverb collegati da waveform blu puntinata, selezionato blu pieno, bypass diagonale, preset sotto.
- Live Vocals bottom sheet: preset, catena, card FX con toggle, Pitch correction strength 100, chip Hard Tune/Natural Tune e preset, cuffie/indietro/record/play/arrow in basso.
- Key & Scale bottom sheet: Automatic toggle, ruote Key (C, C#/Db, ...) e Scale (Major/Minor/Major Pentatonic/Minor Pentatonic + altre), selezione tra due linee.
- Fix Auto-Tune 2.8 mantenuto: Amount globale vince, anteprima live 18s, ogni controllo cambia audio.
- Versione 2.9.0/versionCode 22/release v2.9.0.

## ZENO 2.8.0 — controlli live veri, layout Voloco (2026-12-23)
- Fix difetto Alessandro: Amount globale vince sul preset, Key Auto non bloccata, Scale sempre modificabile.
- Anteprima live 18s intorno al playhead: cambio Auto-Tune/plugin udibile subito, render completo background per export.
- Layout Voloco: timeline Voce1-4+Beat, preset bar, Vocal Controls FX/Compressor/EQ/Echo/Reverb in basso, Volume in Mix.
- Test controlli PCM/pitch + demo privata Piano piano; versione 2.8.0/versionCode 21/release v2.8.0.

## ZENO 2.7.0 — dopo la home, Voloco Pro (2026-12-23)
- Home invariata; blocco note+rimario extra. Registra/Editor come Voloco: timeline Voce 1-4 + Beat, menu layer FX & Volume/Time Shift/Fade/Copy/Denoise Voice/Remove.
- Preset Modern Rap I/II, Jazz, Custom (+ tutti i preset vocali), catena visibile FX/Compressor/EQ/Echo/Reverb/Volume.
- Auto-Tune visibile: Key/Scale automatica+manuale, Pitch Correction Amount 100, Hard/Natural, Retune. Auto Mix/Auto Master, livelli Mute/Solo/Volume.
- Eliminati UI doppie/sporche generate, punch-in, preset generi, effetti extra, tecnica/avanzate nascoste. Doppie/sporche si registrano su Voce 2-4.
- Export WAV/AAC/Stem (Beat+Voce 1-4). AAC via WebCodecs: se la WebView non lo supporta, errore chiaro e WAV consigliato.
- Versione 2.7.0/versionCode 20/release v2.7.0.

## ZENO 2.6.0 — editor Voloco, play istantaneo, tutto fluido (2026-12-23)
- Home invariata. Dopo: registrazione/editor/plugin semplici tipo Voloco Pro. Editor una schermata: waveform grande toccabile, preset in alto, plugin in basso con icone grandi Auto-Tune/Voce/Effetti/Armonie/Mix, controlli essenziali, avanzate richiudibili, un solo export e un solo A/B a pari volume. Pannelli morti e duplicazioni visibili eliminati, bottom nav 3 sezioni corretta.
- Play/pausa su pointerdown istantanei: pre-decode parallelo beat/voci, buffer pronti, AudioContext latencyHint interactive, start a +8 ms, pausa sincrona, playhead/meter/progresso fuori da React (DOM/CSS var + stato throttled), niente re-render monolite a ogni frame/pixel di slider.
- Render background cancellabile latest-wins in Web Worker (terminate reale sugli slider, fallback inline con yield+abort): UI libera, volume/pan/mute/solo live via gain node per traccia senza aspettare il render.
- Velocità stessa qualità: cache separazione/render/export, FLAC lossless, upload blocchi e download final/stem paralleli, stem paralleli, niente render inutili (prewarm solo in Editor), UI leggera senza blur pesante né animazioni continue, separazione online con STFT vettorizzata.
- Funzioni approvate mantenute: blocco note/rimario, registra/demo separazione, punch-in, doppie/sporche/armonie tue, preset, download WAV/MP3/stem verificati.
- Versione 2.6.0/versionCode 19/release v2.6.0.

## ZENO 2.5.1 — home 3 scelte, plugin, punch, preset suoi (2026-12-23)
- Plugin effetti reali per traccia, stesso render ascolto live/export/worker online: throw delay/reverb solo nei vuoti, backverb, stutter a tempo nei vuoti, doubler, chorus, distorsione/saturazione compensata, radio/telefono, ottava sotto, formante, pitch ±12, EQ, compressore, de-esser, gate, larghezza M/S mono-compatibile. Preset semplici Pulita/Trap/Telefonica/Oscura/Spaziale/Stutter + controlli touch; default sicuri: creativi spenti, neutri a metà, paralleli con tetto anti-drop/no guerra, voce secca davanti.
- Punch-in scelto: parte/gruppo, singola barra, clip o In/Out manuali; conta 4 battiti spegnibile e salvato, una barra di pre-ascolto, registra solo lì, crossfade 40 ms sovrapposto, ascolto immediato, originale conservato e ripristinabile, annulla/ripristina grandi con storico salvato sul telefono.
- Doppie, sporche e armonie registrate da Alessandro: tracce separate sopra beat+voce, volume/pan/mute/solo, plugin e Auto-Tune propri, punch-in; coppia armonie L/R. Distinte da doppie/sporche/armonie create da ZENO in ogni elenco.
- Preset suoi con nome: salva/carica/elimina Auto-Tune+plugin+effetti, applica subito live, persistenza progetto (backup incluso) e telefono.
- BPM/tonalità automatici con modifica manuale semplice: tap tempo, slider BPM, nota/scala; manuale vince, salvato, effetto immediato su delay a tempo e Auto-Tune live.
- Volumi grandi separati beat/voce/traccia selezionata con ascolto live; niente metronomo visibile/udibile; niente loop automatico: punto waveform selezionabile, ripartenza singola da lì (solo riselezionando riparte), pulsante Riparti dal punto scelto, registrazione/punch dal punto, punto salvato.
- Salvataggio automatico progetto/testo/tracce/modifiche/preset/BPM/tonalità (IndexedDB + snapshot sincrono anti-kill), ripresa esatta riaprendo app/progetto (tab, pannello, punch, loop, countdown, cursore, playhead).
- Confronto originale/modificata un tocco a pari volume (loudness pareggiata), nome traccia scelto prima del download WAV/MP3 e salvato; testo blocco note sempre visibile in Registra (punch/doppie/sporche/armonie), scorribile a mano senza coprire i controlli.
- Preset pronti Trap/Melodic/Dark/R&B professionali, vocoder/voce robot, pulizia professionale rumori/respiri/sibilanti, chorus/flanger/phaser/tremolo/reverse/mezza velocità, formante/cambio voce, armonizzatore completo (terza/quinta/ottava/quarta sotto), riverberi (stanza/plate/hall/cattedrale/spring) e delay a tempo BPM (ottavo puntato/quarto/ottavo/sedicesimo/slapback/ping-pong), larghezza stereo mono-safe. Editor semplice: Auto-Tune, Voce, Effetti, Armonie, Mix/Master integrati, niente sezioni plugin generiche duplicate.
- Grafico note Auto-Tune modificabile nota per nota, EQ professionale 5 bande e compressore professionale touch (soglia/ratio/attacco/rilascio), tonalità/scale manuali complete (modi, pentatoniche, blues), master finale anti-drop con spinta loudness e tetto limiter touch, presenza/aria/saturazione professionali con de-esser di guardia anti-sibilanti. Ascolto immediato live e salvataggio automatico ovunque.
- Versione 2.5.1/versionCode 19/release v2.5.1.

# ZENO 2.4.0 — pronta per pubblicazione parent (2026-12-23)
- Alignment UI tecnica rimossa/silenzioso; editor touch completo; DSP anti-drop/lead asciutta/throw vuoti; watcher nativo notifica; auto-update GitHub con firma stabile; Blob ack/2h/75%/FLAC.
- Versione 2.4.0/versionCode 17/tag v2.4.0. Test app 188/188, backend online 9/9, build OK.
- Pubblicare worker privato + backend Vercel + app; 2.4.0 va installata una volta a mano, auto-update vale dalle successive. Backup prima se firma release precedenti diversa: workflow impone fingerprint ci/debug.keystore a91f75e6…3c8f e secret deve coincidere.
- Limiti telefono vero: qualità DSP A/B, FLAC WebView, foreground service OEM, permesso installazione/notifiche.

## ZENO 2.2.9 — gate armonie parziale (2026-12-23)

- Stem mischiato/bleed o voce separata debole non bloccano più l'intera produzione: armonie saltate con avviso in note/meta, doppie ridotte, sporche sempre create se spuntate, mix/master completati.
- Avviso generico “possibile bleed” non classifica più ogni stem come mischiato.
- Gate simili resi parziali: layer opzionali senza voce saltati con avviso, export stem armonie/doppie non blocca gli altri stem, allineamento incerto online spegne solo Auto-Tune sulle zone scelte. Sporche spuntate senza voce restano errore vero.
- Versione 2.2.9/versionCode 15/release v2.2.9.

## ZENO 2.2.5 — crash memoria + UX cliccabile (2026-12-22)

- Causa crash 2.2.1: tre versioni PCM/WAV, stem/layer URL codificati subito, clone progetto che copiava anche le sorgenti PCM, cache Studio 128 MB e render/loudness con copie complete. Su demo 3:15 il picco logico superava circa 1 GB.
- Correzione: una versione alla volta, alternative on-demand, stem/layer lazy, sorgenti fuori dal progetto clonato, PCM caricato liberato dopo separazione, layer spenti vuoti, armonie sequenziali, cache adattiva 24/64 MB, WAV/MP3 a blocchi, loudness streaming, limiter Float32, checkpoint ripresa e messaggio memoria chiaro.
- Prima della produzione solo preset e spunte grandi: niente percentuali, slider, select quantità, tonalità o regolazioni numeriche. Dopo: plugin manuali precisi con +/-, doppio tocco reset, mappa Auto-Tune, tracce/clip, undo/redo e anteprima senza render a ogni movimento.
- Versione 2.2.5/versionCode 11/release v2.2.5.

## Verifica locale finale 2.2.5 (2026-12-22)

- Giro 2 indipendente: corrette promesse UI false, spunte DSP indipendenti da mix/master, A/B non distruttivo, stem Originale demo esatto, salvataggio Demo idempotente, versioni coerenti con export/progetto, separazione spenta onesta anche in web, player/nav/tastiera 320/390 px, toast errori persistenti, beat mancante recuperabile, cancel nativo per job, workflow che su push main costruisce artifact ma pubblica release solo da tag `v2.2.5` o avvio manuale.

- Tre giri: audit 2.2.0 e correzioni Fase 1; Demo pronta/pagina scelte/progetto modificabile Fase 2; ricontrollo completo UI/funzionale/native/workflow.
- Test: `npm test` 137/137 in 10 file. TypeScript e `npm run build` verdi; resta solo avviso chunk rimario lazy >500 kB.
- Preview mobile 390×844 e 320 px: home, Demo pronta, scelte, progetti, Scrivi, Registra, Strumenti, Beat; overflow orizzontale 0 nelle schermate controllate. Screenshot finali `screenshots/zeno221-giro2-final-*.png`, inclusi risultato Demo web senza separazione e tastiera aperta.
- Transport headless: click Play→stato circa 2,5 ms, Pausa→stato circa 0,6 ms (misura UI, non latenza acustica telefono).
- APK atteso: circa 202,3 MB rimuovendo x86_64 dai 244.231.372 byte della 2.2.0; solo arm64-v8a, emulatore x86_64 non supportato.
- Limiti da telefono vero: microfono/latenza/monitoraggio, Vosk su voce reale, tempi/memoria/termica separazione, share da altre app, firma installata. Workflow usa ancora build debug: se il secret stabile manca, la firma può cambiare e l'aggiornamento sopra la vecchia app può essere rifiutato; backup completo prima di installare.

# Consegna per Muse — ZENO 2.2.5 locale pronta per pubblicazione parent

Ordine seguito: Fase 1 audit/correzione 2.2.0, Fase 2 Demo pronta/pagina selezioni/progetto modificabile, poi giri completi di ricontrollo. Non pubblicare versioni intermedie ad Alessandro.

## 2.2.5 in breve
- Demo pronta evidente in home, pagina “Cosa vuoi che faccia?”, sporche sempre se spunta attiva, doppie/armonie/effetti/mix/master, tre versioni, controllo finale, stem WAV/MP3.
- Progetto modificabile salvato in background senza rubare A/B/export, con tracce separate, rigenerazione singola, sostituzione import/registrazione, controlli manuali per traccia e lock.
- Bridge nativo a blocchi 96 KB per separazione/share/allineamento; Vosk chunked; unknownWords reali da [unk].
- UI NOIR minimal corretta da screenshot: lime ridotto, player/padding, Registra primaria subito, toast, conferme, touch/tastiera.
- Versione 2.2.5/versionCode 11/release v2.2.5/artifact zeno-v2.2.5-apk, ABI arm64-v8a.
- Limiti telefono vero separati nel report finale del subagent: microfono/voce reale, separazione MDX, Vosk, share intent, prestazioni e firma APK vanno provati nell’APK sul telefono.

# Consegna per Muse — ZENO 2.2.0 NOIR pronta in locale

ZENO 2.2.0 (nome visibile scelto da Alessandro; package/dati legacy Sedici invariati) è pronta in `~/workspace/projects/sedici`, partendo dalla 2.1.1. **Non è stata pubblicata su GitHub da questo lavoro**: caricamento, Actions, APK e verifica release restano all'agente principale.

## Aggiornamento 10 punti approvati (sopra 2.2.0, stessa versione)

Implementati in locale senza pubblicare GitHub: home semplice con ultimo progetto; player compatto con spazio riservato; Registra pulita con avanzate richiudibili; lazy Studio/Remix e analisi background; confronta take A/B/C con metriche reali e scelta manuale; controllo finale export non bloccante; mix Naturale/Professionale/Trap forte A/B/C con cache separata e scope Auto-Tune invariato; share intent Android SEND/SEND_MULTIPLE audio con plugin `SediciShare`, copia cache privata, scelta Beat/Traccia pronta, dedup/limiti/errori; backup automatici locali rotanti con ripristino come copia e promemoria backup completo; beat editor trim/repeat/fade con anteprima e trasformazione attacchi/clip/allineamento.

File nuovi: `src/enhancements.ts`, `src/enhancements.test.ts`, `src/shareImport.ts`, `src/shareImport.test.ts`, `native/android/app/src/main/java/app/sedici/rap/SediciSharePlugin.java`. Modificati: `src/App.tsx`, `src/Studio.tsx`, `src/Remix.tsx`, `src/core.ts` (BeatEdit), `src/style.css`, workflow Android (share manifest/MainActivity/verifiche APK), README/CONSEGNA. Versione resta 2.2.0/versionCode 6.

Limiti: share intent, microfono, Vosk/MDX e prestazioni reali richiedono APK su telefono vero; share dichiarati solo `application/octet-stream` possono non mostrare ZENO nel menu; ri-condivisione a freddo dello stesso file entro 10 minuti dopo import+clear viene saltata dalla dedup anti-riconsegna; file condivisi grandi vengono assemblati in RAM nel WebView; backup automatico è locale, non cloud; beat editor che taglia clip avvisa e toglie dal montaggio solo le clip nella parte rimossa, originali intatti.

## 2.2.0 — Architettura scelta e perché

- **Forced alignment**: Vosk italiano small nativo Android, grammatica vincolata al testo target + dizionario personale, timestamp/confidenza parola, DP monotono e fusione con onset/pause/BPM/griglia/sillabe. Scelto perché offline, Apache-2.0, vocabolario riconfigurabile e più adatto a non inventare barre rispetto a trascrizione libera Whisper. Gate anti-errore: conflitti/copertura/confidenza insufficienti bloccano l'applicazione e chiedono conferma con candidati/ascolto.
- **Allenamento**: adattamento lessicale/pronunce/ritmo/pause/correzioni confermate sul telefono, export/import/cancellazione profilo. Non è fine-tuning neurale e viene chiamato correttamente.
- **Separazione**: UVR-MDX-NET Voc FT ONNX + ONNX Runtime Android, STFT/iSTFT Java, blocchi sovrapposti raised-cosine, checkpoint/cache, qualità Rapida/Professionale con inversione. Scelto per qualità/dimensione/licenza rispetto a HT-Demucs FT pesante e Spleeter inferiore.
- **Remix**: voce separata entra nello Studio automatico esistente; beat separato resta beat. Auto-Tune solo voce, effetti automatici, ducking, master circa -14 LUFS, A/B, WAV/MP3, stem, salvataggio progetto. Con testo usa forced alignment; senza testo Auto-Tune su tutta la voce.

## 2.2.0 — File principali

- `src/alignment.ts`, `src/alignment.test.ts`, `src/voskNative.ts`
- `src/separation.ts`, `src/separation.test.ts`, `src/Remix.tsx`
- `native/android/app/src/main/java/app/sedici/rap/SediciAlignmentPlugin.java`
- `native/android/app/src/main/java/app/sedici/rap/SediciSeparationPlugin.java`
- Integrazioni: `src/App.tsx`, `src/Studio.tsx`, `src/core.ts`, `src/attacks.ts`, `src/studioFx.ts`, `src/db.ts`, `src/style.css`
- Workflow/versioni: `.github/workflows/android.yml`, `package.json`, `package-lock.json` 2.2.0, versionCode 6, release v2.2.0, artifact zeno-v2.2.0-apk.

## 2.2.0 — Test e misure locali

- `npm test`: 78/78 superati (core 16, attacks 12, studioFx 33, audit 5, alignment 5, separation 4).
- Alignment fixture: intro lunga/pausa/ritornello ripetuto occorrenze distinte, target parziale/pickup, conflitto bloccato, allenamento slang migliora aggancio, migrazione/backup target+alignment.
- Separation fixture: parametri MDX, overlap weights somma 1 e overlap-add sinusoide senza click (salto max <0,02, errore RMS <1e-5), mix sintetico noto ricostruzione beat con compensate 1.021, metriche/bleed, PCM16/resample/validazione, remix completo Auto-Tune solo voce e export WAV/MP3.
- `npm run build`: superata; avvisi noti chunk rimario lazy circa 1,42 MB e MP3 lazy circa 169 kB.
- Screenshot mobile 390×844 DPR2, due giri visivi, overflow 0, zero errori console/pageerror: `screenshots/v22-home.png`, `v22-traccia-pronta.png`, `v22-traccia-pronta-controlli.png`, `v22-target-registra.png`, `v22-allineamento-pronto.png`, `v22-allenamento-voce.png`. Dati screenshot allineamento/allenamento sono fixture locali di prova, non risultati ASR reali.
- Branding ZENO NOIR finale: nome ZENO e icona 1 NOIR scelta da Alessandro applicati ad adaptive icon/fallback/splash/logo header/favicon; palette nero/grafite/argento/lime in tutta l’app, vecchi viola/blu/magenta/ciano rimossi, contrasti verificati. Export `.zeno.json`/slug zeno/APK `zeno.apk`, release `ZENO 2.2.0` tag `v2.2.0`. Package `app.sedici.rap`, DB IndexedDB `sedici` v4, formati backup/profilo e import legacy `.sedici.json` invariati.

## 2.2.0 — Limiti da dichiarare ad Alessandro

- Zero errori assoluto non garantibile: Vosk small italiano ha WER libero circa 17-26% su parlato letto; grammatica vincolata aiuta, ma rap veloce/slang/inglesismi/doppie/adlib/bleed possono bloccare o sbagliare. Il gate trasforma i conflitti in conferma, non in assegnazione silenziosa.
- Parole fuori vocabolario Vosk non riconoscibili come parola: ancoraggio posizionale/allenamento e segnalazione.
- Separazione MDX può lasciare bleed/artefatti, soprattutto voce già effettata/compressa; stem non originali. Qualità Professionale più lenta.
- APK molto più grande: Vosk scompattato circa 91,3 MB + MDX 66,8 MB + runtime nativi. ABI arm64-v8a/x86_64.
- Telefono vero da provare: compilazione Gradle/CI, plugin Vosk/ONNX, RAM/tempi, microfono/latenza, separazione su traccia reale, firma/update. Backup prima di installare.

## Branding ZENO NOIR

Nome ZENO e icona NOIR finalizzati e applicati (adaptive/fallback/splash/logo/favicon, palette tutta app). Dettaglio e contrasti in `assets/BRANDING.md`. Non cambiare package/dati/backup.

## Procedura APK agente principale 2.2.0

1. Scan segreti/diff: escludere `ci/`, `node_modules/`, `dist/`, `android/` generata, screenshot, chiavi/token/dati personali; includere `native/`.
2. Caricare su `Adra02/sedici` main e seguire Actions: npm test/build, cap add android, versione 2.2.0/versionCode 6, copia plugin, download modelli con SHA-256 Vosk `9ec65e...3267` e MDX `534b20...e111`, Gradle Vosk/ONNX, assembleDebug.
3. Verificare release `ZENO 2.2.0` tag `v2.2.0`, APK `zeno.apk`, package `app.sedici.rap`, versionCode 6/versionName 2.2.0, permessi microfono, asset `model-it/am/final.mdl`, asset `separation/UVR-MDX-NET-Voc_FT.onnx`, librerie arm64, dimensione e SHA-256.
4. Consegnare link diretto APK, avviso backup/firma e prova telefono: target+registrazione+allineamento, conflitto/conferma, allenamento, Traccia pronta con/senza testo, A/B/export/stem/progetto salvato.

---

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

- Caveat licenza pesi MDX: fonti secondarie dicono MIT/attribuzione, ma README UVR limita MIT al codice; prima di distribuzione pubblica ampia chiarire licenza pesi o valutare SCNet int8 (12,9 MB, pesi dichiarati MIT, caveat dataset) con A/B telefono.

- Transport immediato: causa vecchia lentezza = Play aspettava decode sequenziale beat+tutte le voci e render Studio completo prima di partire (cache controllata dopo copia PCM). Ora pre-decodifica all’apertura, PCM/cache prima del decode, Play grezzo immediato con passaggio allo Studio quando pronto, Pausa immediata con ramp 12 ms e posizione precisa. Benchmark headless fixture 32 s Studio attivo: Play→stato Pausa 9 ms, Pausa→stato Play 2 ms, ripresa 2 ms, posizione ferma in pausa, zero errori console.
- Micro-animazioni NOIR sobrie/neon leggero in tutta l’app, reduced-motion e pausa a app nascosta.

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


## ZENO 2.2.5 — stato sempre salvato e background

- Rientro esatto dopo cambio app, schermo spento o processo ucciso: schermata, progetto, testo/cursore/scroll, scelte, player/loop, Studio/plugin e Demo pronta vengono ripristinati dalla sessione locale.
- Produzione/separazione/render/export lunghi usano foreground service Android con notifica progresso sobria e Annulla; wake lock solo durante il job. Audio mai inviato online.
- Se Android uccide comunque il processo, demo/job/risultato/checkpoint sono in IndexedDB e la produzione riprende automaticamente dal punto salvato, riusando la cache separazione.
- Notifica separata “Traccia pronta” con nome progetto; tocco apre risultato/progetto. Notifiche anche per errore o conferma necessaria. Permesso notifiche chiesto al primo job; se negato la produzione continua.
- Registrazione protetta con take parziale salvata a chunk e recupero al rientro.

## Gate produzione severi 2.2.5

- `src/qualityGate.ts`: veto verificati separati da `HYPOTHESIS`; anti-drop, layer mute/audibilità, mono/fase, placement, stem routing, scala incerta.
- Stem mischiato: solo throw/reverb swell/send vuoti; bleed severo blocca doppie/armonie/sporche con errore chiaro. Doppie/harmony/stutter/backverb solo stem pulito dimostrato.
- Auto-Tune forte dove Alessandro lo accende, ritornello più rapido/forte; manuale vince. Scala incerta: cromatica prudente, niente tonalità inventata.
- Ducking default quasi rimosso; lead dry intatta; gain-ride lento anti-drop max +2 dB; layer calibrati udibili/non coprenti.
- Prova privata Come: layer doppie -7,25 dB, sporche -6,66 dB, armonie -7,50 dB rispetto lead proxy; 59 eventi sporche; anti-drop sezione peggiore -0,41 dB a pari volume; mono ok. Proxy su demo mischiata, non prova stem separato/telefono.

## ZENO 2.2.5 — produzione online + fallback locale veloce
- Demo pronta: scelta cliccabile **Online · consigliato / Sul telefono · fallback**. Online = backend Vercel + Blob privato temporaneo + GitHub Actions repository privato; telefono solo upload/progresso/notifica/download/ascolto/modifiche. Istruzioni deploy: `online/DEPLOY-ONLINE.md`. Nessun token, PIN o indirizzo server da inserire nell'app; audio cancellato entro 24 ore.
- 19% spiegato: circa blocco 6/44 separazione MDX professionale; progresso ora vivo con heartbeat/fase/watchdog/checkpoint.
- Fallback locale: FFT float iterativa parallela, buffer diretti, bridge 512 KB, cache separazione in memoria, passate MDX sequenziali (batch +/- misurato più lento), stessa qualità professionale.
