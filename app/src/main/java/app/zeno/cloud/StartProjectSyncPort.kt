package app.zeno.cloud

import android.content.Context
import java.io.File
import java.util.UUID
import zeno.cloud.*
import app.zeno.data.FileProjectsRepository
import app.zeno.data.cleanLocalText

/** Bridges the existing Start file-note + per-project beat store to the common Zeno project record. */
class StartProjectSyncPort(context: Context, private val repository: FileProjectsRepository) : ProjectSyncPort {
    override val hasIndependentSnapshot: Boolean = false
    private val app = context.applicationContext
    private val identities = SyncIdentityStore(app)
    private val staging = File(app.cacheDir, "zeno-sync-start").apply { mkdirs() }
    private val cache = mutableMapOf<String, SyncProject>()
    private var cacheUser = ""
    private var cacheReady = false

    // The shared title is its own lane: REC can rename a project without
    // changing the first lyric line. Start used to re-derive the title from
    // the first line on every sync and overwrite the REC rename forever.
    // Remember the synced title plus the first line it was synced with; only
    // a first-line edit made in Start takes the title back.
    private fun titlePrefs(id: String) =
        app.getSharedPreferences("zeno-sync-title-$id", Context.MODE_PRIVATE)

    private fun firstLine(text: String): String? =
        text.lineSequence().map { it.trim() }.firstOrNull { it.isNotBlank() }?.take(60)

    override fun listForSync(userId: String): List<SyncProject> {
        repository.flush()
        cache.values.forEach { runCatching { it.snapshotFile.delete() } }
        staging.listFiles()?.filter { it.name.startsWith("snapshot-") && it.name.endsWith(".zip") }
            ?.forEach { runCatching { it.delete() } }
        cache.clear(); cacheUser = userId; cacheReady = true
        return repository.listProjects().mapNotNull { project ->
            val id = project.id
            if (identities.isDeleted(userId, id)) return@mapNotNull null
            if (identities.findSyncId(userId, id) == null && identities.isOwnedByAnotherAccount(userId, id)) {
                return@mapNotNull null
            }
            val syncId = identities.getOrCreate(userId, id)
            val textRepo = repository.notesFor(id)
            textRepo.flush()
            val text = textRepo.loadNote()
            val prefs = app.getSharedPreferences("zeno-beat-$id", Context.MODE_PRIVATE)
            val beatName = cleanLocalText(prefs.getString("name", ""))
            val beatFile = prefs.getString("localPath", null)?.let(::File)
                ?.takeIf { it.isFile && it.length() > 0 }
                ?: File(app.filesDir, "beat/$id").listFiles()?.filter { it.isFile && it.length() > 0 && !it.name.endsWith(".tmp") }
                    ?.maxByOrNull { it.lastModified() }
            val derived = firstLine(text)
            // Was a second `val prefs` in this scope: Start did not compile,
            // so the beat held by Start could never be re-uploaded by it.
            val titleStore = titlePrefs(id)
            val syncedTitle = cleanLocalText(titleStore.getString("title", null)).takeIf { it.isNotBlank() }
            val syncedFirstLine = cleanLocalText(titleStore.getString("firstLine", null))
            val title = when {
                syncedTitle != null && derived == syncedFirstLine -> syncedTitle
                derived != null -> derived
                syncedTitle != null -> syncedTitle
                else -> project.title
            }
            // Start syncs only the shared text/beat lanes. It must never
            // manufacture or restore an app snapshot that could replace REC data.
            SyncProject(id, syncId, title, text, beatName, beatFile, File(staging, "no-start-snapshot"), project.updatedAt)
                .also { cache[syncId] = it }
        }
    }

    override fun findBySyncId(userId: String, syncId: String): SyncProject? {
        // A cache miss means "not a local project" (new remote project):
        // re-listing on every miss rebuilt every snapshot per new project.
        if (!cacheReady || cacheUser != userId) listForSync(userId)
        return cache[syncId]
    }

    override fun applyRemote(userId: String, remote: RemoteProject, beatFile: File?, appSnapshot: File?) {
        val existingId = identities.localIdFor(userId, remote.id)
        val localId = existingId ?: "s" + remote.id.replace("-", "").take(22)
        repository.ensureProject(localId)
        identities.bind(userId, localId, remote.id)

        // Start has no independent snapshot lane; only merge the shared note
        // and beat so REC's recordings can never be overwritten here.
        repository.notesFor(localId).saveNote(remote.sharedText)
        repository.notesFor(localId).flush()
        titlePrefs(localId).edit()
            .putString("title", remote.title)
            .putString("firstLine", firstLine(remote.sharedText) ?: "")
            .apply()

        val prefs = app.getSharedPreferences("zeno-beat-$localId", Context.MODE_PRIVATE)
        if (beatFile != null && beatFile.isFile && beatFile.length() > 0) {
            val dir = File(app.filesDir, "beat/$localId").apply { mkdirs() }
            val dest = File(dir, "zeno-cloud-${remote.beatSha256?.take(12) ?: UUID.randomUUID()}.bin")
            beatFile.copyTo(dest, overwrite = true)
            prefs.edit().putString("name", remote.beatName).putString("localPath", dest.absolutePath)
                .remove("uri").apply()
            dir.listFiles()?.filter { it.isFile && it != dest && !it.name.endsWith(".tmp") }?.forEach { it.delete() }
        } else if (shouldClearLocalBeat(remote.beatPath, remote.beatName, remote.beatSha256)) {
            prefs.edit().clear().apply()
            File(app.filesDir, "beat/$localId").deleteRecursively()
        } else {
            // Beat bytes already on this phone (not re-downloaded) or missing
            // in cloud: the displayed beat name must still follow the sync.
            prefs.edit().putString("name", remote.beatName).apply()
        }
        repository.touchForSync(localId)
        cache.remove(remote.id)
    }

    override fun deleteRemote(userId: String, syncId: String) {
        val localId = identities.localIdFor(userId, syncId) ?: return
        check(repository.deleteProject(localId)) {
            "Non riesco a conservare una copia locale prima di eliminare il progetto."
        }
        identities.markRemoteDeleted(userId, syncId)
        cache.remove(syncId)
    }

    override fun tombstones(userId: String): List<SyncTombstone> = identities.tombstones(userId)
    override fun acknowledgeTombstone(userId: String, syncId: String) = identities.acknowledgeTombstone(userId, syncId)

    override fun preserveConflict(userId: String, project: SyncProject, remoteRevision: Long) {
        check(repository.preserveConflictCopy(
            project.title, project.sharedText, project.beatName, project.beatFile,
            project.syncId, remoteRevision,
        )) { "Non riesco a conservare la copia di conflitto sul telefono." }
    }

    private fun syncIdSafe(value: String) = value.replace(Regex("[^A-Za-z0-9_-]"), "_")
}
