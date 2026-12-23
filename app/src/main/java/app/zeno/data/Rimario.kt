package app.zeno.data

import android.content.Context
import java.io.BufferedReader
import java.io.InputStreamReader
import java.text.Normalizer
import java.util.zip.GZIPInputStream

/**
 * Rimario offline italiano (+ inglesismi rap/trap), porting 1:1 della logica
 * di `sedici/src/core.ts` (cleanWord/phonetic/rhymeKey/searchRhymes), così le
 * rime trovate sono le stesse della versione precedente.
 *
 * Dizionario in `assets/rimario.txt.gz` (~123k parole, ~0,5 MB):
 * una parola per riga, suffisso "\t1" = inglesismo.
 * Fonte italiano: pacchetto npm an-array-of-italian-words 1.2.0 (MIT).
 *
 * Uso: [load] una volta fuori dal main thread (indicizza in memoria,
 * ~123k entry), poi [search] è una lookup su mappa: istantanea, anche
 * dal main thread. Istanza riusabile e thread-safe dopo il load.
 */
class Rimario private constructor(
    private val byKey: Map<String, List<RhymeEntry>>,
    private val byAssonance: Map<String, List<RhymeEntry>>,
    private val englishWords: Set<String>,
    /** Numero totale di parole indicizzate. */
    val size: Int,
) {
    data class RhymeEntry(
        val word: String,
        val english: Boolean,
        val syllables: Int,
        val key: String,
        val assonance: String,
    )

    data class RhymeResult(
        /** Stessa chiave fonetica finale: rima piena. */
        val exact: List<RhymeEntry>,
        /** Stesse vocali finali: assonanza. */
        val assonant: List<RhymeEntry>,
    )

    /**
     * Rime per l'ultima parola di [query] (accetta anche una barra intera).
     * @param includeEnglish includi gli inglesismi rap/trap (default sì).
     * @param syllables se non null, solo parole con quel numero di sillabe.
     * @param limit massimo per ciascuna delle due liste.
     */
    fun search(
        query: String,
        includeEnglish: Boolean = true,
        syllables: Int? = null,
        limit: Int = 80,
    ): RhymeResult {
        val q = lastWord(query)
        if (q.isEmpty() || limit <= 0) return RhymeResult(emptyList(), emptyList())
        val isEnglish = q in englishWords
        val key = rhymeKey(q, isEnglish)
        val ass = assonanceKey(q, isEnglish)
        fun ok(e: RhymeEntry) =
            e.word != q && (includeEnglish || !e.english) && (syllables == null || e.syllables == syllables)
        val exact = byKey[key].orEmpty().filter(::ok).take(limit)
        val exactWords = exact.mapTo(HashSet()) { it.word }
        val assonant = if (ass.length >= 2)
            byAssonance[ass].orEmpty().filter { ok(it) && it.word !in exactWords }.take(limit)
        else emptyList()
        return RhymeResult(exact, assonant)
    }

    companion object {
        const val ASSET_NAME = "rimario.txt.gz"

        @Volatile private var instance: Rimario? = null

        /** Carica (una sola volta) e indicizza. Chiamare fuori dal main thread. */
        fun load(context: Context): Rimario {
            instance?.let { return it }
            return synchronized(this) {
                instance ?: build(context).also { instance = it }
            }
        }

        private fun build(context: Context): Rimario {
            val byKey = HashMap<String, MutableList<RhymeEntry>>()
            val byAss = HashMap<String, MutableList<RhymeEntry>>()
            val english = HashSet<String>()
            var count = 0
            context.applicationContext.assets.open(ASSET_NAME).use { raw ->
                BufferedReader(InputStreamReader(GZIPInputStream(raw), Charsets.UTF_8)).useLines { lines ->
                    for (line in lines) {
                        if (line.isEmpty() || line.startsWith("#")) continue
                        val tab = line.indexOf('\t')
                        val word = if (tab >= 0) line.substring(0, tab) else line
                        val eng = tab >= 0 && line.substring(tab + 1) == "1"
                        if (word.length < 3) continue
                        val entry = RhymeEntry(
                            word = word, english = eng,
                            syllables = maxOf(1, syllables(word)),
                            key = rhymeKey(word, eng),
                            assonance = assonanceKey(word, eng),
                        )
                        byKey.getOrPut(entry.key) { mutableListOf() } += entry
                        byAss.getOrPut(entry.assonance) { mutableListOf() } += entry
                        if (eng) english += word
                        count++
                    }
                }
            }
            return Rimario(byKey, byAss, english, count)
        }

        // ---- porting core.ts: stesse regole, stessi risultati ----

        // Pattern precompilati: crearli per parola rendeva l'indicizzazione
        // di 123k parole lentissima (misurato ~17 s su JVM desktop).
        private val COMBINING_MARKS = Regex("\\p{Mn}+")
        private val NON_WORD_CHARS = Regex("[^a-z'-]")
        private val WHITESPACE = Regex("\\s+")
        private val GLIDE = Regex("([iu])([aeo])")
        private val DOUBLE_LETTER = Regex("(.)\\1+")
        private val EN_TION = Regex("tion$")
        private val EN_SION = Regex("sion$")
        private val EN_TURE = Regex("ture$")
        private val EN_OW_END = Regex("ow$")
        private val EN_O_END = Regex("o$")
        private val EN_Y_END = Regex("y$")
        private val EN_E_END = Regex("e$")

        fun cleanWord(raw: String?): String {
            if (raw == null) return ""
            // Via veloce: le parole dell'asset sono già pulite (a-z, ', -).
            if (raw.isNotEmpty() && raw.all { it in 'a'..'z' || it == '\'' || it == '-' })
                return raw.trim('\'')
            val noAccents = Normalizer.normalize(raw.lowercase(), Normalizer.Form.NFD)
                .replace(COMBINING_MARKS, "")
            return noAccents.replace(NON_WORD_CHARS, "").trim('\'')
        }

        fun lastWord(line: String?): String =
            cleanWord(line?.trim()?.split(WHITESPACE)?.lastOrNull() ?: "")

        fun phonetic(word: String?, english: Boolean = false): String {
            var w = cleanWord(word).replace("-", "").replace("'", "")
            if (w.isEmpty()) return ""
            w = if (english) {
                w.replace(EN_TION, "scion").replace(EN_SION, "scion")
                    .replace(EN_TURE, "ciur")
                    .replace("ight", "ait").replace("eigh", "ei").replace("igh", "ai")
                    .replace("ph", "f").replace("ck", "k").replace("qu", "kw").replace("x", "ks")
                    .replace("ch", "c").replace("sh", "sc").replace("th", "t").replace("wh", "u")
                    .replace("ea", "i").replace("ee", "i").replace("oo", "u")
                    .replace(EN_OW_END, "O").replace("ow", "U").replace("ou", "U").replace("oa", "O")
                    .replace("ay", "E").replace("ey", "E").replace("ai", "A")
                    .replace("oi", "Y").replace("oy", "Y")
                    .replace(EN_O_END, "O").replace(EN_Y_END, "i")
                    .replace(EN_E_END, "").replace("h", "")
            } else {
                // Guardie contains: niente allocazioni per regole assenti
                // (la maggior parte delle 123k parole ne usa poche).
                if ("gli" in w) w = w.replace("gli", "li")
                if ("gn" in w) w = w.replace("gn", "ni")
                if ("che" in w) w = w.replace("che", "ke")
                if ("chi" in w) w = w.replace("chi", "ki")
                if ("ghe" in w) w = w.replace("ghe", "ge")
                if ("ghi" in w) w = w.replace("ghi", "gi")
                if ("qu" in w) w = w.replace("qu", "kw")
                w = w.replace(GLIDE, "$2")
                if ("h" in w) w = w.replace("h", "")
                if ("z" in w) w = w.replace("z", "ts")
                if ("x" in w) w = w.replace("x", "ks")
                if ("y" in w) w = w.replace("y", "i")
                if ("j" in w) w = w.replace("j", "i")
                if ("w" in w) w = w.replace("w", "u")
                w
            }
            return w.replace(DOUBLE_LETTER, "$1")
        }

        private const val VOWELS = "aeiouAEOUY"

        fun rhymeKey(word: String?, english: Boolean = false): String {
            val p = phonetic(word, english)
            val groups = mutableListOf<Int>()
            for (i in p.indices) {
                if (p[i] in VOWELS && (i == 0 || p[i - 1] !in VOWELS)) groups += i
            }
            if (groups.isEmpty()) return p
            return p.substring(if (groups.size >= 2) groups[groups.size - 2] else groups[0])
        }

        fun assonanceKey(word: String?, english: Boolean = false): String =
            rhymeKey(word, english).filter { it in VOWELS }

        /** Stima sillabe come in core.ts (gruppi vocalici + iati a/e/o). */
        fun syllables(line: String?): Int {
            if (line == null) return 0
            var n = 0
            var prevVowel = false
            var prevStrong = false // vocale a/e/o (anche accentata) precedente
            for (c in if (line.any { it.isUpperCase() }) line.lowercase() else line) {
                val vowel = c in "aeiouàèéìíòóùúy"
                val strong = c in "aeoàèéòóìù"
                if (vowel && !prevVowel) n++
                if (strong && prevStrong) n++ // iato: due sillabe
                prevVowel = vowel
                prevStrong = strong
            }
            return n
        }
    }
}
