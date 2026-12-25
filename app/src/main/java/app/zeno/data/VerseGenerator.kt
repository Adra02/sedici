package app.zeno.data

/**
 * Generatore offline della barra successiva.
 *
 * Regole (richiesta Alessandro 2026-12-24):
 * - stessa lunghezza in sillabe della barra precedente;
 * - frase logica e coerente col tema del testo;
 * - chiude esattamente con la rima toccata.
 * Niente modelli possessivi generici ("tutta la panama"): la rima entra
 * con costruzioni grammaticalmente neutre (penso a..., parlo di...).
 */
object VerseGenerator {

    fun nextLine(text: String, rhymeRaw: String): String {
        val rhyme = rhymeRaw.trim().trim { !it.isLetterOrDigit() && it != '\'' && it != '-' }
        if (rhyme.isBlank()) return ""
        val lines = text.lines().map { it.trim() }.filter { it.isNotBlank() }
        val previous = lines.lastOrNull().orEmpty()
        val target = if (previous.isBlank()) 11 else syllables(previous)
        val context = lines.takeLast(8).joinToString(" ").lowercase()
        val form = formOf(rhyme.lowercase())
        val endings = endingsFor(form, rhyme)
        val themed = prefixesFor(context)
        val generic = GENERIC_PREFIXES
        val existing = lines.map { it.lowercase() }.toSet()
        val seed = (text.hashCode() * 31 + rhyme.lowercase().hashCode() + lines.size * 101)
            .let { if (it == Int.MIN_VALUE) 0 else kotlin.math.abs(it) }

        fun clean(line: String): String =
            line.trim().trimEnd(',', ';', '.')
                .replaceFirstChar { it.uppercaseChar() }

        // Grammi gia' scritti calcolati una volta sola.
        val existingGrams: Set<String> = lines.flatMap { line ->
            wordsOf(line).windowed(4).map { it.joinToString(" ") }
        }.toSet()

        // CORREZIONE CRASH 3.1.14: prima venivano materializzate circa
        // 37.000 frasi candidate (ogni prefisso x ogni chiusura, piu' le
        // coppie di prefissi) e su ognuna giravano regex, lowercase e
        // conteggio sillabe, tutto sul thread principale al tocco della
        // rima: sul telefono l'app si bloccava e veniva uccisa (crash).
        // Ora le sillabe di prefissi e chiusure si contano una volta sola
        // e le combinazioni si valutano con sola aritmetica: la frase
        // viene costruita solo se le sillabe tornano (o per le poche
        // migliori di riserva). Stesse regole, lavoro quasi zero.
        val allPrefixes = (themed + generic).distinct()
        val themedSet = themed.toSet()
        val prefixSyllables = allPrefixes.associateWith { syllables(it) }
        val endingSyllables = endings.associateWith { syllables(it) }
        val rhymeLower = rhyme.lowercase()

        data class Combo(val line: String, val syllableCount: Int, val themed: Boolean)

        fun acceptable(line: String): Boolean {
            val lower = line.lowercase()
            return lower !in existing &&
                BANNED_PHRASES.none { lower.contains(it) } &&
                !sharesLongRun(line, existingGrams) &&
                line.endsWith(rhyme, ignoreCase = true)
        }

        val exact = mutableListOf<Combo>()
        // Riserva (nessuna esatta): solo le 40 combinazioni piu' vicine.
        val reserve = mutableListOf<Combo>()
        fun consider(raw: String, count: Int, isThemed: Boolean) {
            if (count == target) {
                val line = clean(raw)
                if (acceptable(line)) exact += Combo(line, count, isThemed)
            } else if (exact.isEmpty()) {
                reserve += Combo(raw, count, isThemed)
                if (reserve.size > 80) {
                    reserve.sortWith(
                        compareBy<Combo> { kotlin.math.abs(it.syllableCount - target) }
                            .thenBy { it.syllableCount }
                    )
                    while (reserve.size > 40) reserve.removeAt(reserve.lastIndex)
                }
            }
        }

        for (ending in endings) {
            val endCount = endingSyllables.getValue(ending)
            consider(ending, endCount, false)
            for (prefix in allPrefixes) {
                if (prefix.lowercase().contains(rhymeLower)) continue
                val count = prefixSyllables.getValue(prefix) + endCount
                val isThemed = prefix in themedSet
                consider("$prefix, $ending", count, isThemed)
                consider("$prefix e $ending", count + 1, isThemed)
            }
        }
        // Barre lunghe: due clausole coerenti prima della chiusura.
        val firstEnding = endings.first()
        val firstEndCount = endingSyllables.getValue(firstEnding)
        for (a in allPrefixes) for (b in allPrefixes) {
            if (a == b) continue
            if (a.lowercase().contains(rhymeLower) || b.lowercase().contains(rhymeLower)) continue
            val count = prefixSyllables.getValue(a) +
                prefixSyllables.getValue(b) + firstEndCount
            consider("$a, $b, $firstEnding", count, a in themedSet || b in themedSet)
        }

        if (exact.isNotEmpty()) {
            val distinctExact = exact.distinctBy { it.line }
            val themedExact = distinctExact.filter { it.themed }
            val pool = themedExact.ifEmpty { distinctExact }
            return pool[seed % minOf(4, pool.size)].line
        }
        // Barra precedente brevissima (es. una parola): la frase sensata
        // piu' vicina possibile; esatto sarebbe la sola rima, senza senso.
        val best = reserve
            .sortedWith(
                compareBy<Combo> { kotlin.math.abs(it.syllableCount - target) }
                    .thenBy { it.syllableCount }
            )
            .map { clean(it.line) }
            .distinct()
            .firstOrNull { acceptable(it) }
        return best ?: clean(firstEnding)
    }

