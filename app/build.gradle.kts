import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val zenoLocal = Properties().apply {
    val cfg = rootProject.file("local.properties")
    if (cfg.isFile) cfg.inputStream().use { load(it) }
}
fun zenoCfg(name: String): String =
    (zenoLocal.getProperty(name) ?: System.getenv(name) ?: "")
        .replace("\\", "\\\\").replace("\"", "\\\"")
val supabaseUrl = zenoCfg("SUPABASE_URL")
val supabaseAnonKey = zenoCfg("SUPABASE_ANON_KEY")
    .ifBlank { zenoCfg("SUPABASE_PUBLISHABLE_KEY") }
require(supabaseUrl.startsWith("https://") && !supabaseUrl.contains("YOUR_PROJECT")) {
    "SUPABASE_URL must be configured in local.properties or the environment."
}
require(supabaseAnonKey.isNotBlank() && !supabaseAnonKey.contains("YOUR_SUPABASE")) {
    "Set SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY) in local.properties or the environment."
}

android {
    namespace = "app.zeno"
    compileSdk = 35
    defaultConfig {
        applicationId = "app.sedici.rap"
        minSdk = 26
        targetSdk = 35
        versionCode = 62
        versionName = "3.1.34"
        buildConfigField("String", "SUPABASE_URL", "\"$supabaseUrl\"")
        buildConfigField("String", "SUPABASE_ANON_KEY", "\"$supabaseAnonKey\"")
    }
    signingConfigs {
        create("stableDebug") {
            storeFile = file("../ci/debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }
    buildTypes {
        release { isMinifyEnabled = false; signingConfig = signingConfigs.getByName("stableDebug") }
        debug { isMinifyEnabled = false; signingConfig = signingConfigs.getByName("stableDebug") }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true }
    testOptions {
        unitTests {
            isReturnDefaultValues = true
            // JUnit 5 (Jupiter) for the sync merge rules; Vintage keeps the
            // existing JUnit 4 tests running on the same platform.
            all { it.useJUnitPlatform() }
        }
    }
    packaging { resources { excludes += "/META-INF/{AL2.0,LGPL2.1}" } }
}
dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation(platform("org.junit:junit-bom:5.10.2"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.vintage:junit-vintage-engine")
}
