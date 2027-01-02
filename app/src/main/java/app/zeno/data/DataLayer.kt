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

internal fun copyFileVerified(source: File, destination: File): Boolean = runCatching {
    source.copyTo(destination, overwrite = false)
    source.length() == destination.length() &&
        source.inputStream().use { input -> destination.inputStream().use { output ->
            val inputDigest = java.security.MessageDigest.getInstance("SHA-256")
            val outputDigest = java.security.MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                inputDigest.update(buffer, 0, count)
            }
            while (true) {
                val count = output.read(buffer)
                if (count < 0) break
                outputDigest.update(buffer, 0, count)
            }
            inputDigest.digest().contentEquals(outputDigest.digest())
        } }
}.getOrDefault(false)

internal fun displayProjectTitle(
    firstLine: String?,
    syncedTitle: String?,
    syncedFirstLine: String?,
): String = when {
    cleanLocalText(syncedTitle).isBlank() -> firstLine ?: "Nuovo progetto"
    (firstLine ?: "") == cleanLocalText(syncedFirstLine) -> cleanLocalText(syncedTitle)
    else -> firstLine ?: cleanLocalText(syncedTitle)
}

internal fun cleanLocalText(value: String?): String =
    value?.takeUnless { it.equals("null", ignoreCase = true) }.orEmpty()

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
class FileNotesRepository(context: Context, projectId: String, private val onSaved: () -> Unit = {}) : NotesRepository {
    private val dir = File(context.applicationContext.filesDir, "zeno-data/projects/$projectId").apply { mkdirs() }
    private val file = File(dir, "blocco-note.txt")
    private val backup = File(dir, "blocco-note.txt.bak")
    // Un solo thread di scrittura per TUTTI i progetti: un thread per
    // progetto aperto restava vivo per sempre (memoria).
    private val scheduler: ScheduledExecutorService get() = sharedScheduler
    private val lock = Any()
    private val writeLock = Any()
    @Volatile private var pendingText: String? = null
    private var pendingWrite: ScheduledFuture<*>? = null

    override fun loadNote(): String {
        pendingText?.let { return it }
        val main = read(file)
        // File principale vuoto ma backup piu' recente e pieno: il
        // principale e' andato perso, recupera dal backup. (Testo
        // cancellato tutto: il principale e' piu' recente, niente
        // resurrezione dal backup.)
        if (main.isNullOrEmpty() && backup.isFile &&
            backup.lastModified() > file.lastModified()) {
            read(backup)?.takeIf { it.isNotEmpty() }?.let { return it }
        }
        return main ?: read(backup) ?: ""
    }

    /** Solo l'inizio del testo (titolo/anteprima lista): niente lettura integrale. */
    fun loadHead(maxChars: Int = 4096): String {
        pendingText?.let { return it.take(maxChars) }
        val head = readHead(file, maxChars)
        if (head.isNullOrEmpty() && backup.isFile &&
            backup.lastModified() > file.lastModified()) {
            readHead(backup, maxChars)?.takeIf { it.isNotEmpty() }?.let { return it }
        }
        return head ?: readHead(backup, maxChars) ?: ""
    }

    private fun readHead(f: File, maxChars: Int): String? =
        if (f.isFile) runCatching {
            f.inputStream().bufferedReader(Charsets.UTF_8).use { reader ->
                val buf = CharArray(maxChars)
                val n = reader.read(buf)
                if (n <= 0) "" else String(buf, 0, n)
            }
        }.getOrNull() else null

    override fun saveNote(text: String) {
        runCatching { onSaved() }
        synchronized(lock) {
            pendingText = text
            pendingWrite?.cancel(false)
            pendingWrite = scheduler.schedule({ flush() }, 400, TimeUnit.MILLISECONDS)
        }
    }

    /** Scrive subito l'eventuale testo in attesa (es. onPause dell'activity). */
    override fun flush() {
        val text: String
        synchronized(lock) {
            text = pendingText ?: return
            pendingWrite?.cancel(false)
            pendingWrite = null
        }
        val ok = synchronized(writeLock) { writeAtomically(text) }
        if (ok) {
            synchronized(lock) { if (pendingText == text) pendingText = null }
        } else {
            // Scrittura fallita (disco pieno ecc.): il testo resta in
            // memoria e si riprova, mai perso in silenzio.
            synchronized(lock) {
                if (pendingText == text) {
                    pendingWrite?.cancel(false)
                    pendingWrite = scheduler.schedule({ flush() }, 2000, TimeUnit.MILLISECONDS)
                }
            }
        }
    }

