package app.zeno.data

import org.junit.Assert.assertEquals
import org.junit.Test

class RimarioTest {
    @Test fun mantieneAccentoEsplicitoNelCalcoloDellaRima() {
        assertEquals("itta", Rimario.rhymeKey("citta"))
        assertEquals("a", Rimario.rhymeKey("città"))
        assertEquals("apito", Rimario.rhymeKey("càpito"))
        assertEquals("ito", Rimario.rhymeKey("capìto"))
    }

    @Test fun ultimaParolaConservaAccentoPerLaRicerca() {
        val word = Rimario.lastWord("Scrivo di città!")
        assertEquals("itta", Rimario.rhymeKey(word))
        assertEquals("citta\u0300", word)
    }
}
