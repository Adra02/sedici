package app.zeno.data

import android.content.Context
import java.io.BufferedReader
import java.io.InputStreamReader
import java.text.Normalizer
import java.util.zip.GZIPInputStream

/**
 * Rimario offline come cercarime.it.
 *
 * - Rime PERFETTE: stessa terminazione fonetica dalla vocale accentata
 *   (anima -> rianima, buonanima, magnanima; amore -> cuore, dolore...).
 * - Rime IMPERFETTE (separate): terminazione che differisce di un solo
 *   suono, stessa vocale finale e stesso numero di sillabe dall'accento
 *   (anima -> fatima, manica, minima, panama, panica, tanica...):
 *   sono le assonanti/consonanti del sito.
 * - Ordinamento in entrambe: lunghezza crescente, poi alfabetico.
 * - Parole vere: dizionario validato con Hunspell it_IT (44.245 parole)
 *   piu' inglesismi/slang rap. Niente frammenti o parole inventate.
 *
 * Asset a shard gzip in `assets/rimario/p|i/<prefisso>.txt.dat`:
 * righe `chiave<TAB>parola1 parola2 ...` gia' ordinate; la ricerca
 * carica solo lo shard della chiave: istantanea.
 */
class Rimario private constructor(private val context: Context) {
    data class RhymeResult(val perfect: List<String>, val imperfect: List<String>)
    val size: Int = 45188
    private val cache = java.util.concurrent.ConcurrentHashMap<String, Map<String, List<String>>>()

    private fun safe(s: String) = s.map { if (it.isLetterOrDigit()) it else '_' }.joinToString("").ifEmpty { "_" }

    private fun loadShard(kind: String, prefix: String): Map<String, List<String>> {
        cache["$kind/$prefix"]?.let { return it }
        val map = HashMap<String, List<String>>()
        val loaded = runCatching {
            context.assets.open("rimario/$kind/${safe(prefix)}.txt.dat").use { raw ->
                BufferedReader(InputStreamReader(GZIPInputStream(raw), Charsets.UTF_8), 32768).useLines { lines ->
                    for (line in lines) {
                        val tab = line.indexOf('\t')
                        if (tab > 0) {
                            val words = line.substring(tab + 1).split(' ').filter { it.isNotEmpty() }
                            map[line.substring(0, tab)] = words
                        }
                    }
                }
            }
        }.let { it.isSuccess || it.exceptionOrNull() is java.io.FileNotFoundException }
        // Shard non letto (errore transitorio): non mettere in cache il vuoto.
        if (loaded) cache["$kind/$prefix"] = map
        return map
    }

    fun search(query: String, limitPerfect: Int = Int.MAX_VALUE, limitImperfect: Int = 140): RhymeResult {
        val rawWord = lastWord(query)
        val q = cleanWord(rawWord)
        if (q.length < 2) return RhymeResult(emptyList(), emptyList())
        val key = rhymeKey(rawWord)
        if (key.isEmpty()) return RhymeResult(emptyList(), emptyList())
        val prefix = key.take(2)
        val perfect = loadShard("p", prefix)[key].orEmpty()
            .filter { it != q }.take(limitPerfect)
        val perfectSet = perfect.toHashSet()
        val imperfect = loadShard("i", prefix)[key].orEmpty()
            .filter { it != q && it !in perfectSet }.take(limitImperfect)
        return RhymeResult(perfect, imperfect)
    }