    override fun clearWithUndo(): Boolean = synchronized(writeLock) {
        synchronized(lock) inner@{
            pendingWrite?.cancel(false)
            pendingWrite = null
            val current = pendingText ?: read(file) ?: return@inner false
            if (pendingText != null) {
                if (!writeAtomically(current)) return@inner false
                pendingText = null
            }
            val undo = File(dir, "clear-undo-${System.currentTimeMillis()}-${System.nanoTime()}.txt")
            if (!copyFileVerified(file, undo)) return@inner false
            if (!writeAtomically("")) {
                undo.delete()
                return@inner false
            }
            true
        }
    }

    override fun restoreClearedNote(): String? = synchronized(writeLock) {
        synchronized(lock) inner@{
            if (!pendingText.isNullOrEmpty() || !read(file).isNullOrEmpty()) return@inner null
            val undo = dir.listFiles()
                ?.filter { it.isFile && it.name.startsWith("clear-undo-") && it.name.endsWith(".txt") }
                ?.maxByOrNull { it.lastModified() } ?: return@inner null
            val text = read(undo) ?: return@inner null
            if (!writeAtomically(text)) return@inner null
            pendingWrite?.cancel(false)
            pendingWrite = null
            pendingText = null
            undo.delete()
            text
        }
    }

    private fun read(f: File): String? =
        if (f.isFile) runCatching { f.readText(Charsets.UTF_8) }.getOrNull() else null

    private fun writeAtomically(text: String): Boolean =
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
            true
        }.getOrDefault(false)

    private companion object {
        val sharedScheduler: ScheduledExecutorService =
            Executors.newSingleThreadScheduledExecutor { r ->
                Thread(r, "zeno-notes").apply { isDaemon = true }
            }
    }
}


/**
 * Progetti Zeno Start come le Notes del telefono: ogni progetto ha testo suo
 * (cartella sua) e beat suo (preferenze "zeno-beat-<id>" + cartella
 * beat/<id>, gestiti da BeatPlayer). Indice semplice id+data in
 * zeno-data/projects.tsv; titolo/anteprima dalla prima riga del testo,
 * come nelle Notes vere. Migrazione 3.1.18: il testo unico esistente e
 * il beat esistente diventano il primo progetto, senza perdere niente
 * (il vecchio file resta dov'era come copia di sicurezza).
 */
class FileProjectsRepository(context: Context) : ProjectsRepository {
    private val appContext = context.applicationContext
    private val baseDir = File(appContext.filesDir, "zeno-data").apply { mkdirs() }
    private val projectsDir = File(baseDir, "projects").apply { mkdirs() }
    private val trashDir = File(appContext.noBackupFilesDir, "zeno-data/trash").apply { mkdirs() }
    private val indexFile = File(baseDir, "projects.tsv")
    private val lock = Any()
    private val repos = mutableMapOf<String, FileNotesRepository>()
    // id -> updatedAt, ordine di inserzione; la lista si ordina per data.
    private val index = linkedMapOf<String, Long>()
    @Volatile private var lastIndexWrite = 0L

    init {
        synchronized(lock) {
            runCatching {
                if (indexFile.isFile) {
                    indexFile.readLines(Charsets.UTF_8).forEach { line ->
                        val parts = line.split('\t')
                        if (parts.size >= 2 && parts[0].isNotBlank()) {
                            index[parts[0]] = parts[1].toLongOrNull() ?: 0L
                        }
                    }
                }
            }
            // Cartelle progetto presenti ma fuori indice (crash a meta'
            // scrittura): recuperale, mai perdere un testo.
            runCatching {
                projectsDir.listFiles()?.filter { it.isDirectory }?.forEach { d ->
                    if (d.name !in index) {
                        index[d.name] = File(d, "blocco-note.txt").lastModified()
                    }
                }
            }
            if (index.isEmpty()) {
                val id = newId()
                val dir = File(projectsDir, id).apply { mkdirs() }
                // Migrazione dal blocco note unico 3.1.18.
                val legacy = File(baseDir, "blocco-note.txt")
                val legacyBak = File(baseDir, "blocco-note.txt.bak")
                val src = when {
                    legacy.isFile -> legacy
                    legacyBak.isFile -> legacyBak
                    else -> null
                }
                if (src != null) {
                    runCatching { src.copyTo(File(dir, "blocco-note.txt"), overwrite = true) }
                    runCatching { src.copyTo(File(dir, "blocco-note.txt.bak"), overwrite = true) }
                }
                // Beat esistente -> beat del primo progetto.
                runCatching {
                    val old = appContext.getSharedPreferences("zeno-beat", Context.MODE_PRIVATE)
                    val dst = appContext.getSharedPreferences("zeno-beat-$id", Context.MODE_PRIVATE)
                    if (dst.all.isEmpty() && old.all.isNotEmpty()) {
                        val e = dst.edit()
                        old.all.forEach { (k, v) ->
                            when (v) {
                                is String -> e.putString(k, v)
                                is Boolean -> e.putBoolean(k, v)
                                is Int -> e.putInt(k, v)
                                is Long -> e.putLong(k, v)
                                is Float -> e.putFloat(k, v)
                            }
                        }
                        e.apply()
                    }
                }
                index[id] = src?.lastModified()?.takeIf { it > 0 } ?: System.currentTimeMillis()
                writeIndexLocked()
            }
        }
    }

