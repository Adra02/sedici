package app.zeno.data

/**
 * Generatore offline e istantaneo della barra successiva.
 *
 * Non usa rete né modelli: legge tema, persona e lunghezza delle ultime
 * barre, riconosce la forma grammaticale della rima scelta e compone una
 * frase italiana coerente che termina esattamente con quella parola.
 * La rotazione deterministica evita di riproporre la stessa barra.
 */
object VerseGenerator {

    fun nextLine(text: String, rhymeRaw: String): String {
        val rhyme = rhymeRaw.trim().trim { !it.isLetterOrDigit() && it != '\'' && it != '-' }
        if (rhyme.isBlank()) return ""
        val lines = text.lines().map { it.trim() }.filter { it.isNotBlank() }
        val previous = lines.lastOrNull().orEmpty()
        val context = lines.takeLast(8).joinToString(" ").lowercase()
        val previousWords = previous.split(Regex("\\s+")).count { it.isNotBlank() }
        val form = formOf(rhyme.lowercase())
        val templates = templatesFor(form)
        val clauses = clausesFor(context, rhyme.lowercase())
        val existing = lines.map { it.lowercase() }.toSet()
        val seed = (text.hashCode() * 31 + rhyme.lowercase().hashCode() + lines.size * 101)
            .let { if (it == Int.MIN_VALUE) 0 else kotlin.math.abs(it) }

        for (attempt in 0 until templates.size * clauses.size + templates.size) {
            val template = templates[(seed + attempt) % templates.size]
            if (Regex("\\b" + Regex.escape(rhyme.lowercase()) + "\\b").containsMatchIn(template.lowercase())) continue
            val clause = clauses[(seed / 7 + attempt) % clauses.size]
            val article = if (rhyme.firstOrNull()?.lowercaseChar() in listOf('a','e','i','o','u')) "l'" else "la "
            var line = template.replace("{C}", clause).replace("{A}", article).replace("{R}", rhyme)
            line = when {
                previousWords in 1..5 -> shorten(line)
                previousWords >= 11 && !line.startsWith("e ") -> "e mentre il tempo passa, $line"
                else -> line
            }
            line = line.replace(Regex("\\s+"), " ").trim().trimEnd(',', ';', '.')
            if (rhyme.firstOrNull()?.lowercaseChar() in listOf('a','e','i','o','u')) {
                line = line.replace(" la $rhyme", " l'$rhyme")
                    .replace(" una $rhyme", " un'$rhyme")
                    .replace(" questa $rhyme", " quest'$rhyme")
            }
            if (line.lowercase() !in existing && line.endsWith(rhyme, ignoreCase = true)) {
                return line.replaceFirstChar { it.uppercaseChar() }
            }
        }
        return "Resto in piedi, sempre $rhyme"
    }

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

    private fun templatesFor(form: Form): List<String> = when (form) {
        Form.GERUND -> listOf(
            "resto sveglio, {C}, continuo {R}",
            "guardo avanti, {C}, vado {R}",
            "non mi fermo, {C}, resto {R}",
            "stringo i denti, {C}, vivo {R}",
            "ogni passo pesa, {C}, torno {R}",
            "tengo il fiato, {C}, continuo {R}",
            "la voce trema ma resta {R}",
            "cammino piano, {C}, sempre {R}",
        )
        Form.INFINITIVE -> listOf(
            "non ho più voglia di {R}",
            "sto imparando ancora a {R}",
            "non smetto mai di {R}",
            "{C}, continuo a {R}",
            "mi resta solo da {R}",
            "ho scelto ancora di {R}",
            "non serve scappare per {R}",
            "{C}, provo a {R}",
        )
        Form.PARTICIPLE_M -> listOf(
            "resto in piedi, {C}, anche se sono {R}",
            "guardo lo specchio e mi vedo {R}",
            "porto i segni di chi è {R}",
            "{C}, non mi sento più {R}",
            "torno a casa col passo {R}",
            "resto vero, {C}, mai {R}",
        )
        Form.PARTICIPLE_F -> listOf(
            "la mia voce resta {R}",
            "{C}, la strada sembra {R}",
            "porto una storia mai {R}",
            "resta viva una promessa {R}",
            "la notte scende, {C}, quasi {R}",
            "guardo la luna, {C}, sembra {R}",
        )
        Form.PARTICIPLE_P -> listOf(
            "siamo rimasti soli e {R}",
            "{C}, restiamo sempre {R}",
            "porto i ricordi ormai {R}",
            "siamo cresciuti, {C}, mai {R}",
            "restano i sogni ancora {R}",
            "siamo partiti, {C}, già {R}",
        )
        Form.ADJECTIVE_M -> listOf(
            "resto sveglio, {C}, sempre {R}",
            "guardo avanti e resto {R}",
            "non cambio faccia, resto {R}",
            "{C}, mi sento ancora {R}",
            "porto un cuore stanco ma {R}",
            "resto da solo, {C}, più {R}",
        )
        Form.ADJECTIVE_F -> listOf(
            "la mia voce resta {R}",
            "{C}, la strada sembra {R}",
            "porto una ferita ancora {R}",
            "resta viva la parte più {R}",
            "la notte arriva, {C}, lenta e {R}",
            "guardo la luna, {C}, sempre {R}",
        )
        Form.ADJECTIVE_P -> listOf(
            "restiamo svegli, {C}, sempre {R}",
            "siamo cresciuti, {C}, ancora {R}",
            "porto ricordi vivi e {R}",
            "restano i sogni, {C}, sempre {R}",
            "siamo partiti, {C}, già {R}",
            "guardo i miei passi, {C}, mai {R}",
        )
        Form.ORDINAL_F -> listOf(
            "non è finita, {C}, non è {A}{R}",
            "guardo avanti, {C}, questa è la {R}",
            "tra mille strade, {C}, scelgo la {R}",
            "non chiudo gli occhi, {C}, aspetto la {R}",
            "resta accesa l'anima, {C}, non è {A}{R}",
            "se cade il mondo, {C}, resto per {A}{R}",
            "conto le ore, {C}, voglio la {R}",
            "non torno indietro, {C}, cerco la {R}",
        )
        Form.NOUN_M -> listOf(
            "porto dentro, {C}, tutto il mio {R}",
            "cerco ancora, {C}, un vero {R}",
            "resto sveglio col peso del {R}",
            "{C}, non perdo mai il mio {R}",
            "guardo avanti, {C}, verso il {R}",
            "mi resta addosso tutto il {R}",
            "non vendo l'anima per un {R}",
            "{C}, difendo ancora il mio {R}",
        )
        Form.NOUN_F -> listOf(
            "porto dentro, {C}, tutta la mia {R}",
            "cerco ancora, {C}, una vera {R}",
            "resto sveglio col peso della {R}",
            "{C}, non perdo mai la mia {R}",
            "guardo avanti, {C}, verso la {R}",
            "mi resta addosso tutta la {R}",
            "non vendo l'anima per una {R}",
            "{C}, difendo ancora la mia {R}",
        )
        Form.NOUN_E -> listOf(
            "porto dentro, {C}, tutto questo {R}",
            "cerco ancora, {C}, un po' di {R}",
            "resto sveglio col peso di questo {R}",
            "{C}, non perdo mai il mio {R}",
            "guardo avanti, {C}, verso questo {R}",
            "mi resta addosso tutto il {R}",
            "non vendo l'anima per questo {R}",
            "{C}, difendo ancora il mio {R}",
        )
        Form.NOUN_P -> listOf(
            "porto dentro, {C}, tutti i miei {R}",
            "conto ancora, {C}, i miei {R}",
            "resto sveglio tra tutti questi {R}",
            "{C}, non perdo mai i miei {R}",
            "guardo avanti, {C}, oltre i {R}",
            "mi restano addosso tutti i {R}",
            "non vendo l'anima per i {R}",
            "{C}, difendo ancora i miei {R}",
        )
        Form.ENGLISH -> listOf(
            "resto vero, {C}, niente {R}",
            "parlo chiaro, {C}, vivo il {R}",
            "non cambio faccia per il {R}",
            "{C}, tengo stretto il mio {R}",
            "guardo avanti, {C}, sempre {R}",
            "porto addosso, {C}, questo {R}",
            "non vendo l'anima per il {R}",
            "{C}, resto dentro il mio {R}",
        )
    }

