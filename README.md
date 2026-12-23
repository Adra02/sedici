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

## ZENO 2.4.0 — editor, DSP, notifica, update e Blob (2026-12-23)
- Rimossa UI tecnica alignment: niente da-confermare, parole agganciate, barre incerte o secondi decimali; alignment interno silenzioso, fallback musicale se incerto.
- DSP rivisto: pitch HP/anti-808, Auto-Tune forte solo zone scelte/scala verificata o cromatico prudente, lead asciutta davanti, throw delay/reverb solo nei vuoti, anti-drop/pumping, layer udibili mono-safe, master con budget limiter. Misure locali Piano piano/Come registrate; giudizio finale A/B pari volume sul telefono.
- Editor touch originale ZENO: Auto-Tune, Voce, Effetti, Doppie, Sporche, Armonie, Delay, Riverbero, Mix, Master; tracce volume/pan/mute/solo, preset, undo/redo, A/B, export.
- Job online: watcher nativo foreground service ogni ~5s, notifica Traccia pronta anche con WebView sospesa/app in background, dedupe e ripresa persistita. Force-stop/batteria restrittiva restano limiti Android.
- Aggiornamento automatico da questa versione in poi: controllo release GitHub avvio/periodico, download background con progresso/notifica, verifica SHA-256/package/versionCode/firma, Aggiorna ora/Più tardi. Android richiede ultimo tocco Installa e permesso installazione; installazione sopra conserva dati. Firma stabile imposta da secret o ci/debug.keystore, workflow fallisce se divergono.
- Blob budget zero: ack dopo download/decodifica cancella subito job; scadenza massima 2 ore; cleanup opportunistico + cron giornaliero Hobby; soglia aggressiva 75% di 1 GB; final/stem FLAC lossless quando più piccoli, stem solo se export/salvataggio richiesti.
- Versione 2.4.0/versionCode 17/release v2.4.0. Test app 188/188, backend 9/9, build OK.

## ZENO 2.3.0 — download traccia pronta (2026-12-23)
- Fix ENOENT `cache/zeno-online/<job>-final.wav`: cartella creata ricorsivamente prima di `Filesystem.downloadFile` per final/meta/stem, retry, verifica esistenza/dimensione, ripiego HTTP nativo base64, errore italiano senza percorso tecnico.
- Stessa protezione cartella/verifica per export/condivisione in cache.
- Versione 2.3.0/versionCode 16/release v2.3.0.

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

# ZENO 2.2.5 — Demo pronta, produzione completa e progetto modificabile

## 2.2.5 — Audit, Demo pronta e controllo manuale totale
- Home con **Demo pronta** evidente e pulsante **Vai a Demo pronta**.
- Pagina **Cosa vuoi che faccia?** con preset Tutto professionale/Naturale/Trap forte/Solo mix e master/Personalizzato e spunte reali: separazione, pulizia, Auto-Tune, doppie, sporche, armonie, adlib, effetti, delay, riverbero, bilanciamento/ducking, mix, master, controllo finale, WAV/MP3/stem/progetto.
- Se **Crea le sporche** è attiva, ZENO le crea sempre da frammenti reali della voce; se non ci riesce si ferma con errore chiaro.
- Doppie L/R, armonie in tonalità, delay/riverbero a tempo, mix/master circa -14 LUFS, tre versioni Naturale/Professionale/Trap forte, A/B originale/finale e stem.
- A produzione finita resti su A/B/export; il **progetto modificabile** viene salvato in background se scelto e si apre solo quando premi tu: Beat, Voce principale, Doppie L/R, Sporche, Armonie/Cori, Originale demo; solo/muta, volume/pan, clip, rigenera singola parte, sostituisci con import/registrazione, controlli manuali per traccia, lock modifiche, undo/redo, versioni, autosave ed export aggiornato.
- Audit 2.2.0: corretti bridge Capacitor a blocchi piccoli (separazione/share/allineamento), unknownWords da token [unk] mappati sul testo, UI NOIR più minimal, player che non copre contenuto, Registra con azione primaria subito, toast visibili, conferme azioni distruttive, tastiera, touch target, lime ridotto.
- Versione 2.2.5/versionCode 11, ABI arm64-v8a per ridurre APK; package/dati/backup compatibili.