    private fun newId(): String =
        "p" + System.currentTimeMillis().toString(36) +
            (0..9999).random().toString().padStart(4, '0')

    private fun writeIndexLocked() {
        runCatching {
            val tmp = File(baseDir, "projects.tsv.tmp")
            tmp.writeText(
                index.entries.joinToString("\n") { "${it.key}\t${it.value}" },
                Charsets.UTF_8,
            )
            if (!tmp.renameTo(indexFile)) { tmp.copyTo(indexFile, overwrite = true); tmp.delete() }
            lastIndexWrite = System.currentTimeMillis()
        }
    }

    private fun touch(id: String) {
        synchronized(lock) {
            if (id !in index) return
            index[id] = System.currentTimeMillis()
            // Indice piccolo: scrivilo al massimo ogni 2 s mentre scrive.
            if (System.currentTimeMillis() - lastIndexWrite > 2000) writeIndexLocked()
        }
    }

    override fun listProjects(): List<ZenoProject> {
        val userId = runCatching {
            zeno.cloud.SupabaseAuth(appContext, "app.sedici.rap://auth-callback").currentSession()?.userId
        }.getOrNull()
        val identities = zeno.cloud.SyncIdentityStore(appContext)
        val ids: List<Pair<String, Long>>
        synchronized(lock) {
            writeIndexLocked()
            ids = index.entries.filter { (id, _) -> identities.isVisibleTo(userId, id) }
                .map { it.key to it.value }.sortedByDescending { it.second }
        }
        return ids.map { (id, updated) ->
            val repo = notesFor(id)
            val text = (repo as? FileNotesRepository)?.loadHead() ?: repo.loadNote()
            val lines = text.lines().map { it.trim() }.filter { it.isNotEmpty() }
            val beatPrefs = appContext.getSharedPreferences("zeno-beat-$id", Context.MODE_PRIVATE)
            val beatName = cleanLocalText(beatPrefs.getString("name", ""))
            val titlePrefs = appContext.getSharedPreferences("zeno-sync-title-$id", Context.MODE_PRIVATE)
            val firstLine = lines.firstOrNull()?.take(60)
            val syncedTitle = titlePrefs.getString("title", null)
            val syncedFirstLine = titlePrefs.getString("firstLine", null)
            ZenoProject(
                id = id,
                title = displayProjectTitle(firstLine, syncedTitle, syncedFirstLine),
                preview = lines.drop(1).take(4).joinToString("\n"),
                updatedAt = updated,
                hasBeat = beatName.isNotBlank(),
                beatName = beatName,
            )
        }
    }

    override fun createProject(): String = synchronized(lock) {
        // Id mai riusato: un doppione fonderebbe due progetti in uno.
        var id = newId()
        while (id in index || File(projectsDir, id).exists()) id = newId()
        File(projectsDir, id).mkdirs()
        index[id] = System.currentTimeMillis()
        writeIndexLocked()
        id
    }

    override fun deletedProjects(): List<ZenoProject> = trashDir.listFiles()
        ?.filter { it.isDirectory && File(it, "project.json").isFile }
        ?.mapNotNull { folder ->
            runCatching {
                val metadata = org.json.JSONObject(File(folder, "project.json").readText(Charsets.UTF_8))
                ZenoProject(
                    id = folder.name,
                    title = cleanLocalText(metadata.optString("title")).ifBlank { "Progetto eliminato" },
                    preview = cleanLocalText(metadata.optString("preview")),
                    updatedAt = folder.lastModified(),
                    hasBeat = cleanLocalText(metadata.optString("beatName")).isNotBlank() ||
                        File(folder, "beat").listFiles()?.any { it.isFile } == true,
                    beatName = cleanLocalText(metadata.optString("beatName")),
                )
            }.getOrNull()
        }?.sortedByDescending { it.updatedAt }.orEmpty()

