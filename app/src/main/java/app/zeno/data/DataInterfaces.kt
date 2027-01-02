package app.zeno.data

/**
 * Contratto tra UI Zeno Start e dati (blocco note, rimario, online, aggiornamenti).
 * Vedi README-UI.md. Niente rete/disco nella UI: solo queste interfacce.
 */

/** Un progetto: testo suo + beat suo (il beat lo mette utente a mano). */
data class ZenoProject(
    val id: String,
    val title: String,
    val preview: String,
    val updatedAt: Long,
    val hasBeat: Boolean,
    val beatName: String,
)

/** Lista progetti tipo Notes del telefono: schede, nuovo con +, autosave. */
interface ProjectsRepository {
    fun listProjects(): List<ZenoProject>
    fun createProject(): String
    /** Returns false when a verified local recovery copy could not be made. */
    fun deleteProject(id: String): Boolean
    fun deletedProjects(): List<ZenoProject> = emptyList()
    /** Restores a trashed project as a new project copy with a fresh local ID. */
    fun restoreDeletedProject(id: String): String? = null
    /** Repository testo del progetto (autosave suo). */
    fun notesFor(id: String): NotesRepository
    /** true se progetto vuoto senza beat: da buttare tornando alla lista. */
    fun isEmptyProject(id: String): Boolean
    fun flush()
}

/** Blocco note: un unico testo libero, salvato in automatico. */
interface NotesRepository {
    fun loadNote(): String

    /**
     * Chiamata a ogni modifica del testo: l'implementazione deve fare
     * debounce/scrittura asincrona da sola, senza bloccare la UI.
     */
    fun saveNote(text: String)

    /**
     * Scrive subito su disco il testo in attesa (niente debounce):
     * prima di mandare il progetto a Zeno REC. Chiamare fuori dal main thread.
     */
    fun flush() {}

    /** Cancella il testo solo dopo aver conservato una copia verificabile. */
    fun clearWithUndo(): Boolean = false

    /** Ripristina l'ultima copia conservata da [clearWithUndo]. */
    fun restoreClearedNote(): String? = null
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
    fun checkForUpdateManually(onResult: (UpdateInfo?, String?) -> Unit) =
        checkForUpdate { onResult(it, null) }

    /**
     * Scarica e avvia l'installazione. L'implementazione gestisce
     * FileProvider/permesso "installa app sconosciute" e notifica.
     */
    fun downloadAndInstall(info: UpdateInfo)
    fun downloadAndInstall(
        info: UpdateInfo,
        onProgress: (Int) -> Unit,
        onError: (String) -> Unit,
    ) = downloadAndInstall(info)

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
    val projects: ProjectsRepository,
    val rhymes: RhymingDictionary,
    val updates: UpdateChecker,
    val connectivity: ConnectivityMonitor,
)
