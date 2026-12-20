package dev.hatch.shell

import java.io.File

/** Files of the repository and of the prepared build (`scripts/build.sh prepare`). */
object Repo {
    fun file(path: String): File = File(System.getProperty("hatch.repo") ?: error("hatch.repo is not set"), path)

    /** The built-in platform UI `prepare` wrote: `bundle.nshc`, `capabilities.json`, `app.json`. */
    fun platformUi(name: String): File {
        val file = File(System.getProperty("hatch.platformUi") ?: error("hatch.platformUi is not set"), name)
        check(file.isFile) { "$file is missing: run clients/android/scripts/build.sh prepare first." }
        return file
    }
}
