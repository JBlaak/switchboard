package dev.jblaak.switchboard.ui.session

import dev.jblaak.switchboard.protocol.LandOffer
import dev.jblaak.switchboard.protocol.PhoneLand
import dev.jblaak.switchboard.protocol.PrDot
import org.junit.Assert.assertEquals
import org.junit.Test

class LandBarTest {

    @Test
    fun `the pull request chip links to the pull request on GitHub`() {
        /* Given */
        val land = PhoneLand("jblaak/switchboard", 488, LandOffer.Land, "Land it", PrDot.Green)

        /* When */
        val url = pullRequestUrl(land)

        /* Then */
        assertEquals("https://github.com/jblaak/switchboard/pull/488", url)
    }
}