    companion object {
        @Volatile private var instance: Rimario? = null
        fun load(context: Context): Rimario =
            instance ?: synchronized(this) { instance ?: Rimario(context.applicationContext).also { instance = it } }

        private val COMBINING_MARKS = Regex("\\p{Mn}+")
        private val NON_WORD_CHARS = Regex("[^a-z'-]")
        private val WHITESPACE = Regex("\\s+")

        fun cleanWord(raw: String?): String {
            if (raw.isNullOrEmpty()) return ""
            if (raw.all { it in 'a'..'z' || it == '\'' || it == '-' }) return raw.trim('\'')
            val noAccents = Normalizer.normalize(raw.lowercase(), Normalizer.Form.NFD)
                .replace(COMBINING_MARKS, "")
            return noAccents.replace(NON_WORD_CHARS, "").trim('\'')
        }

        fun lastWord(line: String?): String {
            val raw = line?.trim()?.split(WHITESPACE)?.lastOrNull().orEmpty()
            val normalized = Normalizer.normalize(raw.lowercase(), Normalizer.Form.NFD)
            return buildString(normalized.length) {
                normalized.forEach { char ->
                    if (char in 'a'..'z' || char == '\'' || char == '-' ||
                        Character.getType(char) == Character.NON_SPACING_MARK.toInt()
                    ) append(char)
                }
            }.trim('\'')
        }

        /** Chiave di rima: terminazione fonetica dalla vocale accentata. */
        fun rhymeKey(word: String): String {
            val w = cleanWord(word).replace("-", "").replace("'", "")
            if (w.isEmpty()) return ""
            if (w in EN_QUERY) return englishKey(w)
            val nuc = nuclei(w)
            if (nuc.isEmpty()) return w
            val explicitStress = explicitStressFromEnd(word, w)
            val idx = if (nuc.size == 1) nuc[0] else {
                val pos = (nuc.size - 1 - (explicitStress ?: stressFromEnd(w))).coerceAtLeast(0)
                nuc[pos]
            }
            return phoneticFrom(w, idx)
        }

        private fun explicitStressFromEnd(raw: String, cleaned: String): Int? {
            val decomposed = Normalizer.normalize(raw.lowercase(), Normalizer.Form.NFD)
            var letterIndex = -1
            var stressedLetter = -1
            decomposed.forEach { char ->
                when {
                    char in 'a'..'z' -> letterIndex++
                    (char == '\u0300' || char == '\u0301') &&
                        letterIndex >= 0 && cleaned.getOrNull(letterIndex)?.let { it in "aeiou" } == true ->
                        stressedLetter = letterIndex
                }
            }
            if (stressedLetter < 0) return null
            val nuclei = nuclei(cleaned)
            val stressedNucleus = nuclei.indexOfLast { it <= stressedLetter }
            return (nuclei.lastIndex - stressedNucleus).takeIf { stressedNucleus >= 0 }
        }

        private fun englishKey(w: String): String {
            if (w.endsWith("ay") || w.endsWith("ey")) return "ei"
            var s = w
            s = s.replace(Regex("tion$"), "scion").replace(Regex("sion$"), "scion")
                .replace(Regex("ture$"), "ciur")
                .replace("ight", "ait").replace("eigh", "ei").replace("igh", "ai")
                .replace("ph", "f").replace("ck", "k").replace("qu", "kw").replace("x", "ks")
                .replace("ch", "C").replace("sh", "S").replace("th", "t").replace("wh", "u")
                .replace("ea", "i").replace("ee", "i").replace("oo", "u")
                .replace(Regex("ow$"), "O").replace("ow", "U").replace("ou", "U").replace("oa", "O")
                .replace("ay", "E").replace("ey", "E").replace("ai", "A")
                .replace("oi", "Y").replace("oy", "Y")
                .replace(Regex("o$"), "O").replace(Regex("y$"), "i")
                .replace(Regex("e$"), "").replace("h", "")
            val start = s.indexOfFirst { it in "aeiouAEOUY" }
            if (start < 0) return s
            return s.substring(start)
                .replace('O', 'o').replace('E', 'e').replace('A', 'a')
                .replace('Y', 'i').replace('U', 'u')
        }

        private fun phoneticFrom(w: String, start: Int): String {
            var s = w.substring(start)
            s = s.replace("che", "ke").replace("chi", "ki").replace("ghe", "ge").replace("ghi", "gi")
            s = s.replace("sce", "Se").replace("sci", "Si").replace("gli", "Li").replace("gn", "Ni")
            s = s.replace(Regex("gu(?=[aeiou])"), "gW")
            s = s.replace("qu", "kW").replace("h", "").replace("z", "ts").replace("x", "ks")
                .replace("j", "i").replace("y", "i").replace("w", "u")
            s = s.replace(Regex("c(?=[ei])"), "C").replace(Regex("g(?=[ei])"), "G")
            s = s.replace('c', 'k')
            s = s.replace(Regex("(?<=[bcdfglmnpqrstvzkCGSNL])(i)(?=[aeou])"), "j")
            return s
        }

        private fun stressedIa(w: String): Boolean =
            w in STRESSED_IA || (w.endsWith("ia") &&
                listOf("eria", "ogia", "omia", "ofia", "esia", "asia", "usia", "attia", "ugia", "egia")
                    .any { w.endsWith(it) } &&
                w !in setOf("storia", "memoria", "vittoria", "gloria", "miseria", "materia", "seria",
                    "arteria", "asia", "aria", "grazia", "notizia", "giustizia", "amicizia", "rabbia",
                    "gabbia", "sabbia", "cambia", "scambia", "bestia", "modestia", "molestia"))

        /** Indici della vocale di ogni nucleo sillabico. */
        private fun nuclei(w: String): List<Int> {
            if (w.length > 2 && (stressedIa(w) || w in STRESSED_IO)) {
                return nuclei(w.dropLast(2)) + listOf(w.length - 2, w.length - 1)
            }
            if (w.length <= 4 && w.takeLast(2) in setOf("ia", "io", "uo", "ie") &&
                w !in setOf("quo", "sto", "pro", "bro")) {
                return nuclei(w.dropLast(2)) + listOf(w.length - 2, w.length - 1)
            }
            val res = mutableListOf<Int>()
            var i = 0
            val n = w.length
            while (i < n) {
                val c = w[i]
                if (c !in "aeiou") { i++; continue }
                if (c in "iu" && i + 1 < n && w[i + 1] in "aeo") {
                    res += i + 1; i += 2
                    if (i < n && w[i] in "iu" && (i + 1 >= n || w[i + 1] !in "aeiou")) i++
                    continue
                }
                if (c in "iu" && i + 1 < n && w[i + 1] in "iu" && w[i + 1] != c) {
                    res += i + 1; i += 2; continue
                }
                if (i + 1 < n && w[i + 1] in "iu") {
                    if (c == 'a' && w[i + 1] == 'u' && i + 2 < n && w[i + 2] == 'r') {
                        res += i; i++; continue
                    }
                    res += i; i += 2; continue
                }
                res += i; i++
            }
            return res
        }

        /** 0 = ultima sillaba (tronca), 1 = penultima (piana), 2 = terzultima (sdrucciola). */
        private fun stressFromEnd(w: String): Int {
            if (w.endsWith("rei")) return 0
            if (w in PIANE) return 1
            if (w in TRONCHE) return 0
            if (w in SDRUCCIOLE) return 2
            if (w.length >= 7 && listOf("bilita", "ivita", "osita", "alita", "erita", "orita",
                    "anita", "enita", "icita", "acita", "ocita", "arita", "urita").any { w.endsWith(it) }) return 0
            if (w.length >= 6 && (w.endsWith("itu") || w.endsWith("entu"))) return 0
            if (listOf("issimo", "issima", "issimi", "issime").any { w.endsWith(it) }) return 2
            if (listOf("abile", "ibili", "ibile", "abili", "evole", "evoli").any { w.endsWith(it) }) return 2
            if (listOf("gine", "gini", "tudine", "tudini", "udine", "udini").any { w.endsWith(it) }) return 2
            if (w.endsWith("plice") || w.endsWith("plici")) return 2
            if (w.length >= 6 && listOf("esimo", "esima", "esimi", "esime").any { w.endsWith(it) }) return 2
            if (w.length >= 7 && listOf("onimo", "onima", "onimi", "onime").any { w.endsWith(it) }) return 2
            if (w.length >= 7 && (w.endsWith("animo") || w.endsWith("anima"))) return 2
            if (listOf("ttimo", "ttima", "ssimo", "ssima").any { w.endsWith(it) }) return 2
            if (w.length >= 6 && (w.endsWith("nimo") || w.endsWith("nima"))) return 2
            if (w.length >= 6 && listOf("ico", "ica", "ici", "iche").any { w.endsWith(it) } &&
                w !in setOf("amico", "nemico", "antico", "pudico", "mendico", "amica", "fatica",
                    "formica", "ortica", "vescica")) return 2
            if (w.length >= 6 && listOf("olo", "ola", "oli", "ole").any { w.endsWith(it) } &&
                w !in setOf("consolo", "lenzuolo", "assolo", "bozzolo")) {
                if (w in setOf("scuola", "suola", "aiuola", "parola", "gola", "mola", "sola", "vola",
                        "cola", "dola", "fola", "lola", "nola", "pola", "rola", "tola", "zola")) return 1
                if (listOf("uola", "uole", "uolo", "uoli", "arola", "arole", "arolo", "aroli",
                        "erola", "erole", "orola", "orole").any { w.endsWith(it) }) return 1
                return 2
            }
            if (w.length >= 6 && listOf("ero", "era", "eri", "ere").any { w.endsWith(it) }) {
                if (w in setOf("vedere", "sapere", "potere", "volere", "dovere", "tenere", "piacere",
                        "cadere", "sedere", "valere", "rimanere", "parere", "dolere", "solere",
                        "giacere", "tacere", "dispiacere", "compiacere")) return 1
                if (listOf("iere", "iera", "iero", "ieri").any { w.endsWith(it) }) return 1
                if (listOf("vere", "vera", "vero", "veri").any { w.endsWith(it) } &&
                    w !in setOf("vivere", "scrivere", "muovere", "piovere", "ricevere", "descrivere",
                        "prescrivere", "trascrivere", "iscrivere", "sottoscrivere")) return 1
                return 2
            }
            if (w.length >= 6 && (w.endsWith("ano") || w.endsWith("ono"))) {
                if (w in ANO_PIANE) return 1
                return 2
            }
            return 1
        }

        private val STRESSED_IO = setOf("addio", "oblio", "pendio", "rinvio", "avvio", "invio",
            "brusio", "mormorio", "bisbiglio", "ronzio", "fruscio", "scroscio", "gorgoglio",
            "borbottio", "balbettio")
        private val ANO_PIANE = setOf("umano", "lontano", "sovrano", "romano", "italiano",
            "cristiano", "villano", "vulcano", "toscano", "capitano", "napoletano", "siciliano",
            "ortolano", "sagrestano", "castellano", "catalano", "persiano", "indiano", "siriano",
            "giordano", "afgano", "pakistano", "birmano", "cambogiano", "laotiano", "veterano",
            "profano", "mondano", "urbano", "pagano", "arcano", "decano", "mezzano", "soprano",
            "sultano", "quotidiano", "meridiano", "pomeridiano", "suono", "buono", "tuono", "dono",
            "nono", "abbandono", "perdono", "ritorno", "contorno", "intorno", "giorno", "forno",
            "corno", "torno", "attorno", "soggiorno", "sogno", "bisogno", "legno", "regno", "segno",
            "impegno", "ingegno", "sostegno", "disegno", "bagno", "ragno", "stagno", "guadagno",
            "compagno", "pugno", "giugno", "sonno", "nonno", "tonno")
    private val EN_QUERY = setOf(
        "above", "again", "play", "day", "way", "say", "stay", "delay", "replay", "display", "okay", "today", "away", "pray", "spray", "sway", "tray", "lay", "may", "pay", "ray", "slay", "hey", "they", "grey", "art", "attack", "back", "bar", "beat", "black",
        "blame", "blood", "blow", "brain", "bright", "bring", "bro", "car",
        "cash", "clash", "crash", "cream", "crime", "dark", "dash", "deal",
        "done", "door", "dove", "dream", "far", "feat", "feel", "fight",
        "fine", "flame", "flash", "flood", "floor", "flow", "frame", "free",
        "funny", "game", "glow", "go", "god", "gun", "hard", "heart",
        "heat", "honey", "king", "knife", "know", "life", "light", "line",
        "love", "low", "main", "mark", "mine", "money", "mud", "name",
        "night", "one", "pain", "part", "rain", "real", "repeat", "rhyme",
        "right", "ring", "run", "scar", "score", "scream", "shame", "shine",
        "show", "sing", "slow", "smash", "son", "spark", "splash", "squad",
        "stack", "star", "start", "stash", "steel", "street", "sunny", "team",
        "thing", "time", "track", "train", "trap", "trash", "war", "wife",
    )
    private val TRONCHE = setOf(
        "affinche", "allorche", "ambiguita", "andra", "andro", "ansieta", "assiduita", "avra",
        "avro", "baba", "bambu", "benche", "bonta", "caffe", "che", "cio",
        "cioe", "citta", "comunita", "contiguita", "continuita", "cosi", "dara", "daro",
        "difficolta", "dira", "diro", "discontinuita", "dovra", "dovro", "esiguita", "eta",
        "fara", "faro", "fe", "felicita", "finche", "gia", "giacche", "gioventu",
        "giu", "iglu", "immunita", "impunita", "ingenuita", "la", "li", "liberta",
        "mama", "menu", "meta", "nana", "ne", "nonche", "opportunita", "papa",
        "perche", "percio", "pero", "pieta", "piu", "poiche", "potra", "potro",
        "promiscuita", "proprieta", "puo", "qualita", "quantita", "re", "sapra", "sapro",
        "sara", "saro", "schiavitu", "se", "serieta", "si", "sicche", "sobrieta",
        "societa", "stara", "staro", "tabu", "talche", "tata", "te", "tribu",
        "unita", "varieta", "vedra", "vedro", "velocita", "verita", "verra", "verro",
        "volonta", "vorra", "vorro",
    )
    private val SDRUCCIOLE = setOf(
        "abile", "abito", "agile", "amabile", "ambito", "angolo", "anima", "anonima",
        "anonimo", "apice", "approssima", "arbore", "articolo", "battito", "biasima", "botanica",
        "buonanima", "calcolo", "caligine", "camera", "capitolo", "cardine", "carico", "cenere",
        "centesima", "centesimo", "chimica", "chimico", "circolo", "codice", "compito", "complice",
        "credibile", "credito", "cresima", "critica", "critico", "cumulo", "debito", "debole",
        "decima", "decimo", "deposito", "diacono", "diavolo", "difficile", "docile", "domenica",
        "domestico", "duplice", "elettrico", "enzima", "eponima", "eponimo", "equanime", "esercito",
        "esima", "esimo", "esito", "fabbrica", "facile", "fantastico", "fatima", "femmina",
        "fertile", "fisica", "fisico", "flebile", "fragile", "fremito", "fulmine", "futile",
        "gemito", "genere", "giudice", "grandine", "idolo", "illecito", "immagine", "immedesima",
        "indagine", "indice", "inedito", "infima", "infimo", "intima", "intimo", "inutile",
        "lacrima", "lamina", "lampada", "lampade", "lecito", "lentiggine", "lettera", "libero",
        "logica", "logico", "macchina", "magnanima", "magnanimo", "manica", "margine", "maschera",
        "massima", "massimo", "meccanica", "medico", "merito", "millesima", "millesimo", "minima",
        "minimo", "miracolo", "mobile", "modulo", "molteplice", "musica", "nobile", "notevole",
        "numero", "oceano", "omonima", "omonimo", "opera", "oracolo", "ordine", "organo",
        "origine", "ostacolo", "ottima", "ottimo", "pagina", "palpito", "panama", "panica",
        "pericolo", "piccolo", "placito", "platano", "politica", "politico", "polvere", "popolo",
        "possibile", "pratica", "pratico", "proposito", "prossima", "prossimo", "pseudonima", "pseudonimo",
        "pubblico", "pusillanime", "reddito", "retrograda", "retrograde", "retrogradi", "retrogrado", "rettangolo",
        "rianima", "ridicolo", "romantico", "ruggine", "scrupolo", "secolo", "seguito", "semplice",
        "simbolo", "simile", "sinonima", "sinonimo", "sollecito", "spettacolo", "spirito", "stabile",
        "sterile", "stimolo", "subito", "tacito", "tanica", "tavolo", "tecnica", "tecnico",
        "tentacolo", "termine", "terribile", "testuggine", "timpano", "titolo", "transito", "triangolo",
        "triplice", "ultima", "ultimo", "umile", "unanime", "unico", "utile", "veicolo",
        "vertice", "vertigine", "vincolo", "visibile", "vittima", "vomito", "voragine", "vortice",
    )
    private val PIANE = setOf(
        "affronta", "allegrezza", "amarezza", "amica", "amicizia", "amico", "antico", "aprile",
        "aprire", "architettura", "aria", "assolo", "atleta", "attrice", "avventura", "barbarie",
        "barile", "bellezza", "bestia", "bozzolo", "cadere", "cambia", "campanile", "cantatrice",
        "capire", "capitano", "certezza", "cicatrice", "cima", "clima", "collima", "cometa",
        "confronta", "consolo", "conta", "cortile", "costruire", "creatura", "cristiano", "cultura",
        "cura", "dieta", "dima", "direttrice", "dolcezza", "dormire", "dovere", "dura",
        "editrice", "effigie", "esprima", "fatica", "felice", "figura", "finire", "formica",
        "fucile", "gabbia", "gentile", "giustizia", "gloria", "grano", "grazia", "imprima",
        "italiano", "lenzuolo", "letteratura", "lettrice", "lettura", "lieta", "lima", "lontano",
        "mano", "materia", "memoria", "mendico", "meta", "miseria", "misura", "modestia",
        "molestia", "monta", "mura", "nano", "natura", "nemico", "notizia", "ombelico",
        "onta", "ortica", "oscura", "ovile", "partire", "paura", "piacere", "pianeta",
        "piano", "pittrice", "poeta", "polo", "potere", "preferire", "prima", "progenie",
        "pronta", "pudico", "quieta", "rabbia", "radice", "rima", "rimanere", "romano",
        "ruolo", "sabbia", "sano", "sapere", "scambia", "scima", "scrittrice", "scrittura",
        "sedere", "sentire", "serie", "seta", "sicura", "sicurezza", "smonta", "solo",
        "sottile", "sovrano", "specie", "stima", "storia", "strano", "struttura", "suolo",
        "superficie", "temperatura", "tenere", "tenerezza", "toscano", "tristezza", "umano", "valere",
        "vano", "vedere", "vescica", "villano", "vittoria", "volere", "volo", "volta",
        "vulcano",
    )
    private val STRESSED_IA = setOf(
        "abbazia", "allegoria", "allegria", "amnistia", "anatomia", "armonia", "artiglieria", "attoria",
        "autonomia", "batteria", "biologia", "birreria", "bugia", "burocrazia", "calzoleria", "cartoleria",
        "categoria", "cavalleria", "compagnia", "cortesia", "democrazia", "diceria", "dinastia", "economia",
        "editoria", "energia", "eresia", "eucaristia", "euforia", "fantasia", "fanteria", "farmacia",
        "fattoria", "filosofia", "fonia", "foresteria", "frenesia", "furberia", "galleria", "gelosia",
        "gioielleria", "ipocrisia", "lavanderia", "legatoria", "libreria", "logia", "macelleria", "magia",
        "malattia", "malinconia", "mania", "nostalgia", "osteria", "pasticceria", "pizzeria", "poesia",
        "polizia", "portineria", "profezia", "profumeria", "psicologia", "ruberia", "sacrestia", "sartoria",
        "scuderia", "strategia", "tecnologia", "teologia", "teoria", "tintoria", "trattoria",
    )
    }
}