App Android Capacitor personale e mobile-first. Flusso semplice: **prima il beat, poi il testo, poi la registrazione e Studio automatico**. Beat, progetti, testi, tracce e registrazioni restano in locale sul dispositivo (IndexedDB). Nessun account, nessuna community, nessun costo, nessuna chiave API nel client e nessun invio online dei testi o delle voci.

> Identità ZENO NOIR scelta da Alessandro: Z argento su nero/grafite con onda lime. Palette obbligatoria in tutta l’app: fondi nero/grafite, superfici scure neutre, testo bianco/argento/grigi, lime/verde solo per azioni principali, stati attivi, playhead/waveform selezionata e dettagli logo. Vecchi viola/blu/magenta/ciano rimossi da UI, grafici, badge, slider, waveform, splash e icone interne; avviso/errore sobri solo dove servono.

## 2.2.0 — Scegli le barre, registra, ZENO collega testo e voce

- In **Registra** scegli prima sezione/gruppo o singole barre target; default intelligente dalla sezione corrente, sempre modificabile. Take e clip conservano target e allineamento separati; originali intoccabili.
- Appena finisce una take **Voce principale/Cori**, parte l’analisi automatica con progresso e annulla. Riconoscimento offline **Vosk italiano small** con grammatica vincolata alle parole del testo scelto + pronunce personali; forced alignment parola/barra fonde timestamp/confidenza ASR, onset e pause voce, BPM/griglia/attacchi beat, sillabe/durata attese e ordine del testo.
- Ritornelli ripetuti restano occorrenze distinte; pickup, intro lunga e pause non scalano le barre; doppie/sporche/adlib non spostano l’allineamento principale.
- **Gate anti-errore**: copertura/confidenza basse o conflitto ASR/onset/griglia bloccano l’applicazione automatica. ZENO mostra barra, parole, tempi, sicurezza, conflitti e candidati con ascolto; conferma/correzione manuale vince e resta salvata. Non viene promesso zero errori assoluto: l’obiettivo è non assegnare mai in silenzio una barra sbagliata.
- **Allenamento voce** locale: pronunce/slang/inglesismi/nomi modificabili e cancellabili, ritmo/pause/correzioni confermate, riepilogo semplice, export/import profilo separato. È adattamento lessicale/ritmico personale, non fine-tuning neurale finto; la voce non viene inviata online.
- Allineamento pronto/confermato aggiorna attacchi, timeline, barra corrente, loop/punch, mappa Auto-Tune ed export; cambiando take attiva si usa il suo allineamento.

## 2.2.0 — Traccia pronta / Remix automatico

- Nuova sezione home **Traccia pronta**: importa WAV/MP3/M4A/FLAC supportati dal telefono (max 250 MB / 12 minuti), originale intoccabile.
- Separazione locale **UVR-MDX-NET Voc FT** via ONNX Runtime Android: 44,1 kHz stereo, STFT 7680/1024, blocchi sovrapposti raised-cosine senza click, qualità Rapida o Professionale con doppia passata a inversione, progresso/annulla, checkpoint per blocco e cache per hash.
- Dopo la separazione: BPM/tonalità/attacchi/sezioni; con testo incollato usa forced alignment e allenamento; senza testo Auto-Tune automatico su tutta la voce separata. Con testo puoi scegliere tutto/ritornello/strofe/nessuna; se l’allineamento è bloccato ZENO si ferma prima di applicare Auto-Tune sulle barre sbagliate.
- Effetti automatici fondamentali: pulizia/gate/de-esser/EQ/compressione/saturazione/presenza, doubler leggero disattivabile, delay/riverbero a tempo, bilanciamento voce/beat, ducking e master circa −14 LUFS con limiter. Non inventa sporche senza una seconda voce reale.
- Risultato principale: **traccia completa beat+voce**, A/B originale/finale, ascolto stem, export WAV+MP3, stem voce/beat e salvataggio come progetto ZENO.
- Qualità onesta: bleed/artefatti possibili, soprattutto con voce già effettata/compressa; metriche e avvisi segnalano separazioni deboli o sospette. Gli stem non sono quelli originali dello studio.


