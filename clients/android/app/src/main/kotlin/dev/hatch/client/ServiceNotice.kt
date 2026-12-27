package dev.hatch.client

/**
 * The notifications that services in the foreground show, each with an id of
 * its own. They have no tag, so two with one id would be one notification:
 * each service would take the other's away. A new one gets its line here.
 */
enum class ServiceNotice {
    /** For a moment, where a service that was started has nothing left that rings. */
    ALARM_OVER,

    /** What rings: one after the other, see [Alarms.notice]. */
    ALARM,
    ALARM_NEXT,
    MEDIA,
    SERVERS;

    /** Above those that have a tag ([Alarms], [GlanceNotifications]). */
    val id = 1_000 + ordinal
}
