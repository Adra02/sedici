# Licenze di terze parti

## Rimario italiano

- Pacchetto: `an-array-of-italian-words` versione 1.2.0
- Autore: hexapode
- Repository: https://github.com/hexapode/an-array-of-italian-words
- Licenza dichiarata nel pacchetto: MIT

Il pacchetto contiene 123.620 voci; Sedici indicizza le voci di almeno 3 lettere dopo pulizia e deduplica (123.143 voci italiane) e aggiunge una lista curata di inglesismi rap/trap scritta per questo progetto. Il conteggio mostrato nell'app è calcolato sull'indice reale caricato sul dispositivo (123.435 parole nella verifica V2).

Testo MIT (riassunto operativo): è consentito usare, copiare, modificare e distribuire il software/dataset mantenendo l'avviso di copyright e la licenza; il materiale è fornito "così com'è", senza garanzie.

## Inglesismi rap/trap

Lista curata in `src/rimario.ts` per questo progetto; nessuna fonte esterna copiata.

## Codifica MP3

- Pacchetto: `@breezystack/lamejs` versione 1.2.7
- Scopo: codifica MP3 locale dell'export mix/sole voci
- Licenza dichiarata nel pacchetto: LGPL-3.0
- Progetto LAME: https://lame.sourceforge.io/ (sito storico indicato nel file LICENSE del pacchetto: lame.sourceforge.net)

Il pacchetto è usato senza modifiche come libreria separata caricata dinamicamente solo per l'export MP3. Il suo file `LICENSE` resta nel pacchetto npm e il codice sorgente dell'app è nel repository pubblico Sedici.

## Studio automatico DSP

Il motore in `src/studioFx.ts` è codice locale del progetto Sedici: analisi pitch YIN, segmentazione note, TD-PSOLA, gate/de-esser/EQ/compressione/saturazione/delay/riverbero, loudness e limiter sono implementati nel repository, adattando e migliorando la prima bozza DSP del progetto. Nessuna libreria DSP aggiuntiva, nessun plugin commerciale o crackato, nessun servizio cloud e nessun costo.
