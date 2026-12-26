package dev.hatch.app.core

/** The trust store refused a package: its signature, its release key (revoked) or its build. */
class PackageRefusedException(message: String) : Exception(message)
