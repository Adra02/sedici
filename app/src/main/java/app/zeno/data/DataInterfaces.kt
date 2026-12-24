package app.zeno.data

/**
 * Contratto tra UI ZENO e dati (blocco note, rimario, online, aggiornamenti).
 * Vedi README-UI.md. Niente rete/disco nella UI: solo queste interfacce.
 */

/** Blocco note: un unico testo libero, salvato in automatico. */
interface NotesRepository {
    fun loadNote(): String

    /**
     * Chiamata a ogni modifica del testo: l'implementazione deve fare
     * debounce/scrittura asincrona da sola, senza bloccare la UI.
     */
    fun saveNote(text: String)
}

/** Rime divise come cercarime.it: perfette prima, imperfette separate. */
data class RhymeSections(
    val perfect: List<String> = emptyList(),
    val imperfect: List<String> = emptyList(),
)

/** Rimario. Risposte asincrone: il callback può arrivare da qualsiasi thread. */
interface RhymingDictionary {
    /**
     * Rime per [word]: perfette (stessa terminazione accentata) e
     * imperfette assonanti/consonanti, ordinate per lunghezza e
     * alfabeto, inglesismi rap/trap inclusi.
     */
    fun rhymesFor(word: String, onResult: (RhymeSections) -> Unit)
}

data class UpdateInfo(
    val versionName: String,
    val downloadUrl: String,
    val notes: String = "",
)

/** Aggiornamento automatico dell'app. */
interface UpdateChecker {
    /** [onResult] riceve null se non c'è nessun aggiornamento (o se offline). */
    fun checkForUpdate(onResult: (UpdateInfo?) -> Unit)

    /**
     * Scarica e avvia l'installazione. L'implementazione gestisce
     * FileProvider/permesso "installa app sconosciute" e notifica.
     */
    fun downloadAndInstall(info: UpdateInfo)

    /** "Dopo": nasconde l'avviso per questa versione per 24 ore. */
    fun snooze(versionName: String)
}

/** Stato connessione: la UI lo mostra in home, il motore lo usa per l'online. */
interface ConnectivityMonitor {
    val isOnline: Boolean
    fun addListener(listener: () -> Unit)
    fun removeListener(listener: () -> Unit)
}

/** Tutte le dipendenze dati che servono alla UI, in un unico oggetto. */
data class ZenoData(
    val notes: NotesRepository,
    val rhymes: RhymingDictionary,
    val updates: UpdateChecker,
    val connectivity: ConnectivityMonitor,
)