    // Mai copie dei suoi testi/hook: frasi nuove, solo stile e temi.
    private val BANNED_PHRASES = listOf(
        "e dico ok", "dico ok", "piano piano", "non ci sto più", "see you soon",
        "mani in alto", "prima o poi", "in un secondo", "who oh oh", "ebene sì",
        "ebbene sì", "grossi pensieri", "cosa penso", "tempo perso", "uh davvero",
    )

    private fun wordsOf(t: String): List<String> =
        t.lowercase().split(Regex("[^a-zàèéìòù']+")).filter { it.isNotBlank() }

    /** Vero se la barra condivide 4+ parole consecutive con una barra già scritta. */
    private fun sharesLongRun(candidate: String, existingGrams: Set<String>): Boolean {
        if (existingGrams.isEmpty()) return false
        val cw = wordsOf(candidate)
        if (cw.size < 4) return false
        return cw.windowed(4).any { it.joinToString(" ") in existingGrams }
    }

    /** Sillabe italiane per parola (dittonghi inclusi, niente sinalefe). */
    fun syllables(text: String): Int =
        text.lowercase().split(Regex("[^a-zàèéìòù']+"))
            .filter { it.isNotBlank() }
            .sumOf { wordSyllables(it.trim('\'')) }

    private fun wordSyllables(w: String): Int {
        if (w.isBlank()) return 0
        SYLLABLE_OVERRIDES[w]?.let { return it }
        val vowels = "aeiouàèéìòù"
        var nuclei = 0
        var prevVowel: Char? = null
        var nucleusSize = 0
        for (c in w) {
            if (c !in vowels) { prevVowel = null; nucleusSize = 0; continue }
            val weak = c == 'i' || c == 'u'
            val prevWeak = prevVowel == 'i' || prevVowel == 'u'
            val diphthong = prevVowel != null && nucleusSize < 2 &&
                (weak != prevWeak || (weak && prevWeak)) &&
                c !in "àèéìòù" && prevVowel !in "àèéìòù"
            if (!diphthong) { nuclei++; nucleusSize = 1 } else nucleusSize++
            prevVowel = c
        }
        return maxOf(1, nuclei)
    }

    private val SYLLABLE_OVERRIDES = mapOf(
        "aiuto" to 3, "mia" to 2, "mio" to 2, "via" to 2, "buio" to 2,
        "paura" to 3, "ansia" to 3, "storia" to 3, "indietro" to 3,
        "riesco" to 3, "continuo" to 4, "cash" to 1, "flow" to 1, "play" to 1, "bro" to 1,
        "show" to 1, "love" to 1, "life" to 1, "night" to 1, "light" to 1,
        "game" to 1, "fame" to 1, "name" to 1, "time" to 1, "beat" to 1,
        "street" to 1, "dream" to 1, "team" to 1, "king" to 1, "trap" to 1,
        "rap" to 1, "flex" to 1, "stress" to 1, "drip" to 1, "gang" to 1,
        "money" to 2, "sorry" to 2, "story" to 2, "baby" to 2, "crazy" to 2,
        "party" to 2, "homie" to 2, "lonely" to 2, "only" to 2, "okay" to 2,
        "display" to 2, "replay" to 2, "delay" to 2, "stay" to 1, "way" to 1,
        "day" to 1, "say" to 1,
    )