    fun preserveConflictCopy(
        title: String,
        text: String,
        beatName: String,
        beatFile: File?,
        syncId: String,
        remoteRevision: Long,
    ): Boolean {
        val beatHash = beatFile?.takeIf { it.isFile && it.length() > 0 }?.let(::fileSha256).orEmpty()
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        listOf(title, text, beatName, beatHash).forEachIndexed { index, value ->
            if (index > 0) digest.update(0x1f.toByte())
            digest.update(value.toByteArray(Charsets.UTF_8))
        }
        val contentHash = digest.digest().joinToString("") { "%02x".format(it) }
        val safeSyncId = syncId.replace(Regex("[^A-Za-z0-9_-]"), "_")
        val folder = File(trashDir, "conflict-$safeSyncId-r$remoteRevision-${contentHash.take(12)}")
        if (File(folder, "project.json").isFile) return true
        return runCatching {
            val notes = File(folder, "notes").apply { mkdirs() }
            File(notes, "blocco-note.txt").writeText(text, Charsets.UTF_8)
            check(File(notes, "blocco-note.txt").readText(Charsets.UTF_8) == text)
            if (beatHash.isNotBlank()) {
                val beats = File(folder, "beat").apply { mkdirs() }
                check(copyFileVerified(beatFile!!, File(beats, beatFile.name)))
            }
            File(folder, "project.json").writeText(
                org.json.JSONObject()
                    .put("title", title.ifBlank { "Copia di conflitto" })
                    .put("preview", text.lineSequence().drop(1).take(4).joinToString("\n"))
                    .put("beatName", beatName.takeIf { beatHash.isNotBlank() }.orEmpty())
                    .put("conflict", true)
                    .toString(),
                Charsets.UTF_8,
            )
            true
        }.getOrElse {
            folder.deleteRecursively()
            false
        }
    }

