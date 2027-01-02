package app.zeno.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EditorTextStatsTest {
    @Test fun analisiTestoContaBarreEFinaliSenzaBloccareLogicaUI() {
        val stats = analyzeEditorText("Prima riga,\nSeconda città!\n\n")
        assertEquals("città", stats.lastWord)
        assertEquals(2, stats.lineCount)
        assertTrue("riga" in stats.usedEndings)
        assertTrue("città" in stats.usedEndings)
    }

    @Test fun annullaRimaRipristinaSoloSeIlTestoNonEStatoModificatoDopo() {
        assertEquals("Testo precedente", undoRhymedText("Testo generato", "Testo precedente", "Testo generato"))
        assertEquals(null, undoRhymedText("Modificato dopo", "Testo precedente", "Testo generato"))
    }
}