## 2.2.0 — I 10 punti approvati da Alessandro

1. **Home semplice**: logo ZENO, ultimo progetto da riprendere, Beat/Progetti/Traccia pronta; meno titoli e spiegazioni.
2. **Player compatto**: neon lime leggero, spazio riservato in fondo così non copre contenuto/pulsanti/testo; con tastiera aperta player e navigazione si nascondono.
3. **Registra pulita**: waveform, barra corrente, grande pulsante registra, take e Studio in primo piano; allineamento/attacchi avanzati richiudibili.
4. **Velocità**: Studio e Traccia pronta caricati lazy, analisi pesanti in background con progresso/annulla, Play/Pausa immediati mantenuti.
5. **Confronta take**: stessa sezione/barre/target, take impilate con waveform, ascolto in loop A/B/C, clipping/livello/ritardo/allineamento reali; la scelta è manuale e attiva clip/allineamento/Auto-Tune/export coerenti.
6. **Controllo finale export**: LUFS, true peak, picco, clipping, silenzio inizio/fine, voce contro beat, sorgenti mancanti; problemi in parole semplici con azioni sicure, avvisi non bloccanti.
7. **Tre versioni mix A/B/C**: Naturale/Professionale/Trap forte sullo stesso pezzo, cache separata per preset, scelta applicata all’export; zone Auto-Tune di Alessandro invariate.
8. **Condividi in ZENO**: da WhatsApp/File/Telegram tramite share intent Android audio singolo/multiplo; scelta Beat o Traccia pronta, copia locale privata, dedup, limiti 20 file/250 MB, errori chiari. Da provare su telefono vero.
9. **Backup automatico locale**: snapshot rotanti sul telefono (max 5 per progetto, limite totale), ripristino come copia senza sovrascrivere, promemoria sobrio se il backup completo è vecchio o mai fatto. Non è backup cloud.
10. **Taglia/sistema beat**: trim intro/outro, ripeti sezione con copie extra, fade in/out, anteprima immediata, originale intoccabile; attacchi/clip/allineamento trasformati con la nuova struttura e salvati in progetto/backup/export.

## Modelli, dimensioni, privacy e prestazioni 2.2.0

- Vosk `vosk-model-small-it-0.22`: zip ufficiale 48 MB circa, SHA-256 `9ec65e75861d1c6c2e457cccd932705340dcdf233f5b239f00733b4de0bf3267`, Apache-2.0; scompattato circa 91,3 MB negli asset APK. Runtime Android `com.alphacephei:vosk-android:0.3.75`.
- UVR-MDX-NET Voc FT: 66.762.490 byte, SHA-256 `534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111`. Attribuzione UVR/Anjok07/aufr33 e MDX-Net/KUIELab; **caveat licenza pesi**: alcune fonti lo etichettano MIT, ma il README UVR dichiara MIT solo per il codice e rimanda ai singoli modelli. Prima di una distribuzione pubblica ampia va chiarita la licenza dei pesi o valutato SCNet int8 ONNX (12,9 MB, pesi dichiarati MIT dall’autore con caveat dataset) con A/B sul telefono. Runtime `com.microsoft.onnxruntime:onnxruntime-android:1.24.3`, MIT.
- Modelli inclusi nell’APK dal workflow CI dopo verifica hash: nessun download al primo uso, nessun permesso Internet aggiuntivo per ASR/separazione, voce/traccia mai inviate online. APK atteso molto più grande della 2.1.1 (modelli + runtime nativi arm64/x86_64).
- Analisi dopo registrazione/separazione, non durante: su telefono può richiedere secondi/decine di secondi o più per tracce lunghe e qualità Professionale; progresso, annulla, checkpoint/cache aiutano. RAM modelli: Vosk small circa 300 MB dichiarati; MDX richiede memoria aggiuntiva per tensori/accumulatori.

