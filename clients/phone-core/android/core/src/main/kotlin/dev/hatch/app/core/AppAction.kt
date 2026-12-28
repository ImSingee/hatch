package dev.hatch.app.core

import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

/** An action an App declares (`docs/app-actions.md`), as `AppService/ListAppActions` gives it. */
data class AppAction(val name: String, val title: String, val icon: String? = null, val inputs: List<Input> = emptyList()) {
    /** An action takes at most one input of each: the type says which field a value is for. */
    enum class Kind(val wire: String) {
        TEXT("text"),
        NUMBER("number"),
        DATE("date"),
        CHOICE("choice"),
    }

    data class Input(
        val name: String,
        val kind: Kind,
        val title: String,
        /** The question for the user when the value is missing. */
        val ask: String? = null,
        val options: List<String> = emptyList(),
        /** Used when the user gives no value: a text or a number, for a date only `now`. */
        val fallback: Any? = null,
    ) {
        /** What to ask the user with. */
        val question: String
            get() = ask ?: title

        val json: Map<String, Any?>
            get() = mapOf("name" to name, "type" to kind.wire, "title" to title, "ask" to ask, "options" to options, "defaultValue" to fallback)

        companion object {
            fun read(value: Any?): Input? {
                val map = value as? Map<*, *> ?: return null
                return Input(
                    map["name"] as? String ?: return null,
                    Kind.entries.find { it.wire == map["type"] } ?: return null,
                    map["title"] as? String ?: return null,
                    map["ask"] as? String,
                    (map["options"] as? List<*>).orEmpty().filterIsInstance<String>(),
                    when (val fallback = map["defaultValue"]) {
                        is String -> fallback
                        is Number -> fallback.toDouble()
                        else -> null
                    },
                )
            }
        }
    }

    /** What the user gave, in the one field of each type. */
    data class Fields(
        val text: String? = null,
        val number: Double? = null,
        /** RFC 3339, with a time zone. */
        val date: String? = null,
        val choice: String? = null,
    ) {
        /** Null for none; an empty text is none. */
        fun value(kind: Kind): Any? =
            when (kind) {
                Kind.TEXT -> text?.takeIf { it.isNotEmpty() }
                Kind.NUMBER -> number?.takeIf { it.isFinite() }
                Kind.DATE -> date
                Kind.CHOICE -> choice?.takeIf { it.isNotEmpty() }
            }
    }

    data class Filled(
        /** What the App receives, once there is nothing to [ask] for. */
        val values: Map<String, Any>,
        val ask: List<Input>,
        /** Given, but no input of the action takes it. */
        val unused: List<Kind>,
    )

    /** [now] is the time the run starts, in RFC 3339 ([stamp]). */
    fun fill(fields: Fields, now: String): Filled {
        val values = mutableMapOf<String, Any>()
        val ask = mutableListOf<Input>()
        for (input in inputs) {
            val given = fields.value(input.kind)
            when {
                // A value the user gave is never silently replaced, also where there is a default.
                given != null -> if (input.kind != Kind.CHOICE || given in input.options) values[input.name] = given else ask += input
                input.fallback != null -> values[input.name] = if (input.kind == Kind.DATE) now else input.fallback
                else -> ask += input
            }
        }
        return Filled(values, ask, Kind.entries.filter { kind -> fields.value(kind) != null && inputs.none { it.kind == kind } })
    }

    /** The run of this action of [appId], for a shortcut of the launcher. */
    fun request(appId: String, values: Map<String, Any>): AppRequest =
        AppRequest(appId, CAPABILITY, "app-action", "appAction", "hatch.app-action", strict = false) {
            mapOf("requestId" to it, "name" to name, "values" to values, "source" to "launcher")
        }

    val json: Map<String, Any?>
        get() = mapOf("name" to name, "title" to title, "icon" to icon, "inputs" to inputs.map(Input::json))

