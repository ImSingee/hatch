#!/usr/bin/env bash
# Resolves a Gradle build on its own, before anything is tested, so that a
# repository that refuses the runner does not fail the job:
#
#   resolve-gradle.sh <build directory> <Gradle task>...
#
# Maven Central sometimes refuses a runner for a while (429 or 5xx). Gradle
# then asks no later repository, not even the plugin portal, which has the
# same plugins, and reports only that the plugin "was not found". So after a
# failure this prints what the repositories answered, and tries again with
# Google's mirror of Maven Central, for the rest of the job too.
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
cd "$1"
shift

log="$(mktemp)"
init="${GRADLE_USER_HOME:-$HOME/.gradle}/init.d"
for attempt in 1 2 3; do
  ./gradlew --no-daemon --info "$@" > "$log" 2>&1 && exit 0
  echo "Resolving the Gradle build failed (attempt $attempt)." >&2
  sed -n '/^\* What went wrong/,/^\* Try/p' "$log" >&2
  echo "What the repositories answered:" >&2
  grep -E 'Failed to get resource|Could not (GET|HEAD)|Unable to tunnel|Exception: ' "$log" | sort | uniq -c | head -20 >&2 || true
  if [ "$attempt" = 1 ]; then
    mkdir -p "$init"
    cp "$scripts/maven-central-mirror.init.gradle" "$init/"
  fi
  [ "$attempt" = 3 ] || sleep $((attempt * 15))
done
exit 1