## Transport immediato e micro-animazioni NOIR

- Play/Pausa rispondono subito: beat e voci vengono pre-decodificati all’apertura del progetto (voci in parallelo, PCM in cache), il render Studio viene pre-scaldato in idle e la cache viene controllata prima di qualsiasi decode/copia PCM.
- Se Studio automatico non è ancora pronto, Play parte subito con beat+voci grezzi e passa al render processato appena è pronto, senza doppie source e senza riavviare dopo una pausa. Pausa: stato immediato, ramp anti-click di circa 12 ms, posizione precisa salvata dall’ancora audio; ripresa senza ridecodificare.
- Micro-animazioni premium sobrie: transizioni schermate/pannelli, glow neon leggero su logo/playhead/waveform selezionata, pulsanti/stati attivi, progresso con shimmer e indicatore analisi, waveform animata durante il play. Solo transform/opacity/filter limitati, rispetto di `prefers-reduced-motion` e pausa animazioni quando l’app non è visibile.

## Attacchi reali: la strofa non parte per forza col beat

- Ancore indipendenti e salvate nel progetto/backup: **attacco beat / primo 1-drop**, **prima voce**, ogni **sezione/gruppo** e, se serve, **singola barra**. Ogni ancora ha tempo, origine automatica/manuale/predefinita, sicurezza e blocco; manuale/bloccata vince sempre sull'automatico.
- Riconoscimento locale sul telefono: onset/flux spettrale, transienti, energia sostenuta e fase BPM distinguono silenzio, tag/intro, fade-in, pickup e drop; candidati alternativi con sicurezza. Dalle voci principali/cori riconosce frasi e attacchi di sezione, ignorando respiri, rumore e adlib/sporche isolati per l'attacco della strofa.
- Timeline reale con pause e ripartenze: intro, pausa prima del ritornello e pickup non spostano più le barre all'inizio del beat. Barra corrente, Struttura/Focus, loop gruppo/sezione, countdown/punch, snap clip, metronomo e mappa/zone Auto-Tune usano gli stessi attacchi.
- Pannello **Attacchi** in Beat, Registra e Strumenti: waveform zoomabile con regioni/marker trascinabili, lista con tempo/origine/sicurezza, singole barre, **“L'attacco è qui”** anche mentre ascolti, −/+10 ms, −/+100 ms, aggancia al beat, ascolta da qui, blocca/sblocca, usa automatico, candidati e opzione “sposta anche le sezioni seguenti”.
- Se la sicurezza è bassa l'app dice **“attacco incerto”** e mostra marker gialli: non finge. In canzoni complesse l'automatico può sbagliare; il manuale è sempre disponibile e resta salvato.
- Compatibilità: progetti senza attacchi vengono migrati; un vecchio offset positivo diventa attacco beat manuale/bloccato. Backup e duplicazione conservano attacchi, candidati e blocchi.

## Editor blocco note

- Una sola area di testo libero è la fonte di verità: niente caselle fisse e niente quartine forzate.
- Ogni riga non vuota è una barra; una riga vuota separa un gruppo.
- Gruppi di qualsiasi dimensione: singola, coppia, terzina, quartina, gruppo da 5, sestina, gruppo da 7, ottava o più barre.
- `[Strofa]`, `[Ritornello]`, `Strofa:`, `Ritornello 2:` sono intestazioni e non occupano numeri di barra.
- Chip dei gruppi, barra corrente, sillabe stimate, Struttura e Focus derivano dal testo senza riscriverlo.
- Loop di gruppo con durata esatta di N barre. Import TXT/incolla con anteprima dei gruppi, aggiunta in coda o sostituzione con annulla.
- Migrazione automatica dei progetti 1.0.0 e lettura dei backup v1 senza perdere le barre scritte.

## Registra + Studio automatico (unico plugin)

