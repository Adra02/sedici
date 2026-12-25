package app.zeno.data

/** Nomi file per "Apri in Studio": puri, testabili senza Android. */
object ShareNames {
    private val AUDIO_EXT = setOf("mp3", "m4a", "wav", "ogg", "flac", "aac", "opus", "amr", "3gp", "mp4", "bin")

    /** Nome beat sicuro con estensione audio vera; senza estensione nota aggiunge .bin (Studio decodifica dal contenuto). */
    fun beatFileName(original: String): String {
        val base = original.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._ -]"), "_").trim().trim('.')
            .ifBlank { "beat" }.take(80).replaceFirst('-', '_')
        val ext = base.substringAfterLast('.', "").lowercase()
        return if (ext in AUDIO_EXT) base else "$base.bin"
    }

    fun titleOf(text: String): String =
        text.lines().firstOrNull { it.isNotBlank() }?.trim()?.take(60)?.ifBlank { null } ?: "Nuova traccia"
}
