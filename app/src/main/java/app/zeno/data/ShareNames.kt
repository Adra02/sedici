package app.zeno.data

/** Nomi e scelte pure per "Apri in Zeno REC": testabili senza Android. */
object ShareNames {
    private val AUDIO_EXT = setOf("mp3","m4a","wav","ogg","flac","aac","opus","amr","3gp","mp4")

    /**
     * Nome beat sicuro con estensione audio vera (o .bin se sconosciuta:
     * Zeno REC decodifica dal contenuto). Mai .bin.bin, mai estensione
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
     * e Zeno REC non si aprirebbe affatto. Il testo completo viaggia sempre
     * come file testo.txt, quindi sopra soglia l'extra si omette.
     */
    // Soglia bassa: il testo viaggia in TRE copie nell'intent (EXTRA_TEXT,
    // extra dedicato, ClipData), ognuna ~2 byte/carattere nel parcel Binder
    // condiviso (~1 MB): a 100k caratteri si rischiava
    // TransactionTooLargeException e Zeno REC non si apriva affatto.
    fun extraTextOrNull(text: String): String? =
        if (text.isNotBlank() && text.length <= 30_000) text else null

    /**
     * Perche' NON inviare (null = invia). Testo vuoto = MAI invio, anche
     * col beat: a Zeno REC devono arrivare testo+beat insieme, un progetto
     * col solo beat farebbe sembrare il testo sparito. Errore chiaro in
     * Zeno Start, niente invio a meta'. ([requireText] resta per compatibilita'
     * dei chiamanti: il blocco vale in ogni caso.)
     */
    fun sendBlockReason(text: String, beatExpected: Boolean, requireText: Boolean): String? = when {
        text.isBlank() && beatExpected ->
            "Questo progetto non ha testo in Zeno Start. Scrivi il testo prima di mandarlo a Zeno REC: il solo beat non parte."
        text.isBlank() ->
            "Scrivi il testo prima di mandarlo a Zeno REC."
        else -> null
    }

    /** Tipo MIME dell'intent: il piu' stretto possibile per il contenuto vero. */
    fun mimeFor(hasText: Boolean, hasBeat: Boolean): String = when {
        hasText && hasBeat -> "*/*"
        hasBeat -> "audio/*"
        else -> "text/plain"
    }
}
