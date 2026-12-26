# Phone releases

The Release workflow (`.github/workflows/release.yml`) sets every product
version, tags the commit `v<version>` and starts the builds of the tag. For
the phones that means:

- **iOS**: `.github/workflows/mobile-testflight.yml` builds `clients/ios` on
  EAS and submits it to TestFlight. Nothing is left to do by hand.
- **Android**: the user builds the APK of the tag, since only they hold the key
  that signs it ([below](#the-android-apk)).

## The iOS build

EAS builds the plain Xcode project; the client uses no Expo code. The parts:

| File                                        | What it does                                                                                                                                                                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clients/ios/.eas/workflows/testflight.yml` | The build on EAS (`builder: xcode`): archives the `Hatch` scheme in Release with Xcode 27.2, signed with the credentials stored on EAS.                                                                                     |
| `clients/ios/scripts/eas-prepare.sh`        | Runs there first: installs xcodegen and the repository's dependencies, then runs `scripts/build.sh prepare` for the platform UI and `Hatch.xcodeproj`.                                                                      |
| `clients/ios/app.json`, `package.json`      | Name the EAS project, `@singee/hatch-mobile` (`2ed99159-8abc-41eb-91a5-c6c754bb4354`), and the pinned EAS CLI. The project is the Expo app's, so the stored credentials and the build numbers go on. Do not create another. |
| `clients/ios/eas.json`                      | Where a build is submitted: Apple app `6830081962`, team `SM96W8VVK9`, the internal TestFlight group `Singee Internal`. It is not submitted for public App Store review.                                                    |
| `.easignore`                                | What of the repository is uploaded. It replaces every `.gitignore`.                                                                                                                                                         |

The user-facing version is `MARKETING_VERSION` in `clients/ios/project.yml`,
which the release sets. The build number is one above the larger of the
project's own and the last one EAS stored for `app.hatch.mobile`, builds of the
Expo app included; a build that fails may use one up.

The workflow needs one repository secret, `EXPO_TOKEN`, an access token of the
Expo account. To try a branch without giving testers anything, start it with
`submit` off:

```sh
gh workflow run mobile-testflight.yml -f ref=<branch> -f submit=false
```

It builds, uses build quota of the Expo account, and leaves the signed `.ipa`
on the build's page. A build is ready for testers only once App Store Connect
shows it as Testing in the group: a finished submission alone does not prove
that.

### Signing

EAS holds the Apple Distribution certificate, an App Store provisioning
profile for each bundle ID and the App Store Connect API key that submits.
Certificate and profiles expire on October 17, 2027. The build uses them as
stored and changes nothing at Apple. So the user acts when:

- **A target with a bundle ID of its own is added.** It needs an App ID and an
  App Store profile. Stored are those of `app.hatch.mobile` and
  `app.hatch.mobile.NotificationService`. On a Mac, on a checkout that has the
  target, before the next release:

  ```sh
  clients/ios/scripts/eas-credentials.sh
  ```

  It needs xcodegen and pnpm. Sign in to Expo and to the Apple account when it
  asks, and let it reuse the distribution certificate. It creates what the new target lacks and keeps
  what works. The shared Keychain group needs no capability on the App ID.

- **An entitlement that needs a capability is added.** Switch the capability on
  for the bundle ID in the Apple Developer account first. That ends its
  profile, and the script above makes a new one. The app uses push
  notifications and time-sensitive notifications; its notification extension,
  push notifications.

Do not revoke credentials that work. A local `.p8`, `.p12` or
`credentials.json` never enters Git or the upload.

The shared APNs keys the instances use are separate from all this: see
`docs/notifications.md`.

A build under another bundle ID cannot use those shared keys, which Apple limits
to `app.hatch.mobile`. Its instance needs an APNs key of the team that signs it:
see "Keys for other iOS apps" in `docs/notifications.md`.

## The Android APK

`app.hatch.mobile.next` is signed with the user's own key, which is in neither
the repository nor CI ("Signing a Release" in `clients/android/README.md`
creates it and tells the build where it is; the `HATCH_ANDROID_KEY…` environment
variables win over `~/.gradle/gradle.properties`, so set none of another app's). For a release, on the machine that
has it:

```sh
git fetch --tags && git checkout v<version>
pnpm install --frozen-lockfile
HATCH_ANDROID_VARIANT=release clients/android/scripts/build.sh
```

The APK is `clients/android/app/build/outputs/apk/release/app-release.apk`. The
release set its version, and its version code follows from that, so it updates
the release before it. Do not set `HATCH_APP_CONFIG`: that builds another app
(`docs/standalone-android.md`). The code has three digits each for the minor and the
patch number, so neither goes above 999. Where a build with a higher
`HATCH_ANDROID_VERSION_CODE` was handed out, set a higher one again until the
code of the version passes it. Check who signed it before handing it out:

```sh
"$ANDROID_HOME"/build-tools/<version>/apksigner verify --print-certs clients/android/app/build/outputs/apk/release/app-release.apk
```

## References

- [EAS: build an Xcode project](https://docs.expo.dev/eas/workflows/pre-packaged-jobs/#build-an-xcode-project)
- [EAS: submit to the App Store](https://docs.expo.dev/submit/ios/)
- [Monorepo builds](https://docs.expo.dev/build-reference/build-with-monorepos/)