Alessandro ha sostituito la precedente scelta “senza plugin” con un unico plugin chiaro e premium: **Studio automatico**, in Registra e Strumenti. **Alessandro decide se e dove usare l’Auto-Tune**: interruttore ON/OFF, Tutto il brano / Solo ritornello / Solo strofe / Personalizzato / Nessuna barra, mappa toccabile di gruppi e singole barre e scelta per tipo traccia. Mix/master sono separati: spegnere uno non spegne necessariamente l’altro. L’analisi è automatica **sul telefono**: nessun cloud, nessuna chiave API, nessun invio online di voce o testo. Le take originali restano intoccabili; il render processato è in cache e lo stesso risultato viene usato per ascolto ed export. Con **Bypass / B · Grezzo** si confronta subito e si esporta la voce grezza.

- **Auto-Tune nota per nota**: analisi pitch YIN con confidence, segmentazione in note, nota target nella scala, curve di correzione con attacco/ritorno musicali, TD-PSOLA per preservare il timbro/formanti il più possibile e protezione di consonanti, respiri e parti non intonate.
- **Dove lo accendi tu**: l’analisi corregge nota per nota solo nelle barre/tracce scelte; non impone Auto-Tune nel ritornello e non lo rende automaticamente più forte lì. Ai confini delle barre la transizione è ammorbidita per evitare click. Doppie, sporche, adlib e cori possono avere scelte diverse.
- **Tonalità automatica** da beat + voce e campo tonalità esistente; se l’analisi è incerta la sicurezza mostrata è bassa e la scelta è conservativa. In alternativa: nota e scala manuali (minore, maggiore, minore armonica, dorica, cromatica).
- **Manuale semplice**: preset grandi **Naturale / Professionale / Trap forte** e quattro slider chiari — Intensità Auto-Tune, Velocità, Mix & Master, Spazio — più reset automatico. Impostazioni salvate nel progetto e nel backup.
- **Mix dettagliato per tipo traccia**: gate/pulizia, high-pass, de-esser, EQ correttiva/presenza/aria basata su analisi spettrale, compressione, saturazione leggera, doubler/larghezza per doppie e cori, delay a tempo BPM e riverbero per sporche/adlib/ritornello, bilanciamento voce/beat e ducking leggero del beat sotto la voce.
- **Master**: EQ leggera, glue compression, limiter lookahead con ceiling sicuro, loudness verso circa **-14 LUFS** quando possibile, picchi controllati e misure LUFS/dBTP mostrate solo se calcolate dal render reale.
- **Prestazioni**: elaborazione offline con progresso e annullamento, cache invalidata quando cambiano clip, impostazioni, tonalità, testo/sezioni, BPM o mix. Ascolto ed export mix usano lo stesso PCM processato.

Registrazione multitraccia invariata: 12 tracce predefinite (fino a 24), conto 4 battiti, loop gruppo, punch-in/out, metronomo, testo/gruppo corrente, livello microfono, avviso clipping/cuffie, monitoraggio opzionale, latenza manuale, take originali intoccabili, clip non distruttive con waveform/drag/snap/taglio/divisione/duplicazione/fade, volume/pan/mute/solo e import audio.

## Export reali

- Mix completo WAV e MP3 processati con Studio automatico (oppure grezzi in bypass).
- Sole voci WAV e MP3 processate (oppure grezze in bypass).
- Stem WAV separati per traccia, processati con la catena del loro tipo (oppure grezzi in bypass).
- Testo TXT.
- Backup `.zeno.json` v2 completo (import anche legacy `.sedici.json`): beat, testo libero, materiale, tracce, clip, registrazioni originali e impostazioni Studio automatico. L’import crea un nuovo progetto e non sovrascrive nulla; backup v1 e progetti 2.0.x restano leggibili con Studio automatico attivo di default.

L’MP3 è codificato localmente con `@breezystack/lamejs` 1.2.7 (LGPL-3.0), caricato solo quando serve. Il DSP Studio automatico è codice locale del progetto, sviluppato adattando e migliorando YIN/TD-PSOLA/gate/de-esser/limiter della prima bozza; nessuna libreria DSP aggiuntiva e nessun plugin commerciale/crackato. Vedi `THIRD_PARTY_LICENSES.md`.

## Beat, progetti e strumenti

