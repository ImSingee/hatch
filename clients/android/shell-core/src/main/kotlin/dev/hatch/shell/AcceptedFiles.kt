package dev.hatch.shell

/** What a page's `<input type="file" accept="…">` takes, as Android's file picker wants it. */
object AcceptedFiles {
    /** The names one kind of file goes by: the picker shows a file only under the name its provider gave it. */
    private val SAME =
        listOf(
            setOf("text/csv", "text/comma-separated-values"),
            setOf("text/xml", "application/xml"),
        )

    /**
     * The media types [accept] names (each entry a type or an ending like
     * `.csv`, or several with commas); none when it takes any file, or an
     * ending or a type the device does not know, whose files would never show.
     * [typeOf] is the device's type for an ending, [isKnown] whether it has an ending for a type.
     */
    fun types(accept: List<String>, typeOf: (String) -> String?, isKnown: (String) -> Boolean): List<String> {
        val types = linkedSetOf<String>()
        for (entry in accept.flatMap { it.split(',') }) {
            val name = entry.trim().lowercase()
            val type =
                when {
                    name.startsWith(".") -> typeOf(name.drop(1)) ?: return emptyList()
                    '/' in name -> if (name.endsWith("/*") || isKnown(name)) name else return emptyList()
                    else -> continue
                }
            if (type == "*/*") return emptyList()
            types += SAME.find { type in it } ?: setOf(type)
        }
        return types.toList()
    }
}
