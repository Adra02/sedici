# ZENO nativa Android 3.0.0

Rifatta da capo nativa: Kotlin + Jetpack Compose + AudioTrack/AudioRecord.
Niente WebView/Capacitor. Gratis/open source, nessun costo.

- Home: Blocco note + rimario / Registra ora / Demo già fatta
- Design Voloco: nero piatto, timeline Vocals 1-4 + Beat, catena 5 cerchi
  FX/Compressor/EQ/Echo/Reverb, Live Vocals, Key & Scale a ruote
- Auto-Tune e plugin solo sulla voce, parametri atomici: effetto dal
  blocco successivo (~12 ms) mentre suona. Beat mai processato.
- Play/pausa immediati (AudioTrack MODE_STREAM, thread writer dedicato)
- Demo già fatta: separazione voce/beat online esistente
  (zeno-online.vercel.app), download stem, ack dopo salvataggio
- Rimario offline 123.435 parole + inglesismi rap
- Aggiornamento automatico da GitHub releases Adra02/sedici,
  stessa firma/package (app.sedici.rap) per aggiornare sopra

Build: `./gradlew assembleDebug` (JDK 17, Android SDK 35) o GitHub Actions.
