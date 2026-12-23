# ZENO — Modulo DSP nativo (Kotlin, nessuna dipendenza oltre Android SDK)

Package `app.zeno.audio`. Min SDK 26. Niente UI qui dentro.
`AudioInterfaces.kt` è il contratto UI↔motore: questo modulo fornisce il
motore DSP (`ZenoAudioEngine` beat+voce) su cui costruire l'adattatore
`AudioEngine` multitrack.

## File

| File | Cosa fa |
|---|---|
| `PcmAudio.kt` | Audio in memoria (Float interleaved mono/stereo), resample sinc, conversione canali |
| `Params.kt` | `MusicalKey`, `Scale`, `AutoTuneParams`, `FxParams` (immutabili, con clamp) |
| `Pitch.kt` | Pitch detect YIN + quantizzazione su key/scala (logica pura) |
| `AutoTune.kt` | Auto-Tune streaming: YIN ogni 256 campioni + pitch-shift PSOLA |
| `FxChain.kt` | FX stereo streaming: gain → passa-alto → EQ 3 bande → compressore → echo → riverbero Schroeder → limiter morbido |
| `VoiceProcessor.kt` | Voce mono → Auto-Tune → FX stereo, a blocchi o offline con coda |
| `AudioDecoder.kt` | Decode mp3/m4a/ogg/flac/wav → PCM via MediaExtractor+MediaCodec (bloccante) |
| `WavIo.kt` | Scrittura WAV 16-bit, lettura WAV 16/24-bit e float32 |
| `VoiceRecorder.kt` | Registrazione mono Float via AudioRecord (VOICE_PERFORMANCE da API 29) |
| `ZenoAudioEngine.kt` | Playback AudioTrack beat+voce separati, trasporto, registrazione su beat, export mix |

## Uso rapido

```kotlin
val engine = ZenoAudioEngine()              // 44.1 kHz
val recorder = VoiceRecorder()

// Carica beat e voce (decode bloccante: thread di background)
engine.setBeat(AudioDecoder.decodeUri(context, beatUri))
engine.setVoice(AudioDecoder.decodeUri(context, voiceUri))

// Parametri: aggiornabili mentre suona, effetto dal blocco successivo (~12 ms)
engine.updateAutoTune(AutoTuneParams(
    key = MusicalKey.A, scale = Scale.MINOR_NATURAL,
    amount = 1f, hard = true, retuneMs = 0f,   // effetto secco
))
engine.updateFx(FxParams(echoMix = 0.25f, echoTimeMs = 375f, reverbMix = 0.2f))

engine.play()          // immediato
engine.pause()         // immediato, posizione conservata
engine.seekToMs(30_000)
engine.positionMs; engine.durationMs; engine.isPlaying
engine.currentVoiceFreqHz   // nota rilevata, per la UI (0 = non intonato)
engine.onEnded = { /* thread audio: post sulla UI */ }

// Registra sopra il beat (serve permesso RECORD_AUDIO già concesso)
engine.startTake(recorder) { peak -> /* meter, thread registrazione */ }
val voice = engine.stopTake(recorder, trimMs = 0)  // trim = latenza dispositivo

// Export mix WAV: beat intoccato + voce processata + coda FX (bloccante)
engine.exportWav(File(context.getExternalFilesDir(null), "mix.wav"))

engine.release()
```

## Regole del modulo

- **Beat mai processato**: solo `beatGain` (default 1.0) e somma. Nel mix
  offline senza voce l'uscita è identica al beat campione per campione
  (verificato da test). Clamp solo sopra 0 dBFS.
- **Auto-Tune e FX solo sulla voce.** Parametri immutabili passati con
  `updateAutoTune()`/`updateFx()`: scambio atomico (`AtomicReference`),
  nessun riavvio, nessun click di stato.
- **Latenza Auto-Tune** 2048 campioni (~46 ms): compensata dal motore
  leggendo la voce in anticipo con pre-roll a ogni seek, voce e beat
  restano allineati. Anche `VoiceProcessor.processAll` compensa.