    companion object {
        const val CAPABILITY = "actions"

        /** Null also for one with an input this client does not know: it could not fill it. */
        fun read(value: Any?): AppAction? {
            val map = value as? Map<*, *> ?: return null
            val given = (map["inputs"] as? List<*>).orEmpty()
            val inputs = given.mapNotNull(Input::read)
            if (inputs.size != given.size) return null
            return AppAction(map["name"] as? String ?: return null, map["title"] as? String ?: return null, map["icon"] as? String, inputs)
        }

        /** [time] in RFC 3339, in its own zone. */
        fun stamp(time: ZonedDateTime): String = DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(time.truncatedTo(ChronoUnit.SECONDS))
    }
}

/** An App that offers actions now, which are in the App's order. */
data class AppActions(val appId: String, val slug: String, val name: String, val iconPath: String?, val actions: List<AppAction>) {
    val json: Map<String, Any?>
        get() = mapOf("appId" to appId, "slug" to slug, "name" to name, "iconPath" to iconPath, "actions" to actions.map(AppAction::json))

    companion object {
        fun read(value: Any?): AppActions? {
            val map = value as? Map<*, *> ?: return null
            return AppActions(
                (map["appId"] as? String)?.takeIf(AppScope::isAppId) ?: return null,
                map["slug"] as? String ?: return null,
                map["name"] as? String ?: return null,
                map["iconPath"] as? String,
                (map["actions"] as? List<*>).orEmpty().mapNotNull(AppAction::read),
            )
        }
    }
}

/** What came of a run (`docs/app-actions.md`, "The answer"). */
sealed class AppActionResult {
    /** [say] is shown; [value] is a result for a next step, which the launcher has none of. */
    data class Done(val say: String?, val value: String) : AppActionResult()

    data class Failed(val failure: AppActionFailure) : AppActionResult()

    companion object {
        /** Of `say` and of an error, in code points. */
        const val MAX_SAY = 300
        const val MAX_VALUE_BYTES = 64 * 1024

        /** Reads the App's answer; [open] when the App the user has open gave it. */
        fun of(answer: AppAnswer, open: Boolean): AppActionResult {
            if (!answer.ok) {
                val error = answer.fields["error"] as? Map<*, *>
                return Failed(
                    when (error?.get("code")) {
                        "failed" -> (error["message"] as? String)?.let(::cut)?.takeIf { it.isNotBlank() }?.let(AppActionFailure::Said) ?: AppActionFailure.CouldNot
                        "value_too_large" -> AppActionFailure.TooMuch
                        "unknown_action" -> if (open) AppActionFailure.Reopen else AppActionFailure.CouldNot
                        else -> AppActionFailure.CouldNot
                    }
                )
            }
            val say = (answer.fields["say"] as? String)?.let(::cut)
            val value = answer.fields["value"] as? String ?: say ?: ""
            return if (value.toByteArray().size > MAX_VALUE_BYTES) Failed(AppActionFailure.TooMuch) else Done(say, value)
        }

        private fun cut(text: String): String =
            if (text.codePointCount(0, text.length) <= MAX_SAY) text else text.substring(0, text.offsetByCodePoints(0, MAX_SAY))
    }
}

/** Why a run failed, as the user hears of it. */
sealed class AppActionFailure {
    /** The App's own words. */
    data class Said(val message: String) : AppActionFailure()

    data object CouldNot : AppActionFailure()

    data object TooMuch : AppActionFailure()

    /** The App is open since before it got the action. */
    data object Reopen : AppActionFailure()

    /** No answer in time. */
    data object TooLong : AppActionFailure()

    /** Its grant was revoked, or the App archived or deleted, or it has no such action any more. */
    data object Gone : AppActionFailure()

    /** Nobody is signed in to the action's instance. */
    data object SignedOut : AppActionFailure()

    /** The session there ended. */
    data object Expired : AppActionFailure()

    /** The instance does not answer. */
    data object Unreachable : AppActionFailure()
}
