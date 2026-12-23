package app.zeno

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import app.zeno.audio.AudioEngine
import app.zeno.data.ZenoData
import app.zeno.data.createZenoData
import app.zeno.ui.ZenoApp

/**
 * Ingresso ZENO: motore vero ([EngineAdapter]) + data layer
 * ([createZenoData]) collegati alla UI Compose ([ZenoApp]).
 *
 * Motore e dati sopravvivono alla rotazione (istanza trattenuta):
 * il progetto aperto non si perde girando il telefono. Vengono
 * rilasciati solo quando l'Activity finisce davvero.
 */
class MainActivity : ComponentActivity() {

    private lateinit var engine: AudioEngine
    private lateinit var data: ZenoData

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { /* Esito gestito dal motore: senza microfono, registrare mostra l'errore. */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        engine = retainedEngine ?: EngineAdapter(applicationContext)
            .also { retainedEngine = it }
        data = retainedData ?: createZenoData(applicationContext)
            .also { retainedData = it }

        requestRuntimePermissions()

        val versionName = runCatching {
            packageManager.getPackageInfo(packageName, 0).versionName
        }.getOrNull() ?: "3.0.0"

        setContent {
            ZenoApp(engine = engine, data = data, versionName = versionName)
        }
    }

    /** RECORD_AUDIO per registrare, POST_NOTIFICATIONS (API 33+) per gli avvisi. */
    private fun requestRuntimePermissions() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
        }
    }

    override fun onDestroy() {
        if (isFinishing) {
            retainedEngine?.release()
            retainedEngine = null
            retainedData = null
        }
        super.onDestroy()
    }

    private companion object {
        var retainedEngine: AudioEngine? = null
        var retainedData: ZenoData? = null
    }
}
