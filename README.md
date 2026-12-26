# Zeno Start Android

App Android nativa Kotlin + Jetpack Compose. La base di partenza è Zeno Start 3.1.27; questo pacchetto porta il codice a **3.1.28** per aggiungere account Google condiviso e sincronizzazione progetti.

Le funzioni locali esistenti di note, beat, picker, condivisione e aggiornamento app sono mantenute.

## Build

- JDK 17
- Gradle 8.9
- Android SDK Platform 35 e Build Tools 35.0.0
- `minSdk 26`, `targetSdk 35`

Da questa cartella, con Gradle 8.9 disponibile nel PATH:

```bash
gradle :app:testDebugUnitTest :app:assembleDebug --console=plain
```

L'APK debug viene creato in `app/build/outputs/apk/debug/app-debug.apk`.

## Supabase / Google

Copia `local.properties.example` in `local.properties` e compila `SUPABASE_URL` e `SUPABASE_ANON_KEY`. Il file locale è ignorato da Git. Usa soltanto la chiave pubblica anon/publishable; mai `service_role` o il Client Secret Google.

Unico redirect OAuth mobile: `app.sedici.rap://auth-callback`. Il provider configurato nel progetto Supabase deve essere esclusivamente Google.
