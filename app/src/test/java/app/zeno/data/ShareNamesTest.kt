package app.zeno.data
import org.junit.Assert.*
import org.junit.Test
class ShareNamesTest {
    @Test fun beatNameKeepsAudioExtAndSanitizes() {
        assertEquals("il mio beat.mp3", ShareNames.beatFileName("il mio beat.mp3"))
        assertEquals("beat_copy-1.bin", ShareNames.beatFileName("beat-copy-1.bin"))
        assertEquals("beat.bin", ShareNames.beatFileName(""))
        assertFalse(ShareNames.beatFileName("../../etc/passwd").contains("/"))
    }
    @Test fun titleFromFirstLine() {
        assertEquals("Prima barra", ShareNames.titleOf("\nPrima barra\nseconda"))
        assertEquals("Nuova traccia", ShareNames.titleOf("  \n"))
    }
}