    private enum class Form {
        GERUND, INFINITIVE, PARTICIPLE_M, PARTICIPLE_F, PARTICIPLE_P,
        ADJECTIVE_M, ADJECTIVE_F, ADJECTIVE_P, ORDINAL_F,
        NOUN_M, NOUN_F, NOUN_E, NOUN_P, ENGLISH
    }

    private fun formOf(w: String): Form {
        if (w in ENGLISH) return Form.ENGLISH
        if (w in ORDINAL_WORDS) return Form.ORDINAL_F
        if (w in FEMININE_E) return Form.NOUN_F
        if (w in ADJECTIVES_M) return Form.ADJECTIVE_M
        if (w in ADJECTIVES_F) return Form.ADJECTIVE_F
        if (w.endsWith("ando") || w.endsWith("endo")) return Form.GERUND
        if (Regex(".*(are|ere|ire|arre|orre|urre)$").matches(w) && w.length > 4) return Form.INFINITIVE
        if (w.endsWith("ati") || w.endsWith("ate") || w.endsWith("uti") || w.endsWith("ute") ||
            w.endsWith("iti") || w.endsWith("ite")) return Form.PARTICIPLE_P
        if (w.endsWith("ata") || w.endsWith("uta") || w.endsWith("ita") ||
            w.endsWith("esa") || w.endsWith("ossa")) return Form.PARTICIPLE_F
        if (w.endsWith("ato") || w.endsWith("uto") || w.endsWith("ito") ||
            w.endsWith("eso") || w.endsWith("osso")) return Form.PARTICIPLE_M
        if (w in FEMININE_A || w.endsWith("zione") || w.endsWith("sione") || w.endsWith("tà") ||
            w.endsWith("tudine") || w.endsWith("ezza") || w.endsWith("anza") || w.endsWith("enza")) {
            return if (w.endsWith("a") || w.endsWith("tà")) Form.NOUN_F else Form.NOUN_E
        }
        if (w in MASCULINE_E || w in MASCULINE_A) return Form.NOUN_M
        if (w.endsWith("oso") || w.endsWith("ivo") || w.endsWith("ico") || w.endsWith("abile") ||
            w.endsWith("ibile") || w.endsWith("ale") || w.endsWith("ile") || w.endsWith("ente") ||
            w.endsWith("ante")) {
            return when {
                w.endsWith("o") -> Form.ADJECTIVE_M
                w.endsWith("a") -> Form.ADJECTIVE_F
                else -> Form.ADJECTIVE_P
            }
        }
        if (w.endsWith("osa") || w.endsWith("iva") || w.endsWith("ica")) return Form.ADJECTIVE_F
        if (w.endsWith("osi") || w.endsWith("ivi") || w.endsWith("ici") || w.endsWith("ali") ||
            w.endsWith("ili") || w.endsWith("enti") || w.endsWith("anti")) return Form.ADJECTIVE_P
        if (Regex(".*(anco|anca|anchi|anche|evole|evoli|abile|abili|ibile|ibili|ario|aria|ari|arie|orio|oria|ori|orie|esco|esca|eschi|esche)$").matches(w)) {
            return when {
                w.endsWith("o") -> Form.ADJECTIVE_M
                w.endsWith("a") -> Form.ADJECTIVE_F
                else -> Form.ADJECTIVE_P
            }
        }
        return when {
            w.endsWith("o") -> Form.NOUN_M
            w.endsWith("a") -> Form.NOUN_F
            w.endsWith("i") -> Form.NOUN_P
            w.endsWith("e") -> Form.NOUN_E
            else -> Form.ENGLISH
        }
    }


