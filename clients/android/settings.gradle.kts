// The Hatch Android client: the platform UI on NSH in a native host.
// `shell-core` is the host logic on the JVM (no Android, no NSH); `app` is
// the Android app. The phone runtime's Kotlin core still lives in
// mobile/native/android, which the Expo app builds too, and is included
// from there until that app retires.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    plugins {
        id("com.android.application") version "9.2.1"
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
        // NSH's nsh.aar, which mobile/native/scripts/fetch-nsh-sdk.mjs
        // downloads and checks by SHA-256, served from here only: no other
        // repository may provide com.longbridge.nsh.
        exclusiveContent {
            forRepository { maven { url = uri("../../mobile/native/android/vendor/maven") } }
            filter { includeGroup("com.longbridge.nsh") }
        }
    }
}

rootProject.name = "hatch-android"
include(":shell-core")
include(":app")
include(":hatch-app-core")
project(":hatch-app-core").projectDir = file("../../mobile/native/android/core")
include(":hatch-app-glance")
project(":hatch-app-glance").projectDir = file("../../mobile/native/android/glance")
