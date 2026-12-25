package app.zeno.data

/** Nomi e scelte pure per "Apri in Studio": testabili senza Android. */
object ShareNames {
    private val AUDIO_EXT = setOf("mp3","m4a","wav","ogg","flac","aac","opus","amr","3gp","mp4")

    /**
     * Nome beat sicuro con estensione audio vera (o .bin se sconosciuta:
     * Studio decodifica dal contenuto). Mai .bin.bin, mai estensione
     * persa tagliando un nome lungo: si taglia solo il nome.
     */
    fun beatFileName(original: String): String {
        val base = original.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._ -]"), "_").trim().trim('.')
            .ifBlank { "beat" }
        val ext = base.substringAfterLast('.', "").lowercase()
        return if (ext in AUDIO_EXT || ext == "bin") {
            val stem = base.dropLast(ext.length + 1).trim().trim('.').ifBlank { "beat" }
            stem.take(80 - ext.length - 1).trimEnd() + "." + ext
        } else {
            base.take(76).trimEnd().trim('.').ifBlank { "beat" } + ".bin"
        }
    }

    fun titleOf(text: String): String {
        val line = text.lines().firstOrNull { it.isNotBlank() }?.trim() ?: return "Nuova traccia"
        var title = line.take(60)
        // Non tagliare a meta' un carattere fuori dal BMP (emoji ecc.).
        if (title.isNotEmpty() && title.last().isHighSurrogate()) title = title.dropLast(1)
        return title.ifBlank { "Nuova traccia" }
    }

    /**
     * Testo da mettere anche in EXTRA_TEXT: oltre questa soglia l'intent
     * rischia TransactionTooLargeException (limite Binder ~1 MB condiviso)
     * e Studio non si aprirebbe affatto. Il testo completo viaggia sempre
     * come file testo.txt, quindi sopra soglia l'extra si omette.
     */
    fun extraTextOrNull(text: String): String? =
        if (text.isNotBlank() && text.length <= 100_000) text else null

    /**
     * Perche' NON inviare (null = invia). Mai un invio beat-only
     * silenzioso quando il progetto scelto doveva avere il testo
     * ([requireText], es. picker: la scheda mostrava titolo/anteprima):
     * Studio creerebbe un progetto col solo beat e il testo sembrerebbe
     * sparito. Meglio un errore chiaro in ZENO, niente invio a meta'.
     */
    fun sendBlockReason(text: String, beatExpected: Boolean, requireText: Boolean): String? = when {
        text.isBlank() && requireText ->
            "Questo progetto non ha testo in ZENO. Aprirlo e controllare prima di mandarlo a Studio."
        text.isBlank() && !beatExpected ->
            "Scrivi qualcosa o metti un beat prima."
        else -> null
    }

    /** Tipo MIME dell'intent: il piu' stretto possibile per il contenuto vero. */
    fun mimeFor(hasText: Boolean, hasBeat: Boolean): String = when {
        hasText && hasBeat -> "*/*"
        hasBeat -> "audio/*"
        else -> "text/plain"
    }
}