    override fun restoreDeletedProject(id: String): String? {
        val source = File(trashDir, id)
        if (!source.isDirectory || source.canonicalFile.parentFile != trashDir.canonicalFile) return null
        val metadata = runCatching {
            org.json.JSONObject(File(source, "project.json").readText(Charsets.UTF_8))
        }.getOrNull() ?: return null
        val restoredId = synchronized(lock) {
            var candidate = newId()
            while (candidate in index || File(projectsDir, candidate).exists()) candidate = newId()
            candidate
        }
        val projectDir = File(projectsDir, restoredId)
        val beatDir = File(appContext.filesDir, "beat/$restoredId")
        if (!copyDirectoryVerified(File(source, "notes"), projectDir) ||
            !copyDirectoryVerified(File(source, "beat"), beatDir)
        ) {
            projectDir.deleteRecursively()
            beatDir.deleteRecursively()
            return null
        }
        val prefsJson = metadata.optJSONObject("beatPrefs") ?: org.json.JSONObject()
        val editor = appContext.getSharedPreferences("zeno-beat-$restoredId", Context.MODE_PRIVATE).edit()
        val keys = prefsJson.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            when (val value = prefsJson.opt(key)) {
                is String -> editor.putString(key, value)
                is Boolean -> editor.putBoolean(key, value)
                is Int -> editor.putInt(key, value)
                is Long -> editor.putLong(key, value)
                is Float -> editor.putFloat(key, value)
            }
        }
        val restoredBeat = beatDir.listFiles()?.firstOrNull { it.isFile && it.length() > 0 }
        if (restoredBeat != null) {
            editor.putString("name", cleanLocalText(metadata.optString("beatName")))
                .putString("localPath", restoredBeat.absolutePath).remove("uri")
        } else if (!prefsJson.has("uri")) {
            editor.putString("name", "").remove("localPath").remove("uri")
        }
        editor.apply()
        synchronized(lock) {
            index[restoredId] = System.currentTimeMillis()
            writeIndexLocked()
        }
        source.deleteRecursively()
        return restoredId
    }

    /** Create a project folder with an externally assigned, path-safe local ID (used by cloud import). */
    fun ensureProject(id: String) = synchronized(lock) {
        require(id.length in 1..80 && id.all { it.isLetterOrDigit() || it == '-' || it == '_' || it == '.' } && id != "." && id != "..")
        if (id !in index) {
            File(projectsDir, id).apply { mkdirs() }
            index[id] = System.currentTimeMillis()
            writeIndexLocked()
        }
    }

    /** Update the normal project index after a sync import. */
    fun touchForSync(id: String) = touch(id)

    override fun deleteProject(id: String): Boolean {
        val projectDir = File(projectsDir, id)
        if (!projectDir.isDirectory) return false
        repos[id]?.flush()
        val notes = notesFor(id).loadNote()
        val prefs = appContext.getSharedPreferences("zeno-beat-$id", Context.MODE_PRIVATE)
        val trash = File(trashDir, "$id-${System.currentTimeMillis()}-${System.nanoTime()}")
        val saved = runCatching {
            val archivedNotes = File(trash, "notes")
            check(copyDirectoryVerified(projectDir, archivedNotes))
            // flush() can fail while the newest text is still safely held in
            // the repository; archive that exact snapshot, not a stale disk copy.
            val archivedNote = File(archivedNotes, "blocco-note.txt")
            archivedNote.writeText(notes, Charsets.UTF_8)
            check(archivedNote.readText(Charsets.UTF_8) == notes)
            val archivedBackup = File(archivedNotes, "blocco-note.txt.bak")
            archivedBackup.writeText(notes, Charsets.UTF_8)
            check(archivedBackup.readText(Charsets.UTF_8) == notes)
            check(copyDirectoryVerified(File(appContext.filesDir, "beat/$id"), File(trash, "beat")))
            val beatPrefs = org.json.JSONObject()
            prefs.all.forEach { (key, value) ->
                when (value) {
                    is String -> beatPrefs.put(key, value)
                    is Boolean, is Int, is Long, is Float -> beatPrefs.put(key, value)
                }
            }
            val lines = notes.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.take(5).toList()
            File(trash, "project.json").writeText(
                org.json.JSONObject()
                    .put("title", lines.firstOrNull()?.take(60) ?: "Nuovo progetto")
                    .put("preview", lines.drop(1).take(4).joinToString("\n"))
                    .put("beatName", cleanLocalText(prefs.getString("name", "")))
                    .put("beatPrefs", beatPrefs)
                    .toString(),
                Charsets.UTF_8,
            )
            check(File(trash, "project.json").isFile)
            true
        }.getOrDefault(false)
        if (!saved) {
            trash.deleteRecursively()
            return false
        }
        val beatDir = File(appContext.filesDir, "beat/$id")
        if (!projectDir.deleteRecursively() || (beatDir.exists() && !beatDir.deleteRecursively())) {
            return false
        }
        runCatching {
            val userId = zeno.cloud.SupabaseAuth(appContext, "app.sedici.rap://auth-callback").currentSession()?.userId
            if (userId != null) zeno.cloud.SyncIdentityStore(appContext).markDeleted(userId, id)
        }.onFailure { return false }
        synchronized(lock) {
            repos.remove(id)
            index.remove(id)
            writeIndexLocked()
        }
        runCatching { appContext.deleteSharedPreferences("zeno-beat-$id") }
        return true
    }

    private fun copyDirectoryVerified(source: File, destination: File): Boolean = runCatching {
        if (!source.exists()) {
            return@runCatching destination.mkdirs() || destination.isDirectory
        }
        source.copyRecursively(destination, overwrite = false)
        val sourceFiles = source.walkTopDown().filter { it.isFile }.associateBy { it.relativeTo(source).path }
        val destinationFiles = destination.walkTopDown().filter { it.isFile }.associateBy { it.relativeTo(destination).path }
        sourceFiles.keys == destinationFiles.keys && sourceFiles.all { (relative, file) ->
            copyFilesMatch(file, destinationFiles.getValue(relative))
        }
    }.getOrDefault(false)

    private fun copyFilesMatch(left: File, right: File): Boolean {
        if (left.length() != right.length()) return false
        return fileSha256(left) == fileSha256(right)
    }

    private fun fileSha256(file: File): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    override fun notesFor(id: String): NotesRepository = synchronized(lock) {
        repos.getOrPut(id) { FileNotesRepository(appContext, id) { touch(id) } }
    }

    override fun isEmptyProject(id: String): Boolean {
        val textBlank = notesFor(id).loadNote().isBlank()
        val beatName = cleanLocalText(
            appContext.getSharedPreferences("zeno-beat-$id", Context.MODE_PRIVATE).getString("name", ""),
        )
        return textBlank && beatName.isBlank()
    }

    override fun flush() {
        val all: List<FileNotesRepository>
        synchronized(lock) { all = repos.values.toList(); writeIndexLocked() }
        all.forEach { runCatching { it.flush() } }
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
            if(sections!=null){if(cache.size>200)cache.clear();cache[key]=sections}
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
        projects = FileProjectsRepository(context),
        rhymes = rhymes,
        updates = GitHubUpdateChecker(context),
        connectivity = AndroidConnectivityMonitor(context),
    )
}
