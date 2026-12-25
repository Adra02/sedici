package app.zeno.data
import org.junit.Assert.*
import org.junit.Test
class ShareNamesTest {
    @Test fun beatNameKeepsAudioExtAndSanitizes() {
        assertEquals("il mio beat.mp3", ShareNames.beatFileName("il mio beat.mp3"))
        // Gia' .bin: resta .bin singolo, trattino conservato.
        assertEquals("beat-copy-1.bin", ShareNames.beatFileName("beat-copy-1.bin"))
        assertEquals("beat.bin", ShareNames.beatFileName(""))
        assertEquals("beat.bin", ShareNames.beatFileName("   "))
        assertEquals("passwd.bin", ShareNames.beatFileName("../../etc/passwd"))
        assertFalse(ShareNames.beatFileName("../../etc/passwd").contains("/"))
        assertFalse(ShareNames.beatFileName("..\\..\\beat.mp3").contains("\\"))
        // Estensione sconosciuta o assente: .bin aggiunto una volta sola.
        assertEquals("beat.xyz.bin", ShareNames.beatFileName("beat.xyz"))
        assertEquals("beat.bin", ShareNames.beatFileName("beat"))
        assertEquals("beat.mp3", ShareNames.beatFileName("beat.MP3"))
    }
    @Test fun beatNameLongKeepsExtension() {
        val name = ShareNames.beatFileName("a".repeat(100) + ".mp3")
        assertTrue(name.endsWith(".mp3"))
        assertTrue(name.length <= 80)
        val bin = ShareNames.beatFileName("b".repeat(100))
        assertTrue(bin.endsWith(".bin"))
        assertTrue(bin.length <= 80)
    }
    @Test fun titleFromFirstLine() {
        assertEquals("Prima barra", ShareNames.titleOf("\nPrima barra\nseconda"))
        assertEquals("Nuova traccia", ShareNames.titleOf("  \n"))
        assertEquals("Nuova traccia", ShareNames.titleOf(""))
        assertTrue(ShareNames.titleOf("x".repeat(100)).length <= 60)
    }
    @Test fun extraTextCappedForBinder() {
        assertEquals("ciao", ShareNames.extraTextOrNull("ciao"))
        assertNull(ShareNames.extraTextOrNull(""))
        assertNull(ShareNames.extraTextOrNull("   "))
        assertNotNull(ShareNames.extraTextOrNull("x".repeat(30_000)))
        // Oltre soglia: niente extra, il testo viaggia come file (tre
        // copie nell'intent non devono saturare il Binder).
        assertNull(ShareNames.extraTextOrNull("x".repeat(30_001)))
    }
    @Test fun neverSilentBeatOnlyWhenTextExpected() {
        // Progetto scelto con testo in scheda ma testo caricato vuoto:
        // blocco con errore, mai invio col solo beat.
        assertNotNull(ShareNames.sendBlockReason("", beatExpected = true, requireText = true))
        assertNotNull(ShareNames.sendBlockReason("  \n ", beatExpected = true, requireText = true))
        // Testo presente: si invia sempre.
        assertNull(ShareNames.sendBlockReason("barra", beatExpected = true, requireText = true))
        assertNull(ShareNames.sendBlockReason("barra", beatExpected = false, requireText = false))
        // Testo vuoto col beat: MAI invio col solo beat, in ogni caso.
        assertNotNull(ShareNames.sendBlockReason("", beatExpected = true, requireText = false))
        assertNotNull(ShareNames.sendBlockReason(" \n ", beatExpected = true, requireText = false))
        // Niente di niente: blocco.
        assertNotNull(ShareNames.sendBlockReason("", beatExpected = false, requireText = false))
        // Testo presente senza beat: si invia (beat facoltativo).
        assertNull(ShareNames.sendBlockReason("barra", beatExpected = false, requireText = true))
    }
    @Test fun mimeMatchesContent() {
        assertEquals("*/*", ShareNames.mimeFor(hasText = true, hasBeat = true))
        assertEquals("audio/*", ShareNames.mimeFor(hasText = false, hasBeat = true))
        assertEquals("text/plain", ShareNames.mimeFor(hasText = true, hasBeat = false))
    }
}
