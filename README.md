# Sedici 2.0.1 — beat, blocco note e voce grezza

App Android Capacitor personale e mobile-first. Flusso semplice: **prima il beat, poi il testo, poi la registrazione**. Beat, progetti, testi, tracce e registrazioni restano in locale sul dispositivo (IndexedDB). Nessun account, nessuna community, nessun costo, nessuna chiave API nel client e nessun invio online dei testi o delle voci.

## Editor blocco note

- Una sola area di testo libero è la fonte di verità: niente caselle fisse e niente quartine forzate.
- Ogni riga non vuota è una barra; una riga vuota separa un gruppo.
- Gruppi di qualsiasi dimensione: singola, coppia, terzina, quartina, gruppo da 5, sestina, gruppo da 7, ottava o più barre.
- `[Strofa]`, `[Ritornello]`, `Strofa:`, `Ritornello 2:` sono intestazioni e non occupano numeri di barra.
- Chip dei gruppi, barra corrente, sillabe stimate, Struttura e Focus derivano dal testo senza riscriverlo.
- Loop di gruppo con durata esatta di N barre. Import TXT/incolla con anteprima dei gruppi, aggiunta in coda o sostituzione con annulla.
- Migrazione automatica dei progetti 1.0.0 e lettura dei backup v1 senza perdere le barre scritte.

## Registra senza plugin

La voce resta grezza e naturale. **Non ci sono** Auto-Tune, EQ, compressore, gate, de-esser, saturazione, riverbero, delay, doubler artificiale, pulizia AI o mix/master automatico.

- 12 tracce predefinite (fino a 24): Voce principale, Doppia, Sporche, Adlib, Cori, Altra voce.
- Registrazione sul beat con conto 4 battiti, loop gruppo, punch-in/out, metronomo, testo/gruppo corrente, livello microfono, avviso clipping e avviso cuffie.
- Permesso microfono richiesto solo da Registra/Prova microfono/monitoraggio. Monitoraggio grezzo opzionale con avviso eco/feedback.
- Correzioni latenza manuale in millisecondi, salvata sul dispositivo.
- Take originali intoccabili in archivio separato; clip non distruttive con waveform, trascinamento, snap al battito, taglio inizio/fine, divisione al playhead, duplicazione, eliminazione con conferma, fade in/out.
- Volume, pan, mute e solo per traccia, con ascolto aggiornato durante la riproduzione; import audio esistente su traccia alla posizione del playhead.
- Scelta take: in loop resta attiva solo l'ultima take dello stesso giro; ogni clip può essere mutata/riattivata senza cancellare l'originale.
- Autosave locale e recupero di tracce/clip/take alla riapertura.

## Export reali

- Mix completo WAV e MP3 (beat + voci con volume/pan/fade/mute/solo/tagli).
- Sole voci WAV e MP3.
- Stem WAV separati per ogni traccia con clip.
- Testo TXT.
- Backup `.sedici.json` v2 completo: beat, testo libero, materiale, tracce, clip e registrazioni originali. L'import crea un nuovo progetto e non sovrascrive nulla; i backup v1 restano leggibili.

L'MP3 è codificato localmente con `@breezystack/lamejs` 1.2.7 (LGPL-3.0), caricato solo quando serve. Vedi `THIRD_PARTY_LICENSES.md`.

## Beat, progetti e strumenti

- Libreria beat personali: caricamento multiplo, deduplica SHA-256, waveform, durata, BPM stimato correggibile (anche ÷2/×2), tonalità manuale, attacco dell'1, volume/pan beat, ricerca, cartelle, tag, preferiti, rinomina, eliminazione con conferma e avviso progetti collegati.
- Progetti: ricerca, apertura, duplicazione con registrazioni, eliminazione, barre/gruppi/clip e data aggiornamento.
- Player compatto: play/pausa, seek, salti ±1 barra, loop gruppo, barra corrente; si nasconde con tastiera aperta.
- Rimario offline italiano + inglesismi rap/trap, rime/assonanze per suono approssimato, conteggio reale, filtro sillabe e inserimento nella barra corrente.
- Assistente locale guidato onesto (non è AI), materiale del brano, versioni manuali, annulla/ripeti e autosave.

## Limiti onesti

- BPM, sillabe e rime sono stime/approssimazioni: BPM da controllare a orecchio, rime non IPA.
- La qualità e la latenza della registrazione dipendono da telefono, microfono e WebView Android. Il monitoraggio può avere ritardo: usare cuffie e spegnerlo se crea eco/fischi.
- Nel loop di registrazione il passaggio tra una take e la successiva può avere un piccolo stacco dovuto a MediaRecorder.
- Dati solo locali: prima di disinstallare o cambiare telefono fare il backup completo. Il backup JSON con audio in base64 è più grande degli originali (~+33%).
- Export lunghi con molte tracce richiedono memoria: se il telefono è quasi pieno, liberare spazio ed esportare stem separati.

## Sviluppo e Android

```bash
npm install
npm test
npm run build
npm run preview
```

Package Android invariato: `app.sedici.rap`. Versione app 2.0.0; il workflow GitHub imposta `versionCode 2`, `versionName "2.0.0"` e dichiara nel manifest `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS`. Capacitor chiede il permesso runtime quando la WebView richiede il microfono.

La chiave di firma non sta nel repository. Il workflow usa il secret opzionale `ANDROID_DEBUG_KEYSTORE_B64`; senza secret GitHub genera una chiave debug del runner. Per aggiornare sopra la 1.0.0 senza disinstallare, la firma deve coincidere con quella dell'APK installato: verificare prima della pubblicazione e, in caso contrario, far fare backup completo prima di un'eventuale reinstallazione.

## Struttura

- `src/App.tsx` — home, libreria beat e progetti
- `src/Studio.tsx` — Beat / Scrivi / Registra / Strumenti, player e multitraccia
- `src/core.ts` — modello, parser testo libero, migrazione, rime, clip, backup v2/v1
- `src/audio.ts` — mix grezzo PCM, export WAV/MP3
- `src/files.ts` — download/condivisione file nativa
- `src/db.ts` — IndexedDB v4 (`beats`, `projects`, `versions`, `recordings`)
- `src/rimario.ts` — inglesismi curati e dataset italiano lazy
- `src/core.test.ts` — test parser/migrazione/audio/export/backup
- `screenshots/v2-*.png` — screenshot mobile 390×844 con dati di prova
