package app.zeno.data

import org.junit.Assert.assertEquals
import org.junit.Test

class RimarioTest {
    @Test fun mantieneAccentoEsplicitoNelCalcoloDellaRima() {
        // "citta" is an existing dictionary entry for the normally stressed
        // final-syllable word; an explicit written accent must preserve that
        // stress even though normalization removes the accent for lookup.
        assertEquals("a", Rimario.rhymeKey("citta"))
        assertEquals("a", Rimario.rhymeKey("città"))
        assertEquals("apito", Rimario.rhymeKey("càpito"))
        assertEquals("ito", Rimario.rhymeKey("capìto"))
    }

    @Test fun ultimaParolaConservaAccentoPerLaRicerca() {
        val word = Rimario.lastWord("Scrivo di città!")
        assertEquals("a", Rimario.rhymeKey(word))
        assertEquals("citta\u0300", word)
    }
}