- **Hard vs Natural**: hard = aggancio pieno alla nota, retune effettivo
  ≤ 8 ms (effetto robotico); natural = correzione scalata da `amount` e
  limitata a 70 cent, retune come impostato. `amount` 0..1, `retuneMs`
  0 = istantaneo.
- **Consonanti/silenzio** (YIN non intonato): nessuna correzione, voce
  passa pulita.
- Play/pausa rispondono subito: il rendering avviene in un thread writer
  dedicato, blocchi da 512 frame, `AudioTrack` MODE_STREAM float stereo,
  low-latency da API 26.
- `loopBeat = true`: il beat gira in loop e la riproduzione non finisce
  da sola. `voiceMuted` silenzia la voce in playback (usato in take).
- Decode, `renderMixOffline`, `exportWav` sono **bloccanti**: mai sul
  thread UI.
- **NaN/Inf mai nel DSP**: parametri clampati con fallback, campioni non
  finiti azzerati ai confini (decode, recorder, Auto-Tune, FX, WAV out).
  Un solo NaN prima avvelenava echo/riverbero/compressore per sempre e
  faceva fallire l'export.
- **WAV** riconosciuti dai magic byte (anche da Uri): lettura streaming,
  PCM 8/16/24/32, float32/64, WAVE_FORMAT_EXTENSIBLE, `data` prima di
  `fmt `. File malformati = errore pulito, mai loop infiniti. Decode
  MediaCodec con timeout anti-stallo e downmix corretto oltre 2 canali.
- **Recorder**: ripiego reale VOICE_PERFORMANCE → MIC, start/stop
  sincronizzati, nessun AudioRecord lasciato aperto in caso di errore.
- `PcmAudio` è immutabile: conversioni già nel formato giusto non copiano
  (niente copie da 60 MB a ogni passaggio). Resample con cache dei
  coefficienti per fase: import 48 kHz → 44,1 kHz di un brano intero
  non blocca più per decine di secondi.

## Limiti onesti

- YIN è monofonico: funziona sulla voce singola, non su cori/beat.
  Range utile ~60–1000 Hz.
- PSOLA preserva le formanti; correzioni oltre ±4 semitoni sono limitate
  per sicurezza (la nota più vicina in scala è sempre entro pochi semitoni).
- Riverbero/echo sono algoritmici semplici (Schroeder / delay con
  feedback filtrato): buoni per demo, non convoluzione.
- La latenza di registrazione varia per dispositivo: `stopTake(trimMs)`
  per allinearla a mano se serve.
- Memoria: beat e voce stanno interi in RAM come Float (un brano da
  3 minuti stereo ≈ 63 MB, voce mono ≈ 32 MB). Per brani lunghi su
  telefoni deboli valutare in futuro lo streaming da file.

## Test logica pura

`app/src/test/java/app/zeno/audio/DspPureTest.kt` — nessun JUnit, solo
`main()` con assert: YIN, quantizzazione scala, Auto-Tune su/giu/armonico
(240→246,8 Hz misurati), echo, compressore, resample, WAV roundtrip,
beat intoccato nel mix, parametri atomici.

```bash
kotlinc -cp "$ANDROID_HOME/platforms/android-35/android.jar" -d /tmp/zeno-dsp.jar \
  app/src/main/java/app/zeno/audio/*.kt \
  app/src/test/java/app/zeno/audio/DspPureTest.kt
java -cp "/tmp/zeno-dsp.jar:$KOTLIN_HOME/lib/kotlin-stdlib.jar:$ANDROID_HOME/platforms/android-35/android.jar" \
  app.zeno.audio.DspPureTestKt
```

Verificato il 2026-12-23 con kotlinc 2.0.21 + android.jar API 34:
compilazione pulita e tutti i controlli passati. Playback/registrazione
veri (AudioTrack/AudioRecord/MediaCodec) vanno provati su dispositivo o
emulatore: qui non sono eseguibili.
