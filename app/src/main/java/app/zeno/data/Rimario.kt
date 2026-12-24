package app.zeno.data

import android.content.Context
import java.io.BufferedReader
import java.io.InputStreamReader
import java.text.Normalizer
import java.util.zip.GZIPInputStream

/**
 * Rimario offline italiano (+ inglesismi rap/trap), logica fonetica italiana + gate severo:
 * se una parola non suona davvero in rima, non viene mostrata proprio.
 * Prima rime forti e utili/semantiche per rap, poi assonanze deboli.
 *
 * Dizionario a shard in `assets/rimario/k|a/ *.txt.dat` (55.611 parole):
 * chiave, parola, suffisso inglesismo.
 * Fonte italiano: pacchetto npm an-array-of-italian-words 1.2.0 (MIT).
 *
 * Uso: [search] carica solo lo shard della chiave: istantanea.
 */
class Rimario private constructor(private val context: Context) {
    data class RhymeEntry(val word: String, val english: Boolean, val syllables: Int, val key: String, val assonance: String)
    data class RhymeResult(val exact: List<RhymeEntry>, val assonant: List<RhymeEntry>)
    val size: Int = 55611
    private val shardCache = java.util.concurrent.ConcurrentHashMap<String, Map<String, List<RhymeEntry>>>()
    private val assonanceCache = java.util.concurrent.ConcurrentHashMap<String, List<RhymeEntry>>()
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
    private fun loadAssonance(ass: String): List<RhymeEntry> = assonanceCache.getOrPut(ass) {
        val out=mutableListOf<RhymeEntry>()
        runCatching { context.assets.open("rimario/a/${safe(ass)}.txt.dat").use { raw ->
            BufferedReader(InputStreamReader(GZIPInputStream(raw), Charsets.UTF_8), 32768).useLines { lines ->
                for(line in lines){val a=line.split('\t'); if(a.size>=2) out+=RhymeEntry(a[0],a[1]=="1",0,"",ass)}
            } } }
        out
    }
    fun search(query: String, includeEnglish: Boolean = true, syllableFilter: Int? = null, limit: Int = 80): RhymeResult {
        val q = lastWord(query)
        if (q.isEmpty() || limit <= 0) return RhymeResult(emptyList(), emptyList())

        // Pool candidati: chiave esatta, chiave-suffisso (paura/oscura,
        // guerra/terra), chiave inglese, assonanze. Poi gate severo:
        // se non suona davvero, la parola non viene mostrata proprio.
        val pool = LinkedHashMap<String, Pair<RhymeEntry, Boolean>>()
        fun add(entry: RhymeEntry, exact: Boolean) {
            val old = pool[entry.word]
            if (old == null || (exact && !old.second)) pool[entry.word] = entry to exact
        }
        val key = rhymeKey(q, false)
        for (k in listOf(key, if (key.length > 3) key.drop(1) else "")) {
            if (k.isNotEmpty()) loadShard(k.take(2))[k].orEmpty().forEach { add(it, true) }
        }
        val englishKey = rhymeKey(q, true)
        loadShard(englishKey.take(2))[englishKey].orEmpty().forEach { add(it, true) }
        val ass = assonanceKey(q, false)
        for (a in listOf(ass, if (ass.length > 2) ass.takeLast(2) else "")) {
            if (a.length >= 2) loadAssonance(a).forEach { add(it, false) }
        }
        for (w in EXTRA_RAP) {
            if (w == q) continue
            val wk = rhymeKey(w, true)
            if (wk == englishKey) add(RhymeEntry(w, true, 0, wk, ""), true)
            else if (wk.filter { it in "aeiouAEOUY" } == englishKey.filter { it in "aeiouAEOUY" }) {
                add(RhymeEntry(w, true, 0, wk, ""), false)
            }
        }
        val priority = PRIORITY[q].orEmpty()
        for (w in priority) {
            if (w != q && w !in pool) {
                val en = w in EXTRA_RAP
                add(RhymeEntry(w, en, 0, rhymeKey(w, en), ""), rhymeKey(w, en) == rhymeKey(q, en))
            }
        }

        // Frammenti da elisione (sita, ontrada, adre...): suffissi di
        // parole più lunghe presenti nel pool, mai mostrati se non utili.
        val suffixes = HashSet<String>()
        for (other in pool.keys) {
            for (drop in 1..3) {
                if (other.length - drop >= 3) suffixes += other.drop(drop)
            }
        }

        fun commonSuffix(a: String, b: String): Int {
            var n = 0
            while (n < a.length && n < b.length && a[a.length - 1 - n] == b[b.length - 1 - n]) n++
            return n
        }
        fun relatedConsonant(qp: String, wp: String): Boolean {
            val a = qp.lastOrNull { it !in "aeiouAEOUY" } ?: return false
            val b = wp.lastOrNull { it !in "aeiouAEOUY" } ?: return false
            if (a == b) return true
            val pair = setOf(a, b)
            return pair in RELATED
        }
        fun validWord(w: String, en: Boolean): Boolean {
            if (w.length < 3 && w !in EXTRA_RAP) return false
            if (w.none { it in "aeiou" }) return false
            if (w.zipWithNext().any { it.first == it.second && it.first !in "aeiou" } &&
                w.length >= 2 && w[0] == w[1]) return false
            if (listOf("aa", "ee", "ii", "oo", "uu").any { it in w }) return false
            if (!en) {
                if (w.last() !in "aeiou") return false
                if (w.any { it in "jkwxy" }) return false
                val onset = w.takeWhile { it !in "aeiou" }
                if (onset.isNotEmpty() && onset !in ONSETS) return false
            }
            var run = 0
            for (c in w) {
                run = if (c in "aeiou") 0 else run + 1
                if (run > 3) return false
            }
            return true
        }

        data class Scored(val entry: RhymeEntry, val tier: Int, val score: Int)
        val scored = mutableListOf<Scored>()
        for ((w, pair) in pool) {
            val (entry, exact) = pair
            if (w == q || w in BLACKLIST) continue
            if (!includeEnglish && entry.english) continue
            val useful = w in USEFUL || w in priority
            if (!useful) {
                if (w in suffixes || w.length < 6) continue
                if (q in w || phonetic(q, entry.english) in phonetic(w, entry.english)) continue
                if (phonetic(w, entry.english) == phonetic(q, entry.english)) continue
            }
            if (!validWord(w, entry.english)) continue
            if (SUPERLATIVE.containsMatchIn(w) && !SUPERLATIVE.containsMatchIn(q)) continue
            if (w.endsWith("mente") && !q.endsWith("mente")) continue

            val qp = phonetic(q, entry.english)
            val wp = phonetic(w, entry.english)
            val suffix = commonSuffix(qp, wp)
            val vowelSuffix = commonSuffix(
                qp.filter { it in "aeiouAEOUY" },
                wp.filter { it in "aeiouAEOUY" },
            )
            val syllableDiff = kotlin.math.abs(syllables(q) - syllables(w))
            if (syllableDiff >= 2 && !useful) continue
            if (!entry.english && q.last() in "aeiou" && w.last() != q.last()) continue
            if (ABSTRACT_ITA.containsMatchIn(w) && syllables(w) >= 4 && !useful) continue

            // Gate sonoro severo: rime forti tier 4/3, assonanze solo
            // se vocali finali e consonante finale suonano davvero.
            val tier = if (exact) {
                when {
                    (suffix >= 3 && (vowelSuffix >= 2 || syllables(q) <= 1)) ||
                        (syllables(q) <= 1 && suffix >= 1 && vowelSuffix >= 1) -> 4
                    suffix >= 2 && (vowelSuffix >= 2 || syllables(q) <= 1) && syllableDiff <= 1 -> 3
                    else -> continue
                }
            } else {
                if (vowelSuffix >= 2 && syllableDiff <= 1 &&
                    (suffix >= 2 || (suffix >= 1 && relatedConsonant(qp, wp))) &&
                    (useful || suffix >= 3)
                ) 2 else continue
            }

            var score = tier * 1200 + minOf(suffix, 4) * 180 + vowelSuffix * 90 -
                syllableDiff * 120 - kotlin.math.abs(q.length - w.length) * 12
            val priorityIndex = priority.indexOf(w)
            if (priorityIndex >= 0) score += 5000 - priorityIndex * 350
            if (w in USEFUL) score += 700
            if (w in DEMOTE) score -= 1800
            if (q in w) score -= 500
            if (entry.english) score -= 30
            scored += Scored(entry, tier, score)
        }
        val ranked = scored.sortedWith(
            compareByDescending<Scored> { it.score }.thenBy { it.entry.word.length }.thenBy { it.entry.word },
        )
        val exactRanked = ranked.filter { it.tier >= 3 }
        val assonantRanked = ranked.filter { it.tier == 2 }
        // Rime forti prima, ma riserva spazio alle assonanze utili:
        // non devono restare sepolte sotto 40 rime esatte obscure.
        val exactCap = maxOf(1, limit * 7 / 10)
        val exactTake = minOf(exactRanked.size, maxOf(exactCap, limit - assonantRanked.size))
        val assonantTake = minOf(assonantRanked.size, limit - exactTake)
        return RhymeResult(
            exactRanked.take(exactTake).map { it.entry },
            assonantRanked.take(assonantTake).map { it.entry },
        )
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
            // Nuclei vocalici: i/u di dittongo (bianco, guerra, sogno)
            // non sono sillaba a sé, altrimenti la chiave sbaglia.
            val groups = mutableListOf<Int>()
            for (i in p.indices) {
                val c = p[i]
                if (c !in VOWELS) continue
                if (c in "iu" && i + 1 < p.length && p[i + 1] in "aeo") continue
                if (c in "iu" && i > 0 && p[i - 1] in "aeo") continue
                groups += i
            }
            if (groups.isEmpty()) return p
            return p.substring(if (groups.size >= 2) groups[groups.size - 2] else groups[0])
        }

