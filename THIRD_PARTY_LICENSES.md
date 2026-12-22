# Licenze di terze parti

## Rimario italiano

- Pacchetto: `an-array-of-italian-words` versione 1.2.0
- Autore: hexapode
- Repository: https://github.com/hexapode/an-array-of-italian-words
- Licenza dichiarata nel pacchetto: MIT

Il pacchetto contiene 123.620 voci; ZENO indicizza le voci di almeno 3 lettere dopo pulizia e deduplica (123.143 voci italiane) e aggiunge una lista curata di inglesismi rap/trap scritta per questo progetto. Il conteggio mostrato nell'app è calcolato sull'indice reale caricato sul dispositivo (123.435 parole nella verifica V2).

Testo MIT (riassunto operativo): è consentito usare, copiare, modificare e distribuire il software/dataset mantenendo l'avviso di copyright e la licenza; il materiale è fornito "così com'è", senza garanzie.

## Inglesismi rap/trap

Lista curata in `src/rimario.ts` per questo progetto; nessuna fonte esterna copiata.

## Codifica MP3

- Pacchetto: `@breezystack/lamejs` versione 1.2.7
- Scopo: codifica MP3 locale dell'export mix/sole voci
- Licenza dichiarata nel pacchetto: LGPL-3.0
- Progetto LAME: https://lame.sourceforge.io/ (sito storico indicato nel file LICENSE del pacchetto: lame.sourceforge.net)

Il pacchetto è usato senza modifiche come libreria separata caricata dinamicamente solo per l'export MP3. Il suo file `LICENSE` resta nel pacchetto npm e il codice sorgente dell'app è nel repository pubblico del progetto (nome visibile ZENO, package legacy Sedici).

## Studio automatico DSP

Il motore in `src/studioFx.ts` è codice locale del progetto ZENO: analisi pitch YIN, segmentazione note, TD-PSOLA, gate/de-esser/EQ/compressione/saturazione/delay/riverbero, loudness e limiter sono implementati nel repository, adattando e migliorando la prima bozza DSP del progetto. Nessuna libreria DSP aggiuntiva, nessun plugin commerciale o crackato, nessun servizio cloud e nessun costo.


## Riconoscimento parole offline Vosk

- Modello: `vosk-model-small-it-0.22`, circa 48 MB zip / 91,3 MB scompattato
- Fonte ufficiale: https://alphacephei.com/vosk/models/vosk-model-small-it-0.22.zip
- SHA-256 zip verificato in CI: `9ec65e75861d1c6c2e457cccd932705340dcdf233f5b239f00733b4de0bf3267`
- Licenza modello/codice: Apache-2.0
- Runtime Android: `com.alphacephei:vosk-android:0.3.75`
- WER dichiarato per il modello small italiano: 16.88 CV test, 25.87 MLS, 17.01 mTEDx; ZENO lo vincola al testo noto e blocca i conflitti invece di fingere certezza.

## Separazione beat/voce UVR-MDX-NET

- Modello: `UVR-MDX-NET-Voc_FT.onnx`, 66.762.490 byte
- Fonte: https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx
- SHA-256 verificato in CI e sul telefono: `534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111`
- Licenza/attribuzione: MIT, con credito a Ultimate Vocal Remover (UVR) e ai suoi sviluppatori Anjok07 e aufr33; architettura MDX-Net di KUIELab (Woosung Choi e collaboratori), MIT.
- Parametri: 44,1 kHz stereo, n_fft 7680, hop 1024, dim_f 3072, dim_t 256, compensate 1.021, stem primario Vocals.
- Runtime: Microsoft ONNX Runtime Android `com.microsoft.onnxruntime:onnxruntime-android:1.24.3`, MIT.


## Caveat licenza pesi separazione

Per UVR-MDX-NET Voc FT non è stata trovata una dichiarazione ufficiale specifica e inequivocabile che i pesi siano MIT/redistribuibili: il README UVR limita MIT al codice e rimanda ai singoli modelli. Molte fonti secondarie lo etichettano MIT con attribuzione, ma per distribuzione pubblica ampia serve chiarimento o sostituzione con un modello dai pesi dichiarati MIT dall’autore, ad esempio SCNet int8 ONNX da valutare con A/B e benchmark Android reale.


## Capacitor e runtime web

- Pacchetti: `@capacitor/core`, `@capacitor/android`, `@capacitor/cli` e `@capacitor/assets` in CI.
- Licenza: MIT, Ionic/Capacitor contributors.
- Uso: WebView Android, bridge plugin nativi locali e generazione icone/splash in CI.
- Nessun servizio cloud Capacitor viene usato per audio, testo o progetti.

## Nota licenze nell’APK

Il workflow copia questo file in `assets/licenses/THIRD_PARTY_LICENSES.md` dentro l’APK e ne verifica la presenza. Resta il caveat sopra sui pesi UVR-MDX-NET per distribuzione pubblica ampia.