    /** Chiusure grammaticalmente neutre: la rima ha un ruolo sensato. */
    private fun endingsFor(form: Form, r: String): List<String> {
        val vowelStart = r.firstOrNull()?.lowercaseChar() in listOf('a', 'e', 'i', 'o', 'u')
        val la = if (vowelStart) "l'$r" else "la $r"
        val alla = if (vowelStart) "all'$r" else "alla $r"
        val della = if (vowelStart) "dell'$r" else "della $r"
        val il = when {
            vowelStart -> "l'$r"
            Regex("^(s[^aeiou]|z|gn|ps|pn|x|y)").containsMatchIn(r.lowercase()) -> "lo $r"
            else -> "il $r"
        }
        val al = when {
            vowelStart -> "all'$r"
            il.startsWith("lo ") -> "allo $r"
            else -> "al $r"
        }
        val del = when {
            vowelStart -> "dell'$r"
            il.startsWith("lo ") -> "dello $r"
            else -> "del $r"
        }
        val a = if (vowelStart) "ad $r" else "a $r"
        return when (form) {
            Form.NOUN_F -> listOf(
                "penso ancora $alla", "non dimentico $la", "parlo ancora $della",
                "torno ancora $alla", "guardo lontano verso $la",
                "resto vicino $alla", "penso $alla", "torno $alla",
                "guardo $la", "cerco $la", "vedo $la", "sogno $la",
                "guardo verso $la", "penso sempre $alla", "torno sempre $alla",
                "parlo sempre $della", "non dimentico mai $la", "guardo solo $la",
                "cerco solo $la", "penso solo $alla", "sento forte $la",
                "porto dentro $la", "resto dentro $alla", "mi resta $la",
            )
            Form.NOUN_M -> listOf(
                "penso ancora $al", "non dimentico $il", "parlo ancora $del",
                "torno ancora $al", "guardo lontano verso $il",
                "resto vicino $al", "penso $al", "torno $al",
                "guardo $il", "cerco $il", "vedo $il", "sogno $il",
                "guardo verso $il", "penso sempre $al", "torno sempre $al",
                "parlo sempre $del", "non dimentico mai $il", "parlo $del",
                "guardo solo $il", "cerco solo $il", "penso solo $al",
                "sento forte $il", "porto dentro $il", "resto dentro $al",
                "mi resta $il",
            )
            Form.NOUN_E, Form.NOUN_P -> listOf(
                "penso ancora $a", "parlo ancora di $r", "non dimentico $r",
                "torno ancora $a", "sento il peso di $r", "penso $a",
            )
            Form.GERUND -> listOf(
                "continuo $r", "resto $r", "vado avanti $r",
                "passo le notti $r", "vivo $r", "resto sveglio $r",
                "continuo sempre $r", "continuo ancora $r", "vado $r", "resto qui $r",
            )
            Form.INFINITIVE -> listOf(
                "non smetto di $r", "imparo a $r", "provo ancora a $r",
                "continuo a $r", "scelgo di $r", "voglio $r", "devo $r",
                "posso $r", "voglio sempre $r", "voglio davvero $r",
                "non smetto mai di $r", "scelgo ancora di $r",
            )
            Form.PARTICIPLE_M, Form.ADJECTIVE_M -> listOf(
                "resto $r", "mi sento $r", "sono ancora $r",
                "resto in piedi $r", "torno a casa $r", "resto molto $r",
                "sono molto $r", "resto sempre $r", "sono davvero $r",
                "mi sento ancora $r",
            )
            Form.PARTICIPLE_F, Form.ADJECTIVE_F -> listOf(
                "la voce resta $r", "la notte è $r", "la strada sembra $r",
                "resta $r", "la mia anima è $r",
            )
            Form.PARTICIPLE_P, Form.ADJECTIVE_P -> listOf(
                "restiamo $r", "siamo ancora $r", "siamo $r",
                "restiamo in piedi $r",
            )
            Form.ORDINAL_F -> listOf(
                "non è $la", "aspetto $la", "scelgo $la",
                "questa è $la", "voglio $la", "cerco $la", "sogno $la",
                "scelgo solo $la", "voglio solo $la", "aspetto solo $la",
                "voglio sempre $la", "aspetto sempre $la", "aspetto ancora $la",
            )
            Form.ENGLISH -> when (r.lowercase()) {
                "play", "game", "flow", "show", "replay", "display" -> listOf(
                    "resto in $r", "ancora in $r", "sempre in $r",
                    "non esco dal $r", "torno in $r",
                )
                "cash", "money", "gold" -> listOf(
                    "parlo di $r", "inseguo il $r", "senza $r",
                    "non vendo l'anima per il $r",
                )
                else -> listOf(
                    "parlo di $r", "resto senza $r", "vivo di $r",
                    "sempre $r", "ancora $r", "niente $r", "solo $r",
                )
            }
        }
    }