    private fun clausesFor(context: String, rhyme: String): List<String> {
        val themed = when {
            Regex("amore|cuore|lei|baci|addio|manca").containsMatchIn(context) -> listOf(
                "col cuore in mano", "tra i ricordi di noi", "senza dire addio", "con il fiato corto")
            Regex("dolore|ferit|cicatric|pianto|lacrim|soffr").containsMatchIn(context) -> listOf(
                "con le cicatrici addosso", "tra le lacrime e il fumo", "col dolore in gola", "senza chiedere aiuto")
            Regex("strada|quartiere|palermo|città|vicoli|marciapiede").containsMatchIn(context) -> listOf(
                "tra queste strade vuote", "sotto i lampioni spenti", "tra i vicoli del quartiere", "con le scarpe consumate")
            Regex("notte|luna|buio|sonno|sveglio").containsMatchIn(context) -> listOf(
                "quando cala la notte", "sotto una luna stanca", "mentre il buio mi guarda", "senza chiudere occhio")
            Regex("sogno|traguardo|futuro|successo|fama|palco").containsMatchIn(context) -> listOf(
                "con gli occhi sul traguardo", "senza vendere la faccia", "mentre inseguo il futuro", "col sogno tra le mani")
            Regex("soldi|cash|euro|povero|ricco|tasche").containsMatchIn(context) -> listOf(
                "con le tasche vuote", "senza vendere la faccia", "tra i conti e la fame", "col prezzo da pagare")
            Regex("paura|ansia|trem|panico|ansioso").containsMatchIn(context) -> listOf(
                "anche se trema la voce", "con la paura addosso", "senza fare un passo indietro", "col fiato che si spezza")
            Regex("rabbia|odio|nemici|infami|tradit").containsMatchIn(context) -> listOf(
                "con la rabbia in gola", "senza abbassare lo sguardo", "tra gli infami e il fumo", "col sangue che bolle")
            Regex("mamma|famiglia|fratello|padre|figlio|casa").containsMatchIn(context) -> listOf(
                "pensando a chi mi aspetta", "con la famiglia nel cuore", "per chi mi ha visto cadere", "senza dimenticare casa")
            Regex("libert|catene|gabbia|prigione|libero").containsMatchIn(context) -> listOf(
                "senza catene addosso", "fuori da questa gabbia", "con le mani libere", "senza chiedere permesso")
            else -> listOf(
                "da solo contro il vento", "con la testa alta", "tra il fumo e i ricordi",
                "senza perdere la strada", "col fiato in gola", "mentre il tempo scappa")
        }
        val clean = themed.filter { clause ->
            clause.split(Regex("\\s+")).none { it.trim(',', '.') == rhyme }
        }
        return clean.ifEmpty { listOf("con la testa alta", "senza perdere la strada") }
    }

    private fun shorten(line: String): String {
        // Barre brevi: via la subordinata centrale, resta il senso e la rima.
        val parts = line.split(", ").filter { it.isNotBlank() }
        return if (parts.size >= 3) parts.first() + ", " + parts.last() else line
    }

    private val ENGLISH = setOf(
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
