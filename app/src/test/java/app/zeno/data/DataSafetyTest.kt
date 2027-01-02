package app.zeno.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class DataSafetyTest {
    @Test fun backupVerificatoNonSovrascriveUnaCopiaEsistente() {
        val dir = createTempDir(prefix = "zeno-backup-test")
        try {
            val source = File(dir, "note.txt").apply { writeText("testo precedente") }
            val backup = File(dir, "undo.txt")
            assertTrue(copyFileVerified(source, backup))
            assertEquals("testo precedente", backup.readText())

            source.writeText("")
            assertFalse(copyFileVerified(source, backup))
            assertEquals("testo precedente", backup.readText())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun titoloRecRestaVisibileFincheLaPrimaRigaNonCambia() {
        assertEquals("Titolo REC", displayProjectTitle("prima barra", "Titolo REC", "prima barra"))
        assertEquals("nuova barra", displayProjectTitle("nuova barra", "Titolo REC", "prima barra"))
        assertEquals("Titolo REC", displayProjectTitle(null, "Titolo REC", ""))
        assertEquals("prima riga", displayProjectTitle("prima riga", "null", "null"))
    }
}