    private fun prefixesFor(context: String): List<String> = when {
        Regex("amore|cuore|lei|baci|addio|manca|sorriso|profumo").containsMatchIn(context) -> listOf(
            "mi manchi", "penso a te", "resto sveglio", "mi manca il tuo sorriso", "resto sveglio a pensarti",
            "ogni notte cerco il tuo nome", "ho il cuore pieno di ricordi",
            "tra noi resta solo il silenzio", "guardo le foto e mi manchi",
            "porto addosso il tuo profumo", "l'amore lascia sempre un segno",
            "non riesco a dimenticarti", "se tornassi non direi niente",
        )
        Regex("dolore|ferit|cicatric|pianto|lacrim|soffr|sanguin").containsMatchIn(context) -> listOf(
            "fa male", "stringo i denti", "ho ferite che non si chiudono", "piango in silenzio da solo",
            "il dolore mi tiene sveglio", "ogni cicatrice fa ancora male",
            "resto in piedi anche se sanguino", "ho perso il sonno da settimane",
            "stringo i denti e vado avanti", "nessuno vede quanto fa male",
        )
        Regex("strada|quartiere|città|vicoli|marciapiede|lampioni|asfalto").containsMatchIn(context) -> listOf(
            "cammino solo", "tra queste strade", "cammino solo tra queste strade", "sotto i lampioni spenti",
            "il quartiere mi ha visto crescere", "tra i vicoli cerco una via",
            "ho le scarpe consumate dall'asfalto", "la città dorme e io resto sveglio",
            "guardo i palazzi e respiro piano",
        )
        Regex("notte|luna|buio|sonno|sveglio|alba").containsMatchIn(context) -> listOf(
            "guardo la luna", "resto sveglio fino all'alba", "la notte non mi lascia dormire",
            "guardo la luna dalla finestra", "nel buio cerco un po' di pace",
            "conto le ore fino al mattino", "il silenzio pesa più del rumore",
        )
        Regex("sogno|traguardo|futuro|successo|fama|palco").containsMatchIn(context) -> listOf(
            "non mollo", "inseguo un sogno", "inseguo un sogno da anni", "guardo il traguardo da lontano",
            "non mollo proprio adesso", "ho gli occhi fissi sul futuro",
            "ogni passo mi porta più in alto", "costruisco il mio domani da solo",
            "se cado mi rialzo più forte",
        )
        Regex("soldi|cash|euro|povero|ricco|tasche|fame").containsMatchIn(context) -> listOf(
            "tasche vuote", "conto i soldi", "ho le tasche vuote da mesi", "conto i soldi e non bastano mai",
            "la fame mi ha insegnato tutto", "non vendo la faccia per niente",
            "cerco una via per uscire dal buco", "ogni euro pesa come un macigno",
        )
        Regex("paura|ansia|trem|panico").containsMatchIn(context) -> listOf(
            "ho paura", "trema la voce", "trema la voce ma resto qui", "ho paura ma vado avanti",
            "l'ansia mi stringe la gola", "respiro piano e non scappo",
            "il panico bussa alla porta", "guardo in faccia la mia paura",
        )
        Regex("rabbia|odio|nemici|infami|tradit|venduto").containsMatchIn(context) -> listOf(
            "ho la rabbia", "resto calmo", "ho la rabbia chiusa in gola", "non abbasso lo sguardo davanti a nessuno",
            "mi hanno tradito e non dimentico", "il sangue bolle e resto calmo",
            "guardo gli infami e sorrido", "non perdono chi mi ha venduto",
        )
        Regex("mamma|famiglia|fratello|padre|figlio|casa").containsMatchIn(context) -> listOf(
            "penso a mamma", "torno a casa", "penso a mamma e resto forte", "la famiglia è la mia forza",
            "per chi mi aspetta torno a casa", "ho promesso a mio fratello",
            "casa mia mi manca ogni notte", "porto il cognome con orgoglio",
        )
        Regex("libert|catene|gabbia|prigione|libero").containsMatchIn(context) -> listOf(
            "voglio aria", "mani libere", "non voglio catene ai polsi", "voglio respirare senza permesso",
            "le mani libere e la testa alta", "nessuno decide per me",
            "esco da qui senza guardarmi indietro",
        )
        else -> GENERIC_PREFIXES
    }

