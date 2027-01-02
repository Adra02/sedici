# Zeno Start Android

App Android nativa Kotlin + Jetpack Compose. Versione corrente **3.1.34** (versionCode 62), con account Google condiviso e sincronizzazione progetti.

Le funzioni locali esistenti di note, beat, picker, condivisione e aggiornamento app sono mantenute.

## Build

- JDK 17
- Gradle 8.9
- Android SDK Platform 35 e Build Tools 35.0.0
- `minSdk 26`, `targetSdk 35`

Da questa cartella, con Gradle 8.9, JDK 17 e Android SDK Platform 35:

```bash
gradle :app:testDebugUnitTest :app:assembleRelease --console=plain
```

La build richiede `SUPABASE_URL` e `SUPABASE_ANON_KEY` (oppure `SUPABASE_PUBLISHABLE_KEY`) in `local.properties` o nell'ambiente. L'APK release non-debug viene creato in `app/build/outputs/apk/release/app-release.apk`; conserva la firma storica per aggiornare le installazioni esistenti.

## Supabase / Google

Copia `local.properties.example` in `local.properties` e compila `SUPABASE_URL` e `SUPABASE_ANON_KEY`. Il file locale è ignorato da Git. Usa soltanto la chiave pubblica anon/publishable; mai `service_role` o il Client Secret Google.

Unico redirect OAuth mobile: `app.sedici.rap://auth-callback`. Il provider configurato nel progetto Supabase deve essere esclusivamente Google.
