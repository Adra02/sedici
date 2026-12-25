package app.zeno.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Implementazioni delle interfacce di [DataInterfaces] + factory unica.
 * La UI dipende solo da [ZenoData].
 */

/**
 * Blocco note a testo unico (contratto UI): file in filesDir, scrittura
 * atomica con backup, debounce 400 ms su thread dedicato: [saveNote] non
 * blocca mai la UI anche se chiamata a ogni tasto. [loadNote] legge da
 * disco (file piccolo, ok anche dal main thread alla prima composizione);
 * se c'è una scrittura in attesa ritorna il testo più recente in memoria.
 */
class FileNotesRepository(context: Context) : NotesRepository {
    private val dir = File(context.applicationContext.filesDir, "zeno-data").apply { mkdirs() }
    private val file = File(dir, "blocco-note.txt")
    private val backup = File(dir, "blocco-note.txt.bak")
    private val scheduler: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "zeno-notes").apply { isDaemon = true }
        }
    private val lock = Any()
    private val writeLock = Any()
    @Volatile private var pendingText: String? = null
    private var pendingWrite: ScheduledFuture<*>? = null

    override fun loadNote(): String {
        pendingText?.let { return it }
        return read(file) ?: read(backup) ?: ""
    }

    override fun saveNote(text: String) {
        synchronized(lock) {
            pendingText = text
            pendingWrite?.cancel(false)
            pendingWrite = scheduler.schedule({ flush() }, 400, TimeUnit.MILLISECONDS)
        }
    }

    /** Scrive subito l'eventuale testo in attesa (es. onPause dell'activity). */
    fun flush() {
        val text: String
        synchronized(lock) {
            text = pendingText ?: return
            pendingWrite?.cancel(false)
            pendingWrite = null
        }
        synchronized(writeLock) { writeAtomically(text) }
        synchronized(lock) { if (pendingText == text) pendingText = null }
    }

    private fun read(f: File): String? =
        if (f.isFile) runCatching { f.readText(Charsets.UTF_8) }.getOrNull() else null

    private fun writeAtomically(text: String) {
        runCatching {
            val tmp = File(dir, "blocco-note.txt.tmp")
            FileOutputStream(tmp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.fd.sync()
            }
            // Rename atomico sopra il file vero; il backup si aggiorna DOPO,
            // cosi' un testo cancellato tutto non risorge dal backup e un
            // crash a meta' copia non lascia il backup come unica copia vecchia.
            if (!tmp.renameTo(file)) { tmp.copyTo(file, overwrite = true); tmp.delete() }
            runCatching { file.copyTo(backup, overwrite = true) }
        }
    }
}

/**
 * Rimario per la UI: shard per chiave su thread dedicato, risposte
 * istantanee con rime perfette e imperfette separate come cercarime.it,
 * inglesismi inclusi. Callback sul thread principale.
 */
class OfflineRhymingDictionary(context: Context) : RhymingDictionary {
    private val appContext = context.applicationContext
    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "zeno-rimario").apply { isDaemon = true }
    }

    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val cache=java.util.concurrent.ConcurrentHashMap<String,RhymeSections>()
    private val generation=java.util.concurrent.atomic.AtomicInteger(0)
    override fun rhymesFor(word: String, onResult: (RhymeSections) -> Unit) {
        val gen=generation.incrementAndGet(); val key=word.lowercase()
        // Callback sempre sul thread principale: la UI non deve mai
        // ricevere risultati da un thread worker.
        cache[key]?.let{mainHandler.post{onResult(it)};return}
        executor.execute { if(gen!=generation.get())return@execute
            val sections=try{val r=Rimario.load(appContext).search(word);RhymeSections(r.perfect,r.imperfect)}catch(_:Throwable){null}
            // Un errore di lettura non va in cache: la prossima ricerca riprova.
            if(sections!=null)cache[key]=sections
            if(gen==generation.get())mainHandler.post{onResult(sections?:RhymeSections())}
        }
    }

    /** Precarica l'indice in background (es. all'avvio) per risposte immediate. */
    fun preload() {
        executor.execute { runCatching { Rimario.load(appContext) } }
    }
}

/** Stato connessione via ConnectivityManager (minSdk 26: callback di rete). */
class AndroidConnectivityMonitor(context: Context) : ConnectivityMonitor {
    private val cm = context.applicationContext
        .getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val listeners = mutableSetOf<() -> Unit>()
    private val lock = Any()

    @Volatile
    override var isOnline: Boolean = currentOnline()
        private set

    init {
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        runCatching {
            cm.registerNetworkCallback(request, object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = update()
                override fun onLost(network: Network) = update()
                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = update()
            })
        }
    }

    private fun currentOnline(): Boolean = runCatching {
        val network = cm.activeNetwork ?: return@runCatching false
        val caps = cm.getNetworkCapabilities(network) ?: return@runCatching false
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }.getOrDefault(false)

    private fun update() {
        val now = currentOnline()
        val toNotify: List<() -> Unit>
        synchronized(lock) {
            if (now == isOnline) return
            isOnline = now
            toNotify = listeners.toList()
        }
        toNotify.forEach { runCatching { it() } }
    }

    override fun addListener(listener: () -> Unit) {
        synchronized(lock) { listeners += listener }
    }

    override fun removeListener(listener: () -> Unit) {
        synchronized(lock) { listeners -= listener }
    }
}

/** Crea tutte le dipendenze dati per la UI, già collegate alle implementazioni vere. */
fun createZenoData(context: Context): ZenoData {
    val rhymes = OfflineRhymingDictionary(context)
    return ZenoData(
        notes = FileNotesRepository(context),
        rhymes = rhymes,
        updates = GitHubUpdateChecker(context),
        connectivity = AndroidConnectivityMonitor(context),
    )
}
