package app.zeno.cloud

import android.content.Context
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import zeno.cloud.*
import app.zeno.data.FileProjectsRepository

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
            val beatName = prefs.getString("name", "") ?: ""
            val beatFile = prefs.getString("localPath", null)?.let(::File)
                ?.takeIf { it.isFile && it.length() > 0 }
                ?: File(app.filesDir, "beat/$id").listFiles()?.filter { it.isFile && it.length() > 0 && !it.name.endsWith(".tmp") }
                    ?.maxByOrNull { it.lastModified() }
            val snapshot = createSnapshot(id, beatFile, beatName)
            val derived = firstLine(text)
            // Was a second `val prefs` in this scope: Start did not compile,
            // so the beat held by Start could never be re-uploaded by it.
            val titleStore = titlePrefs(id)
            val syncedTitle = titleStore.getString("title", null)?.takeIf { it.isNotBlank() }
            val syncedFirstLine = titleStore.getString("firstLine", null)
            val title = when {
                syncedTitle != null && derived == syncedFirstLine -> syncedTitle
                derived != null -> derived
                syncedTitle != null -> syncedTitle
                else -> project.title
            }
            SyncProject(id, syncId, title, text, beatName, beatFile, snapshot, project.updatedAt)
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

        // The app snapshot is an archive of this app's own note/beat payload. Extract only its fixed paths.
        if (appSnapshot != null && appSnapshot.isFile) restoreSnapshot(appSnapshot, localId)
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
        repository.deleteProject(localId)
        identities.markRemoteDeleted(userId, syncId)
        cache.remove(syncId)
    }

    override fun tombstones(userId: String): List<SyncTombstone> = identities.tombstones(userId)
    override fun acknowledgeTombstone(userId: String, syncId: String) = identities.acknowledgeTombstone(userId, syncId)

    override fun preserveConflict(userId: String, project: SyncProject, remoteRevision: Long) {
        val destDir = File(app.noBackupFilesDir, "zeno-sync/conflicts/${syncIdSafe(project.syncId)}").apply { mkdirs() }
        val dest = File(destDir, "start-r$remoteRevision-${System.currentTimeMillis()}.zip")
        runCatching {
            val hash = SupabaseProjectSync.sha256(project.snapshotFile)
            val alreadyKept = destDir.listFiles()?.any {
                it.isFile && it.length() == project.snapshotFile.length() &&
                    SupabaseProjectSync.sha256(it) == hash
            } == true
            if (!alreadyKept) project.snapshotFile.copyTo(dest, overwrite = false)
        }
    }

    private fun createSnapshot(id: String, beat: File?, beatName: String): File {
        val dir = File(staging, "${id}-${UUID.randomUUID()}").apply { mkdirs() }
        try {
            val projectDir = File(app.filesDir, "zeno-data/projects/$id")
            if (projectDir.isDirectory) {
                val notesDest = File(dir, "notes").apply { mkdirs() }
                projectDir.listFiles()?.filter { it.isFile && !it.name.endsWith(".tmp") }
                    ?.forEach { it.copyTo(File(notesDest, it.name), overwrite = true) }
            }
            if (beat != null && beat.isFile) {
                val dest = File(dir, "beat/${beat.name}"); dest.parentFile?.mkdirs(); beat.copyTo(dest, true)
            }
            File(dir, "beat-name.txt").writeText(beatName, Charsets.UTF_8)
            val zip = File(staging, "snapshot-${UUID.randomUUID()}.zip")
            StableSnapshot.zip(dir, zip)
            return zip
        } finally { dir.deleteRecursively() }
    }

    private fun restoreSnapshot(zip: File, localId: String) {
        val root = File(staging, "restore-${UUID.randomUUID()}").apply { mkdirs() }
        try {
            ZipInputStream(FileInputStream(zip)).use { zin ->
                while (true) {
                    val entry = zin.nextEntry ?: break
                    val path = entry.name.replace('\\', '/')
                    if (path.startsWith('/') || path.split('/').any { it == ".." }) { zin.closeEntry(); continue }
                    if (!path.startsWith("notes/") && !path.startsWith("beat/") && path != "beat-name.txt") { zin.closeEntry(); continue }
                    val out = File(root, path).canonicalFile
                    if (!out.path.startsWith(root.canonicalPath + File.separator)) { zin.closeEntry(); continue }
                    if (entry.isDirectory) out.mkdirs() else {
                        out.parentFile?.mkdirs(); FileOutputStream(out).use { zin.copyTo(it) }
                    }
                    zin.closeEntry()
                }
            }
            val notes = File(root, "notes")
            if (notes.isDirectory) {
                val dst = File(app.filesDir, "zeno-data/projects/$localId")
                dst.deleteRecursively(); notes.copyRecursively(dst, overwrite = true)
            }
            val beat = File(root, "beat")
            if (beat.isDirectory) {
                val dst = File(app.filesDir, "beat/$localId")
                dst.deleteRecursively(); beat.copyRecursively(dst, overwrite = true)
            }
        } finally { root.deleteRecursively() }
    }

    private fun syncIdSafe(value: String) = value.replace(Regex("[^A-Za-z0-9_-]"), "_")
}