        fun assonanceKey(word: String?, english: Boolean = false): String =
            rhymeKey(word, english).filter { it in VOWELS }


        private val SUPERLATIVE = Regex("(issimo|issima|issimi|issime)$")
        private val ABSTRACT_ITA = Regex("(ivita|alita|erita|orita)$")
        private val ONSETS = setOf(
            "b", "c", "d", "f", "g", "l", "m", "n", "p", "q", "r", "s", "t", "v", "z",
            "bl", "br", "cl", "cr", "dr", "fl", "fr", "gl", "gr", "pl", "pr", "tr", "vr",
            "sc", "sp", "st", "sf", "sg", "sl", "sm", "sn", "sq", "sv", "gn", "ps", "pn",
            "str", "scr", "spr", "sbr", "sdr", "sgr", "spl", "sch", "ch", "gh",
        )
        private val RELATED = setOf(
            setOf('p', 't'), setOf('p', 'k'), setOf('t', 'k'),
            setOf('b', 'd'), setOf('b', 'g'), setOf('d', 'g'),
            setOf('p', 'b'), setOf('t', 'd'), setOf('k', 'g'),
            setOf('f', 'v'), setOf('s', 'z'), setOf('m', 'n'), setOf('l', 'r'),
        )
        private val BLACKLIST = setOf(
            "vernote", "atima", "omore", "uoro", "otoro", "sidoro", "mamura",
            "ivorno", "olorno", "itento", "agento", "izzolo", "inzolo", "asabia",
            "olace", "alace", "adame", "basa", "masha", "stera", "rera", "overa",
            "ivera", "sita", "nita", "lita", "itta", "ontrada", "adre", "empo",
            "voro", "orro", "assa", "asha", "rabia", "abbia", "nima", "assima",
        )
        private val DEMOTE = setOf(
            "prossima", "ultima", "minima", "massima", "anonima", "magnanima",
            "buonanima", "rianima", "ammore", "blando", "porno",
        )
        private val EXTRA_RAP = setOf(
            "flash", "crash", "trash", "dash", "splash", "clash", "smash", "show",
            "know", "low", "slow", "go", "night", "light", "fight", "right", "bright",
            "life", "knife", "wife", "time", "rhyme", "crime", "shine", "line", "fine",
            "mine", "pain", "rain", "again", "brain", "main", "train", "heart", "part",
            "start", "art", "dark", "spark", "mark", "street", "beat", "heat", "repeat",
            "feat", "dream", "team", "scream", "cream", "real", "deal", "feel", "steel",
            "free", "king", "ring", "thing", "sing", "bring", "black", "back", "track",
            "attack", "stack", "money", "honey", "funny", "sunny", "run", "gun", "son",
            "done", "one", "love", "above", "dove", "blood", "flood", "mud", "god",
            "squad", "hard", "scar", "star", "far", "car", "bar", "war", "more", "door",
            "floor", "core", "score",
        )
        // Parole utili in rap: a pari suono salgono prima delle obscure.
        private val USEFUL = setOf(
            "spera", "sfera", "vera", "sera", "vorace", "vivace", "esame", "ruolo",
            "adoro", "sonoro", "autostrada", "maltempo", "umore", "tumore", "note",
            "cuore", "amore", "anima", "cambia", "scambia", "vittima", "stima",
            "clima", "cima", "intima", "ottima", "infima", "tassa", "passa", "ruote",
            "vuote", "trote", "quote", "polo", "bozzolo", "lenzuolo", "consolo",
            "tondo", "sfondo", "corno", "torno", "attorno", "contorno", "cento",
            "mento", "tento", "stento", "palanco", "franco", "manco", "branco",
            "lacrima", "rima", "prima", "dolore", "valore", "rumore", "timore",
            "calore", "colore", "errore", "onore", "sudore", "mezzanotte", "stanotte",
            "botte", "lotte", "rotte", "uscita", "partita", "ferita", "salita",
            "malavita", "finita", "spada", "lampada", "contrada", "banda", "bisogno",
            "oscura", "sicura", "dura", "mura", "cura", "natura", "cercando",
            "parlando", "pensando", "andando", "guardando", "cantando", "sognando",
            "gridando", "oro", "coro", "lavoro", "tesoro", "volo", "suolo", "assolo",
            "game", "flame", "trame", "gabbia", "sabbia", "massa", "bassa", "cassa",
            "padre", "madre", "squadre", "terra", "serra", "capace", "tace", "esangue",
            "bianco", "fianco", "banco", "vento", "dentro", "centro", "sento",
            "momento", "spento", "lento", "fondo", "profondo", "secondo", "ritorno",
            "intorno", "sogno", "flash", "crash", "trash", "stash", "dash", "clash",
            "smash", "splash", "glow", "blow", "show", "slow", "low", "know", "bro",
        )
        // Affinità semantiche rap: anima -> lacrima prima di prossima.
        private val PRIORITY: Map<String, List<String>> = mapOf(
            "anima" to listOf("lacrima", "rima", "prima", "vittima", "stima", "clima", "cima", "intima", "ottima"),
            "amore" to listOf("cuore", "dolore", "valore", "rumore", "timore", "calore", "colore", "errore", "onore", "sudore"),
            "cuore" to listOf("amore", "dolore", "rumore", "timore", "valore", "colore", "errore"),
            "dolore" to listOf("cuore", "amore", "valore", "rumore", "timore", "calore", "colore", "errore"),
            "notte" to listOf("mezzanotte", "stanotte", "botte", "lotte", "rotte", "note", "banconote"),
            "vita" to listOf("uscita", "partita", "ferita", "salita", "malavita", "finita", "smarrita", "infinita"),
            "strada" to listOf("spada", "lampada", "contrada", "banda", "calda"),
            "sogno" to listOf("bisogno"),
            "paura" to listOf("oscura", "sicura", "dura", "mura", "cura", "pura", "futura", "natura"),
            "quando" to listOf("cercando", "parlando", "pensando", "andando", "guardando", "cantando", "sognando", "gridando"),
            "loro" to listOf("oro", "coro", "toro", "lavoro", "tesoro", "ristoro"),
            "solo" to listOf("volo", "suolo", "assolo", "consolo", "lenzuolo"),
            "fame" to listOf("game", "flame", "name", "trame", "lame", "rame", "infame"),
            "rabbia" to listOf("gabbia", "sabbia", "cambia", "scambia"),
            "casa" to listOf("massa", "bassa", "cassa", "rasa", "tassa", "passa"),
            "madre" to listOf("padre", "squadre", "quadre"),
            "padre" to listOf("madre", "squadre", "quadre"),
            "guerra" to listOf("terra", "serra", "afferra", "sotterra"),
            "pace" to listOf("capace", "tace", "face", "space", "brace"),
            "sangue" to listOf("esangue", "langue", "angue"),
            "lacrima" to listOf("anima", "rima", "prima", "vittima", "stima", "clima", "cima", "intima"),
            "stanco" to listOf("bianco", "fianco", "banco", "manco", "franco"),
            "tempo" to listOf("vento", "dentro", "centro", "sento", "momento", "spento", "lento"),
            "vento" to listOf("tempo", "dentro", "sento", "momento", "spento", "lento", "centro"),
            "mondo" to listOf("fondo", "profondo", "secondo", "rotondo"),
            "giorno" to listOf("ritorno", "intorno", "forno", "torno", "corno"),
            "cash" to listOf("flash", "crash", "trash", "stash", "dash", "clash", "smash", "splash"),
            "flow" to listOf("glow", "blow", "show", "slow", "low", "know", "bro", "go"),
        )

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
