package app.zeno.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/**
 * Blocco note persistente di ZENO.
 *
 * Zero dipendenze: un file JSON in filesDir, scrittura atomica
 * (tmp + fsync + rename) e copia `.bak` dell'ultima versione valida.
 * Se il file principale è corrotto si ripiega sul backup invece di
 * perdere le note. Tutte le operazioni sono thread-safe (lock interno);
 * sono comunque letture/scritture su disco: chiamarle fuori dal main thread
 * (l'UI può usare un executor/coroutine propria).
 */
data class Note(
    val id: String,
    val title: String,
    val body: String,
    val pinned: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = createdAt,
)

class NotesStore(context: Context) {

    private val dir: File = File(context.applicationContext.filesDir, "zeno-data").apply { mkdirs() }
    private val file = File(dir, "notes.json")
    private val backup = File(dir, "notes.json.bak")
    private val lock = Any()

    // Cache in memoria: null = da caricare da disco.
    private var cache: MutableList<Note>? = null
    private val listeners = mutableSetOf<(List<Note>) -> Unit>()

    /** Notifica (sul thread chiamante) a ogni modifica. Ritorna la funzione per annullare. */
    fun addListener(listener: (List<Note>) -> Unit): () -> Unit {
        synchronized(lock) { listeners += listener }
        return { synchronized(lock) { listeners -= listener } }
    }

    /** Tutte le note: fissate in alto, poi più recenti prima. */
    fun list(): List<Note> = synchronized(lock) { sorted(loadLocked()) }

    fun get(id: String): Note? = synchronized(lock) { loadLocked().firstOrNull { it.id == id } }

    /** Ricerca semplice (case-insensitive) in titolo e testo. Query vuota = tutte. */
    fun search(query: String): List<Note> {
        val q = query.trim().lowercase()
        val all = list()
        if (q.isEmpty()) return all
        return all.filter { it.title.lowercase().contains(q) || it.body.lowercase().contains(q) }
    }

    fun create(title: String = "", body: String = ""): Note {
        val now = System.currentTimeMillis()
        val note = Note(id = UUID.randomUUID().toString(), title = title, body = body,
            createdAt = now, updatedAt = now)
        mutate { it += note }
        return note
    }

    /**
     * Crea o aggiorna (autosave dell'editor: chiamare a ogni pausa di scrittura).
     * Se [id] è null o sconosciuto crea una nota nuova. Ritorna la nota salvata.
     */
    fun save(id: String?, title: String, body: String, pinned: Boolean? = null): Note {
        var saved: Note? = null
        mutate { notes ->
            val i = notes.indexOfFirst { it.id == id }
            saved = if (i >= 0) {
                notes[i].copy(title = title, body = body,
                    pinned = pinned ?: notes[i].pinned,
                    updatedAt = System.currentTimeMillis())
                    .also { notes[i] = it }
            } else {
                val now = System.currentTimeMillis()
                Note(UUID.randomUUID().toString(), title, body, pinned ?: false, now, now)
                    .also { notes += it }
            }
        }
        return saved!!
    }

    fun setPinned(id: String, pinned: Boolean): Boolean {
        var found = false
        mutate { notes ->
            val i = notes.indexOfFirst { it.id == id }
            if (i >= 0) { notes[i] = notes[i].copy(pinned = pinned); found = true }
        }
        return found
    }

    fun delete(id: String): Boolean {
        var found = false
        mutate { notes -> found = notes.removeAll { it.id == id } }
        return found
    }

    /** Svuota tutto (es. reset dati). Irreversibile. */
    fun clear() = mutate { it.clear() }

    // ------------------------------------------------------------ interno

    private fun sorted(notes: List<Note>): List<Note> =
        notes.sortedWith(compareByDescending<Note> { it.pinned }.thenByDescending { it.updatedAt })

    private fun mutate(block: (MutableList<Note>) -> Unit) {
        val snapshot: List<Note>
        val toNotify: List<(List<Note>) -> Unit>
        synchronized(lock) {
            val notes = loadLocked()
            block(notes)
            persistLocked(notes)
            snapshot = sorted(notes)
            toNotify = listeners.toList()
        }
        // Listener fuori dal lock: possono richiamare list()/save() senza deadlock.
        toNotify.forEach { runCatching { it(snapshot) } }
    }

    private fun loadLocked(): MutableList<Note> {
        cache?.let { return it }
        val loaded = readFile(file) ?: readFile(backup) ?: mutableListOf()
        cache = loaded
        return loaded
    }

    private fun readFile(f: File): MutableList<Note>? {
        if (!f.isFile || f.length() == 0L) return null
        return try {
            val arr = JSONObject(f.readText(Charsets.UTF_8)).optJSONArray("notes") ?: return null
            MutableList(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                Note(
                    id = o.getString("id"),
                    title = o.optString("title"),
                    body = o.optString("body"),
                    pinned = o.optBoolean("pinned"),
                    createdAt = o.optLong("createdAt"),
                    updatedAt = o.optLong("updatedAt"),
                )
            }
        } catch (_: Exception) {
            null // corrotto: il chiamante prova il backup
        }
    }

    private fun persistLocked(notes: List<Note>) {
        val arr = JSONArray()
        notes.forEach { n ->
            arr.put(JSONObject()
                .put("id", n.id).put("title", n.title).put("body", n.body)
                .put("pinned", n.pinned).put("createdAt", n.createdAt).put("updatedAt", n.updatedAt))
        }
        val json = JSONObject().put("version", 1).put("notes", arr).toString()
        val tmp = File(dir, "notes.json.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(json.toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        if (file.isFile) file.copyTo(backup, overwrite = true)
        if (!tmp.renameTo(file)) { // alcuni FS non rinominano sopra l'esistente
            tmp.copyTo(file, overwrite = true)
            tmp.delete()
        }
    }
}
