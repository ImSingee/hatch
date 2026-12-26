// Hatch's native App runtime on Android, built on its own for its tests
// (`core`: JVM unit tests; `runtime`: engine tests on a device; `glance`:
// the glance interpreter's JVM unit tests). The Expo app includes `core` and
// `runtime` (see mobile/plugins).
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    plugins {
        id("com.android.library") version "9.2.1"
        id("org.jetbrains.kotlin.android") version "2.2.10"
        id("org.jetbrains.kotlin.jvm") version "2.2.10"
        id("org.jetbrains.kotlin.plugin.compose") version "2.2.10"
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        // NSH's nsh.aar, which scripts/fetch-nsh-sdk.mjs downloads and checks
        // by SHA-256, served from here only: no other repository may provide
        // com.longbridge.nsh.
        exclusiveContent {
            forRepository { maven { url = uri("vendor/maven") } }
            filter { includeGroup("com.longbridge.nsh") }
        }
    }
}

rootProject.name = "hatch-app-native"
include(":hatch-app-core")
project(":hatch-app-core").projectDir = file("core")
include(":hatch-app-runtime")
project(":hatch-app-runtime").projectDir = file("runtime")
include(":hatch-app-glance")
project(":hatch-app-glance").projectDir = file("glance")
