package dev.hatch.shell

/**
 * A setting that is on while any of [askers] wants it. While one of them has
 * not said yet and none wants it, nothing is set: an off then could end what
 * that one turns out to need.
 */
class WantedByAny<T>(private val askers: Set<T>, private val set: (Boolean) -> Unit) {
    private val said = mutableMapOf<T, Boolean>()

    fun say(asker: T, wants: Boolean) {
        said[asker] = wants
        val wanted = said.values.any { it }
        if (wanted || said.keys.containsAll(askers)) set(wanted)
    }
}