    private val GENERIC_PREFIXES = listOf(
        "guardo lo specchio", "chiudo la porta", "conto i passi", "resto in piedi",
        "ho la testa piena", "non faccio finta", "vado avanti piano",
        "guardo lo specchio e resto calmo", "chiudo la porta e respiro forte",
        "conto i passi in questa camera", "ho la testa piena di rumori",
        "non faccio finta di niente", "se mi guardi vedi tutto",
        "non ho bisogno di parlare", "mi porto addosso il passato",
        "resto sveglio e penso a tutto", "non voglio più stare male",
        "guardo avanti e non mi fermo", "sono caduto e mi rialzo",
        "la notte passa e resto qui", "non cerco scuse, vado avanti",
        "ho imparato a stare da solo", "stringo i denti e resto calmo",
        "tra falsi sorrisi resto vero", "nella mia camera cerco aria",
        "per la mia famiglia resto forte", "voglio il riscatto senza maschere",
    )

    private val ENGLISH = setOf(
        "play", "day", "way", "say", "stay", "delay", "replay", "display", "okay",
        "cash", "flow", "show", "bro", "love", "life", "night", "light", "dark", "heart",
        "pain", "rain", "game", "fame", "name", "time", "mind", "soul", "cold", "gold",
        "street", "beat", "real", "feel", "dream", "team", "king", "bling", "trap", "rap",
        "flex", "next", "stress", "bless", "drip", "trip", "clip", "shit", "bitch", "gang",
        "slang", "bang", "money", "honey", "sorry", "story", "glory", "baby", "lady", "crazy",
        "lazy", "easy", "busy", "party", "shawty", "homie", "lonely", "only", "lowkey", "okay",
    )
    private val FEMININE_A = setOf("mano", "foto", "radio", "moto", "auto", "eco")
    private val MASCULINE_A = setOf(
        "clima", "problema", "sistema", "tema", "poema", "dilemma", "programma", "dramma",
        "trauma", "fantasma", "enigma", "schema", "poeta", "pianeta", "profeta",
    )
    private val MASCULINE_E = setOf(
        "cuore", "amore", "dolore", "valore", "sole", "mare", "nome", "sangue", "fiume",
        "ponte", "monte", "padre", "fratello", "fiore", "colore", "sapore", "rumore",
        "terrore", "errore", "onore", "furore", "splendore", "calore", "sudore", "timore",
    )

    private val ORDINAL_WORDS = setOf(
        "prima", "ultima", "prossima", "seconda", "terza", "quarta", "quinta", "sesta",
        "settima", "ottava", "nona", "decima", "unica",
    )
    private val FEMININE_E = setOf(
        "notte", "morte", "sorte", "parte", "arte", "luce", "voce", "pace", "croce",
        "fame", "sete", "neve", "chiave", "nave", "torre", "valle", "pelle", "gente",
        "mente", "fronte", "estate", "madre", "moglie", "legge", "fede", "sede",
        "rete", "parete", "fonte",
    )
    private val ADJECTIVES_M = setOf(
        "stanco", "bianco", "franco", "pronto", "lento", "attento", "contento", "santo",
        "alto", "basso", "nuovo", "vecchio", "vero", "solo", "pieno", "vuoto", "freddo",
        "caldo", "lungo", "largo", "corto", "chiaro", "scuro", "duro", "sicuro", "nero",
        "intero", "sereno", "vicino", "lontano", "umano", "sano", "strano", "sovrano",
        "libero", "povero", "ricco", "stretto", "dritto", "rotto", "morto", "sveglio",
        "solo", "folle", "forte", "debole", "grande", "piccolo", "giovane", "triste",
    )
    private val ADJECTIVES_F = setOf(
        "stanca", "bianca", "franca", "pronta", "lenta", "attenta", "contenta", "santa",
        "alta", "bassa", "nuova", "vecchia", "sola", "piena", "vuota", "fredda", "calda",
        "lunga", "larga", "corta", "chiara", "scura", "dura", "sicura", "nera", "intera",
        "serena", "vicina", "lontana", "umana", "sana", "strana", "libera", "povera",
        "ricca", "stretta", "dritta", "rotta", "morta", "sveglia", "folle", "forte",
        "debole", "grande", "piccola", "giovane", "triste", "viva", "cattiva", "buona",
    )
}
