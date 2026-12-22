# Consegna per Muse — Sedici completata in locale

Copia di lavoro: `~/workspace/projects/sedici`. Originale Claude in `~/workspace/projects/sedici-claude/...` non modificato. GitHub/Vercel/deploy/APK NON fatti qui: li gestisce l'agente principale.

## Cosa è stato completato/corretto

- Rimossi davvero `src/dsp/` e riferimenti a registrazione/microfono/take/Auto-Tune/effetti/export audio/Flow/Prova/community. Migrazione IndexedDB v3 elimina lo store `takes`.
- Libreria beat completa: ricerca, filtro cartella, preferiti, rinomina, cartella/tag modificabili, eliminazione sicura con conferma e avviso progetti collegati.
- Progetti: ricerca, duplica, elimina, progressi, aggiornamento.
- Editor Scrivi/Struttura/Focus, metronomo allineato BPM/offset, loop quartina, waveform/seek/salti barre, attacco dell'1.
- Import testo solo dentro progetto con beat già scelto: anteprima sezioni/quartine, aggiungi in coda o sostituisci con conferma/annulla.
- Materiale del brano (filo/immagini/direzioni/frasi/note).
- Assistente locale guidato onesto: dichiara di non essere AI, usa materiale/sillabe/struttura/rimario, nessun invio online, nessuna chiave API nel client.
- Rimario offline reale: 123.435 parole indicizzate nella build verificata (123.143 italiane da `an-array-of-italian-words` 1.2.0 MIT + inglesismi rap/trap curati deduplicati), rime/assonanze per suono approssimato, filtro sillabe, toggle inglesismi, fonte/licenza in UI e `THIRD_PARTY_LICENSES.md`.
- Backup export/import progetto+beat (`.sedici.json`), export/condivisione TXT, versioni salva/ripristina/elimina, annulla/ripeti, autosave locale con stato.
- Design mobile-first scuro premium coerente, player sticky compatto, font di sistema (nessuna dipendenza font online), favicon inline.
- Aggiunta dipendenza ufficiale `@capacitor/filesystem` per condividere il backup come file su Android; dataset rimario fissato a versione esatta 1.2.0.

## Verifiche

- `npm test` → 9/9 superati.
- `npm run build` → superata; unico avviso chunk rimario lazy ~1,42 MB (gzip ~549 kB).
- Preview locale `http://127.0.0.1:4173/` + Chrome headless 390×844 con beat/progetto di prova seminati in IndexedDB locale: home, libreria, editor, rimario con conteggio reale, Struttura e Focus OK, zero errori console dopo favicon.
- Screenshot: `screenshots/home-mobile.png`, `screenshots/libreria-mobile.png`, `screenshots/editor-mobile.png`, `screenshots/rimario-mobile.png`.

## Limiti residui da dichiarare

- BPM stimato da correggere a orecchio; tonalità manuale; sillabe/rime approssimate, non IPA.
- Dataset italiano con forme rare/troncate; scelta rime sempre dell'utente.
- Loop via elemento audio con possibile piccolo stacco.
- Dati solo locali: backup necessario prima di disinstallare/cambiare telefono; backup base64 più grande del beat.
- APK, installazione e uso su Android vero non verificati in questo compito.
