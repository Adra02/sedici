# Sedici — studio di scrittura sul beat (Android Capacitor)

App personale, mobile-first, senza registrazione: prima si carica/sceglie il beat, poi si scrive il testo in sezioni, quartine e barre. Beat, progetti, materiale e versioni restano in locale sul dispositivo (IndexedDB). Nessuna chiave API nel client e nessun invio online dei testi.

## Funzioni reali

- **Libreria beat**: caricamento multiplo dei beat personali (deduplica SHA-256), waveform, durata, stima BPM correggibile, ricerca per nome/cartella/tag/BPM, filtro cartella, preferiti, rinomina, cartella e tag modificabili, eliminazione con conferma esplicita (se il beat è usato, avvisa ed elimina anche progetti/versioni collegati solo dopo conferma).
- **Progetti**: ricerca, apertura, duplicazione, eliminazione (il beat resta), avanzamento barre, data aggiornamento. Un progetto nasce sempre da un beat.
- **Editor Scrivi / Struttura / Focus**: sezioni (Intro, Strofa, Pre-ritornello, Ritornello, Bridge, Outro o nomi liberi), quartine, barre numerate, sillabe stimate, rime finali colorate per suono approssimato, duplicazione/spostamento/eliminazione sezioni e quartine, panoramica struttura con progressi, Focus su una quartina con navigazione.
- **Player e metronomo**: waveform cliccabile, seek, salti ±1/±4 barre, attacco dell'1, loop per quartina, volume beat, metronomo Web Audio allineato a BPM/offset con accento sulla prima battuta e volume click separato; funziona anche da solo senza play.
- **Import testo dopo il beat**: incolla o carica TXT, anteprima con sezioni/quartine riconosciute (`[Strofa]`, `Ritornello:` ecc.), aggiunta in coda o sostituzione con conferma e annulla.
- **Materiale del brano**: filo, immagini, direzioni, frasi/punchline e note, salvati col progetto.
- **Assistente locale guidato**: non è un'AI e non scrive al posto dell'utente; usa materiale, misura sillabe, struttura, finali ripetuti e rimario, tutto sul dispositivo.
- **Rimario offline**: indice reale mostrato in app (123.435 parole nella build verificata: 123.143 italiane indicizzate dal pacchetto MIT `an-array-of-italian-words` 1.2.0 + inglesismi rap/trap curati in `src/rimario.ts`, deduplicati). Rime e assonanze per suono approssimato (es. cuore/amore, night/light), filtro sillabe, inclusione/esclusione inglesismi, inserimento nella barra selezionata con annulla. Fonte/licenza in `THIRD_PARTY_LICENSES.md` e nel pannello Rimario. Il dataset si carica solo aprendo Rimario/Assistente.
- **Salvataggio e versioni**: autosave locale con stato visibile, annulla/ripeti, versioni salvate/ripristinate/eliminate.
- **Export/backup**: testo TXT (condivisione nativa su Android), backup `.sedici.json` con progetto + beat incorporato, import backup dalla scheda Progetti (crea un nuovo progetto, non sovrascrive; beat già presente viene riusato). Su Android il backup viene scritto in cache e condiviso come file tramite Capacitor Filesystem + Share.

## Tolto su richiesta (non reintrodurre)

Registrazione, microfono, take, Auto-Tune, effetti, export audio, modalità Flow, modalità Prova, community/Discovery. Il vecchio codice `src/dsp` è stato eliminato e lo store IndexedDB `takes` viene rimosso nella migrazione alla versione 3 del database.

## Limiti onesti

- Stima BPM automatica: può sbagliare (anche doppio/metà); va controllata a orecchio e corretta. Tonalità manuale.
- Sillabe e rime per suono sono approssimazioni utili per scrivere, non analisi fonetica IPA: accenti irregolari e pronunce inglesi particolari possono dare risultati imperfetti.
- Il dataset italiano contiene anche forme rare/troncate; il rimario mostra rime e assonanze, la scelta resta dell'utente.
- Loop quartina tramite elemento audio: possibile piccolo stacco a seconda di dispositivo/formato.
- Dati solo locali: disinstallare l'app o cancellare i dati può perdere beat/progetti; usare il backup progetto+beat.
- Backup JSON con beat in base64: file più grande del beat originale (~+33%).
- APK e comportamento su telefono Android vero non verificati in questa copia di lavoro: li gestisce l'agente principale (GitHub/Vercel/APK fuori da questo compito).

## Sviluppo

```bash
npm install
npm test
npm run build
npm run preview
```

Android (Capacitor): `npm run android:sync` dopo `npx cap add android`. Il workflow `.github/workflows/android.yml` resta quello della consegna originale.

## Struttura

- `src/App.tsx` interfaccia libreria/progetti/editor/player/pannelli
- `src/core.ts` modello, analisi BPM/waveform, rime per suono, import testo, assistente locale, backup, filtri
- `src/rimario.ts` inglesismi curati e caricamento lazy del dataset italiano
- `src/db.ts` IndexedDB (beats/projects/versions, migrazione che elimina `takes`)
- `src/core.test.ts` test Vitest
- `screenshots/` screenshot mobile 390×844 della preview locale con dati di prova

## Controlli eseguiti

- `npm test`: 9/9 test superati (BPM sintetico, sillabe/barre/testo, rime italiane per suono, rimario inglesismi/filtri, import testo, assistente locale, backup giro completo/validazione, filtri/duplicazione).
- `npm run build`: superata (TypeScript + Vite). Avviso noto: chunk dataset rimario ~1,42 MB (gzip ~549 kB), caricato lazy solo per Rimario/Assistente.
- Preview locale + Chrome headless mobile 390×844: home, libreria con beat di prova, editor, rimario (conteggio reale 123.435), Struttura e Focus verificati senza errori console. Screenshot in `screenshots/`.