- Libreria beat personali: caricamento multiplo, deduplica SHA-256, waveform, durata, BPM stimato correggibile (anche ÷2/×2), tonalità manuale, attacchi beat/voce/sezioni, volume/pan beat, ricerca, cartelle, tag, preferiti, rinomina, eliminazione con conferma e avviso progetti collegati.
- Progetti: ricerca, apertura, duplicazione con registrazioni, eliminazione, barre/gruppi/clip e data aggiornamento.
- Player compatto: play/pausa, seek, salti ±1 barra, loop gruppo, barra corrente; si nasconde con tastiera aperta.
- Rimario offline italiano + inglesismi rap/trap, rime/assonanze per suono approssimato, conteggio reale, filtro sillabe e inserimento nella barra corrente.
- Assistente locale guidato onesto (non è AI), materiale del brano, versioni manuali, annulla/ripeti e autosave.

## Limiti onesti

- Attacchi automatici, BPM, sillabe e rime sono stime: in intro/tag/drop ambigui, fade lunghi, pickup, pause o voci molto effettate l'attacco può essere incerto o sbagliato. Controllare marker/sicurezza e correggere a mano; il marker manuale non viene sovrascritto.
- BPM da controllare a orecchio; rime non IPA.
- La qualità e la latenza della registrazione dipendono da telefono, microfono e WebView Android. Il monitoraggio può avere ritardo: usare cuffie e spegnerlo se crea eco/fischi.
- Nel loop di registrazione il passaggio tra una take e la successiva può avere un piccolo stacco dovuto a MediaRecorder.
- Dati solo locali: prima di disinstallare o cambiare telefono fare il backup completo. Il backup JSON con audio in base64 è più grande degli originali (~+33%).
- Export lunghi con molte tracce richiedono memoria: se il telefono è quasi pieno, liberare spazio ed esportare stem separati.
- Studio automatico è analisi locale, non cloud AI e non è identico a plugin commerciali a pagamento: qualità finale, latenza e comportamento del microfono vanno provati sul telefono e con la voce reale. Se la tonalità rilevata ha bassa sicurezza, sceglierla manualmente.

## Sviluppo e Android

```bash
npm install
npm test
npm run build
npm run preview
```

Nome visibile: **ZENO**. Package Android invariato: `app.sedici.rap`, database/formati interni Sedici invariati per aggiornare senza perdere dati/backup. Versione app 2.2.5; il workflow GitHub imposta `versionCode 11`, `versionName "2.2.5"`, copia i plugin nativi, scarica e verifica i modelli Vosk/UVR, aggiunge Vosk/ONNX Runtime e limita ABI a arm64-v8a e dichiara nel manifest `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS`. Capacitor chiede il permesso runtime quando la WebView richiede il microfono.

La chiave di firma non sta nel repository. Il workflow usa il secret opzionale `ANDROID_DEBUG_KEYSTORE_B64`; senza secret GitHub genera una chiave debug del runner. Per aggiornare sopra la 1.0.0 senza disinstallare, la firma deve coincidere con quella dell'APK installato: verificare prima della pubblicazione e, in caso contrario, far fare backup completo prima di un'eventuale reinstallazione.

## Struttura

