package dev.hatch.shell

import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * Where the display folds across the platform UI's engine, as the host
 * reports it in `hatch.host.window.changed` (contract 1.7,
 * `docs/platform-ui-host.md`, "Folds"). The app reads Jetpack
 * WindowManager's `FoldingFeature`s into [Region]s; this maps them to the
 * payload, as the iOS host's `WindowFolds` does.
 */
object WindowFolds {
    /**
     * A fold of the display across the engine's view: its bounds in the
     * view's dp, with the margin content keeps clear of (a hinge's width;
     * none for a seamless fold).
     */
    data class Region(
        val x: Double,
        val y: Double,
        val width: Double,
        val height: Double,
        /** Runs top to bottom (a left and a right part). */
        val vertical: Boolean,
        /** Bent part way; flat otherwise. */
        val halfOpened: Boolean,
        /** Hides what lies under it (a hinge between two screens). */
        val occludes: Boolean,
    )

    /**
     * A fold the window reports (a `FoldingFeature`: its bounds [left],
     * [top], [right], [bottom] in the window's pixels) in the engine view's
     * dp, the units NSH lays out in: less the view's place in the window
     * ([viewX], [viewY], `getLocationInWindow`), over the display's [density].
     */
    fun inView(
        left: Int,
        top: Int,
        right: Int,
        bottom: Int,
        viewX: Int,
        viewY: Int,
        density: Double,
        vertical: Boolean,
        halfOpened: Boolean,
        occludes: Boolean,
    ): Region =
        Region(
            x = (left - viewX) / density,
            y = (top - viewY) / density,
            width = (right - left) / density,
            height = (bottom - top) / density,
            vertical = vertical,
            halfOpened = halfOpened,
            occludes = occludes,
        )

    /** The most folds a payload carries, as the UI reads them (`MAX_FOLDS`). */
    const val MAX_FOLDS = 8

    /** The largest coordinate the UI takes (`MAX_POINTS`). */
    private const val MAX_POINTS = 100_000.0

    /** The first contract minor whose UI reads `window.changed`. */
    const val CONTRACT_MINOR = 7

    /**
     * The folds [regions] report, at the half dp layout places views on: a
     * fold that moves by less (an animation's frames, rounding between
     * reads) is the same fold. One the UI would refuse (not finite, out of
     * range) is left out, so the others still reach it.
     */
    fun folds(regions: List<Region>): List<Region> =
        regions.filter(::isReadable).take(MAX_FOLDS).map {
            it.copy(x = half(it.x), y = half(it.y), width = half(it.width), height = half(it.height))
        }

    /** `window.changed`'s payload for [regions]: `folds: []` while the display does not fold. */
    fun payload(regions: List<Region>): Map<String, Any?> = payloadOf(folds(regions))

    private fun payloadOf(folds: List<Region>): Map<String, Any?> =
        mapOf(
            "folds" to
                folds.map { fold ->
                    mapOf(
                        "bounds" to mapOf("x" to fold.x, "y" to fold.y, "width" to fold.width, "height" to fold.height),
                        "orientation" to if (fold.vertical) "vertical" else "horizontal",
                        "state" to if (fold.halfOpened) "halfOpened" else "flat",
                        "occludes" to fold.occludes,
                    )
                },
        )

    private fun half(value: Double): Double = (value * 2).roundToLong() / 2.0

    private fun isReadable(region: Region): Boolean =
        listOf(region.x, region.y).all { it.isFinite() && abs(it) <= MAX_POINTS } &&
            listOf(region.width, region.height).all { it.isFinite() && it >= 0 && it <= MAX_POINTS }

    /**
     * The display a window is on, as it stands: its size in pixels, the
     * largest the window could be (WindowManager's maximum window metrics).
     * Folding or unfolding a device moves the window to another display, and
     * a quarter turn swaps the width and height. A half turn keeps the size:
     * WindowManager need not report the folds again when they stay where
     * they were, so the folds reported before stand.
     */
    data class Display(val width: Int, val height: Int)

    /**
     * The display's folds ([T], WindowManager's `FoldingFeature`s) as it
     * reported them last, for the display it was then. WindowManager
     * reports the folds a moment after the device folded, unfolded or
     * turned a quarter, while the app already lays out for the display it is on now:
     * until it reports again, the folds it reported before are another
     * display's, and this one has none to tell. A window that only changes
     * size or moves on the same display keeps its folds, which WindowManager
     * reports again when they move within it.
     */
    class Features<T> {
        private var features: List<T> = emptyList()
        private var display: Display? = null

        /** WindowManager reported [features] for the window on [display], the display as it is now. */
        fun reported(features: List<T>, display: Display) {
            this.features = features
            this.display = display
        }

        /** The folds of the window on [display], the display as it is now: none unless WindowManager reported them for it. */
        fun current(display: Display): List<T> = if (display == this.display) features else emptyList()
    }

    /**
     * What the host tells one engine about folds (each engine's host has its
     * own, so a new engine hears nothing before its own `hello`). The app reads the
     * window's layout whenever it changes and the view moves; the engine
     * hears only a change of the folds, and only once its UI said `hello`
     * for a minor that reads them. At that `hello` it gets the folds as they
     * are then, whatever changed before.
     */
    class Reporter {
        /** The folds read last; null before the first read. */
        private var folds: List<Region>? = null
        private var listening = false

        /** Reads [regions]: the payload to send the engine now, or null. */
        fun read(regions: List<Region>): Map<String, Any?>? {
            val next = folds(regions)
            if (next == folds) return null
            folds = next
            return if (listening) payloadOf(next) else null
        }

        /**
         * A new engine's UI said `hello` with [contractMinor]: the payload to
         * send it, or null for a UI that predates folds (it would never
         * listen, and the event would only wait in the engine).
         */
        fun hello(contractMinor: Int?): Map<String, Any?>? {
            listening = (contractMinor ?: 0) >= CONTRACT_MINOR
            if (!listening) return null
            // What it is told before the first read: no folds, which a read of none then does not repeat.
            val told = folds ?: emptyList<Region>().also { folds = it }
            return payloadOf(told)
        }
    }
}
