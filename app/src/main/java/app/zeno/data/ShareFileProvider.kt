package app.zeno.data

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * Provider sola lettura per "Apri in Zeno REC": serve SOLO i file preparati in
 * filesDir/studio-share/<stamp>/ (testo.txt + copia del beat), con controllo
 * anti path-traversal sul percorso canonico. Il permesso di lettura lo dà
 * l'intent (FLAG_GRANT_READ_URI_PERMISSION + grantUriPermission a Zeno REC).
 */
class ShareFileProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    private fun resolve(uri: Uri): File {
        val ctx = context ?: throw FileNotFoundException("Provider non pronto")
        val segments = uri.pathSegments
        if (segments.size != 2) throw FileNotFoundException("Percorso non valido")
        val base = File(ctx.filesDir, "studio-share").canonicalFile
        val file = File(File(base, segments[0]), segments[1]).canonicalFile
        if (!file.path.startsWith(base.path + File.separator) || !file.isFile)
            throw FileNotFoundException("File non disponibile")
        return file
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r" && mode != "rb") throw FileNotFoundException("Sola lettura")
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun getType(uri: Uri): String {
        val name = uri.lastPathSegment?.lowercase().orEmpty()
        return when {
            name.endsWith(".txt") -> "text/plain"
            name.endsWith(".mp3") -> "audio/mpeg"
            name.endsWith(".m4a") || name.endsWith(".mp4") -> "audio/mp4"
            name.endsWith(".wav") -> "audio/wav"
            name.endsWith(".ogg") || name.endsWith(".opus") -> "audio/ogg"
            name.endsWith(".flac") -> "audio/flac"
            name.endsWith(".aac") -> "audio/aac"
            else -> "application/octet-stream"
        }
    }

    override fun query(uri: Uri, p: Array<out String>?, s: String?,
                       a: Array<out String>?, o: String?): Cursor? {
        val file = runCatching { resolve(uri) }.getOrNull() ?: return null
        return MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply {
            addRow(arrayOf<Any>(file.name, file.length()))
        }
    }
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, s: String?,
                        a: Array<out String>?): Int = 0
    override fun delete(uri: Uri, s: String?, a: Array<out String>?): Int = 0

    companion object {
        fun authority(context: Context): String =
            context.applicationContext.packageName + ".shareprovider"
        fun uriFor(context: Context, stamp: String, file: File): Uri =
            Uri.Builder().scheme("content").authority(authority(context))
                .appendPath(stamp).appendPath(file.name).build()
    }
}