- `src/App.tsx` — home, libreria beat, progetti e Traccia pronta
- `src/Remix.tsx` — import traccia, separazione, testo facoltativo, A/B, export e salvataggio progetto
- `src/alignment.ts` / `src/voskNative.ts` — forced alignment, gate anti-errore, allenamento e bridge Vosk
- `src/separation.ts` — MDX, metriche, cache/checkpoint bridge e progetto remix
- `native/android/.../SediciAlignmentPlugin.java` / `SediciSeparationPlugin.java` — plugin Capacitor nativi offline
- `src/Studio.tsx` — Beat / Scrivi / Registra / Strumenti, player e multitraccia
- `src/core.ts` — modello, parser testo libero, migrazione, rime, clip, backup v2/v1
- `src/audio.ts` — mix PCM grezzo/bypass, export WAV/MP3
- `src/attacks.ts` — timeline reale, riconoscimento beat/voce, ancore manuali/automatiche, snap e metronomo
- `src/studioFx.ts` — Studio automatico: pitch/nota per nota, tonalità, mix per traccia, master LUFS/limiter, render cacheabile
- `src/studioFx.test.ts` — test DSP sintetici Auto-Tune/tonalità/mix/master/bypass
- `src/files.ts` — download/condivisione file nativa
- `src/db.ts` — IndexedDB v4 (`beats`, `projects`, `versions`, `recordings`); profilo allenamento voce in localStorage per non bloccare un eventuale rollback
- `src/rimario.ts` — inglesismi curati e dataset italiano lazy
- `src/core.test.ts`, `src/attacks.test.ts`, `src/audit.test.ts` — parser/migrazione, attacchi, backup/dati corrotti e integrazione Auto-Tune
- `screenshots/v211-*.png` — screenshot mobile 390×844 attacchi/marker/mappa con dati di prova; `screenshots/v21-*.png` e `v2-*.png` — schermate precedenti


## ZENO 2.2.5 — stato sempre salvato e background

- Rientro esatto dopo cambio app, schermo spento o processo ucciso: schermata, progetto, testo/cursore/scroll, scelte, player/loop, Studio/plugin e Demo pronta vengono ripristinati dalla sessione locale.
- Produzione/separazione/render/export lunghi usano foreground service Android con notifica progresso sobria e Annulla; wake lock solo durante il job. Audio mai inviato online.
- Se Android uccide comunque il processo, demo/job/risultato/checkpoint sono in IndexedDB e la produzione riprende automaticamente dal punto salvato, riusando la cache separazione.
- Notifica separata “Traccia pronta” con nome progetto; tocco apre risultato/progetto. Notifiche anche per errore o conferma necessaria. Permesso notifiche chiesto al primo job; se negato la produzione continua.
- Registrazione protetta con take parziale salvata a chunk e recupero al rientro.

## Gate produzione severi (fatti vs ipotesi)

Verificati dai rifiuti: veto calo volume/pumping, stanza vuota, guerra/pasticcio, vuota/quasi uguale, parole distrutte, layer inudibili/coprenti, scala beat-only forzata, effetti inizio quartina/pad/return continuo su stem mischiato. A/B sempre a pari volume per sezione; misure non bastano.

Automatici in `src/qualityGate.ts`: anti-drop sezione/finestra 0,5 s, audibilità/mute layer, mono/fase, placement fine frase, routing stem pulito/mischiato/bleed severo, scala incerta non forzata (Auto-Tune forte cromatico finché tonalità non è confermata/manuale). Ducking quasi rimosso, lead dry davanti, spazio controllato/send, doppie/sporche/armonie calibrate.

Ipotesi numeriche altro Muse, non prove: doppie 6–8 dB sotto, ±6–7 cent, 11/17 ms, HP150–200; sporche 4–8 sotto HP200–300; armonie terza sopra 6–9 sotto, lower 4–6, ottava 3–6; throw fb30–40 HP400/LP4–6k; plate/predelay/delay per genere; bus GR1–3 dB; SnapTune strofe8ms/ritornello2ms. Preset trap/melodic/dark-emotional/R&B restano ipotesi: identità asciutta e orecchio vincono. LV2 desktop non assunto su Android.

## ZENO 2.2.5 — produzione online + fallback locale veloce
- Demo pronta: scelta cliccabile **Online · consigliato / Sul telefono · fallback**. Online = backend Vercel + Blob privato temporaneo + GitHub Actions repository privato; telefono solo upload/progresso/notifica/download/ascolto/modifiche. Istruzioni deploy: `online/DEPLOY-ONLINE.md`. Nessun token, PIN o indirizzo server da inserire nell'app; audio cancellato entro 24 ore.
- 19% spiegato: circa blocco 6/44 separazione MDX professionale; progresso ora vivo con heartbeat/fase/watchdog/checkpoint.
- Fallback locale: FFT float iterativa parallela, buffer diretti, bridge 512 KB, cache separazione in memoria, passate MDX sequenziali (batch +/- misurato più lento), stessa qualità professionale.
