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
 * Dizionario in `assets/rimario.txt.dat` (~123k parole, ~0,5 MB):
 * una parola per riga, suffisso "\t1" = inglesismo.
 * Fonte italiano: pacchetto npm an-array-of-italian-words 1.2.0 (MIT).
 *
 * Uso: [load] una volta fuori dal main thread (indicizza in memoria,
 * ~123k entry), poi [search] è una lookup su mappa: istantanea, anche
 * dal main thread. Istanza riusabile e thread-safe dopo il load.
 */
class Rimario private constructor(private val context: Context) {
    data class RhymeEntry(val word: String, val english: Boolean, val syllables: Int, val key: String, val assonance: String)
    data class RhymeResult(val exact: List<RhymeEntry>, val assonant: List<RhymeEntry>)
    val size: Int = 55313
    private val shardCache = java.util.concurrent.ConcurrentHashMap<String, Map<String, List<RhymeEntry>>>()
    private fun safe(s: String) = s.map { if (it.isLetterOrDigit()) it else '_' }.joinToString("").ifEmpty { "_" }
    private fun loadShard(prefix: String): Map<String, List<RhymeEntry>> = shardCache.getOrPut(prefix) {
        val map = HashMap<String, MutableList<RhymeEntry>>()
        runCatching {
            context.assets.open("rimario/k/${safe(prefix)}.txt.dat").use { raw ->
                BufferedReader(InputStreamReader(GZIPInputStream(raw), Charsets.UTF_8), 32768).useLines { lines ->
                    for (line in lines) { val a=line.split('\t'); if(a.size>=3) map.getOrPut(a[0]){mutableListOf()} += RhymeEntry(a[1], a[2]=="1", 0, a[0], "") }
                }
            }
        }
        map
    }
    private fun loadAssonance(ass: String): List<RhymeEntry> {
        val out=mutableListOf<RhymeEntry>()
        runCatching { context.assets.open("rimario/a/${safe(ass)}.txt.dat").use { raw ->
            BufferedReader(InputStreamReader(GZIPInputStream(raw), Charsets.UTF_8), 32768).useLines { lines ->
                for(line in lines){val a=line.split('\t'); if(a.size>=2) out+=RhymeEntry(a[0],a[1]=="1",0,"",ass)}
            } } }
        return out
    }
    fun search(query: String, includeEnglish: Boolean = true, syllables: Int? = null, limit: Int = 80): RhymeResult {
        val q=lastWord(query); if(q.isEmpty()||limit<=0) return RhymeResult(emptyList(),emptyList())
        // Inglesismi comuni: prova anche chiave inglese se quella italiana non trova nulla.
        var key=rhymeKey(q,false); var exact=loadShard(key.take(2))[key].orEmpty()
        if(exact.isEmpty()){ val ek=rhymeKey(q,true); val e=loadShard(ek.take(2))[ek].orEmpty(); if(e.isNotEmpty()){key=ek;exact=e} }
        fun ok(e:RhymeEntry)=e.word!=q&&(includeEnglish||!e.english)
        // Ordine professionale: prima rima più lunga/forte, poi assonanze
        // più vicine. Punteggio sul finale fonetico comune, vocali finali,
        // numero di sillabe e lunghezza; a pari forza parole più brevi.
        fun commonSuffix(a:String,b:String):Int{var n=0;while(n<a.length&&n<b.length&&a[a.length-1-n]==b[b.length-1-n])n++;return n}
        fun score(e:RhymeEntry,exactRhyme:Boolean):Int{
            val qp=phonetic(q,e.english); val wp=phonetic(e.word,e.english)
            val suffix=commonSuffix(qp,wp)
            val qv=qp.filter{it in "aeiouAEOUY"}; val wv=wp.filter{it in "aeiouAEOUY"}
            val vowelSuffix=commonSuffix(qv,wv)
            val syllablePenalty=kotlin.math.abs(syllables(q)-syllables(e.word))*18
            val lengthPenalty=kotlin.math.abs(q.length-e.word.length)*3
            return (if(exactRhyme)10000 else 0)+suffix*120+vowelSuffix*55-syllablePenalty-lengthPenalty-(if(e.english)4 else 0)
        }
        val ex=exact.filter(::ok).sortedWith(compareByDescending<RhymeEntry>{score(it,true)}.thenBy{it.word.length}.thenBy{it.word}).take(limit)
        val seen=ex.mapTo(HashSet()){it.word}
        val ass=assonanceKey(q,false)
        val assonant=if(ass.length>=2) loadAssonance(ass).filter{ok(it)&&it.word !in seen}
            .sortedWith(compareByDescending<RhymeEntry>{score(it,false)}.thenBy{it.word.length}.thenBy{it.word}).take(limit) else emptyList()
        return RhymeResult(ex,assonant)
    }
    companion object {
        @Volatile private var instance: Rimario? = null
        fun load(context: Context): Rimario = instance ?: synchronized(this){ instance ?: Rimario(context.applicationContext).also{instance=it} }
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
                if ("gli" in w) w = w.replace("gli", "Li")
                if ("gn" in w) w = w.replace("gn", "Ni")
                if ("che" in w) w = w.replace("che", "ke")
                if ("chi" in w) w = w.replace("chi", "ki")
                if ("ghe" in w) w = w.replace("ghe", "ge")
                if ("ghi" in w) w = w.replace("ghi", "gi")
                if ("qu" in w) w = w.replace("qu", "k")
                if ("sce" in w) w = w.replace("sce", "Se")
                if ("sci" in w) w = w.replace("sci", "Si")
                w = w.replace("uo", "o")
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
