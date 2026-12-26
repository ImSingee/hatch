// What Hatch's native App runtime on Android shares, built on its own for its
// JVM unit tests: `core` and the glance interpreter, `glance`. The Android
// client includes both in its build (clients/android/settings.gradle.kts).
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
    }
}

rootProject.name = "hatch-app-native"
include(":hatch-app-core")
project(":hatch-app-core").projectDir = file("core")
include(":hatch-app-glance")
project(":hatch-app-glance").projectDir = file("glance")
