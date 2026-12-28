import Foundation
import HatchAppCore

/// The words the app shows itself, outside the platform UI: its dialogs and
/// the notices' title. `Localization/<language>.lproj/Localizable.strings`
/// holds them.
enum HostText: String, CaseIterable {
    case ok, cancel, open
    case openOnTitle, openOnLink, openOnPush
    case notSignedInTitle, notSignedInMessage
    case couldNotStart, couldNotOpenTitle, couldNotOpenMessage
    case downloading, couldNotDownload, couldNotDownloadNamed, downloadRefused, downloadsFull
    case answerNotNeeded, answerNotSent, answerInApp
    case noticesTitle
    case consentAlarmTitle, consentAlarm, consentInstance, consentThisApp, consentYes, consentNo
    case consentHealthTitle, consentHealthRead, consentHealthWrite
    case consentServerTitle, consentServer, consentServerOpenTitle, consentServerOpen
    case alarmStop
    /// The quick actions of the app made for one App.
    case reload, settings

    private static let languageKey = "hatch.language"

    /// The language the user picked, as the platform UI said last
    /// (`hatch.host.language.changed`); nil goes by the device, as the UI
    /// does then. Kept for the next engine and the next launch, which show
    /// it before the instance answers (`hello`).
    @MainActor static var language = keptLanguage {
        didSet { UserDefaults.standard.set(language, forKey: languageKey) }
    }

    static var keptLanguage: String? { UserDefaults.standard.string(forKey: languageKey) }

    @MainActor func text(_ arguments: CVarArg...) -> String {
        let format = Self.bundle(for: Self.language).localizedString(forKey: rawValue, value: nil, table: nil)
        return arguments.isEmpty ? format : String(format: format, arguments: arguments)
    }

    @MainActor static func name(_ type: HealthType) -> String {
        bundle(for: language).localizedString(forKey: "health.\(type.rawValue)", value: nil, table: nil)
    }

    @MainActor static func list(_ names: [String]) -> String {
        let format = ListFormatter()
        format.locale = Locale(identifier: localization(for: language))
        return format.string(from: names) ?? names.joined(separator: ", ")
    }

    /// The translation `language` means (`zh-CN` is `zh-Hans`), or the
    /// device's.
    private static func localization(for language: String?) -> String {
        let named = language.flatMap {
            Bundle.preferredLocalizations(from: Bundle.main.localizations, forPreferences: [$0]).first
        }
        return named ?? Bundle.main.preferredLocalizations.first ?? "en"
    }

    private static func bundle(for language: String?) -> Bundle {
        guard let path = Bundle.main.path(forResource: localization(for: language), ofType: "lproj"),
            let bundle = Bundle(path: path)
        else { return .main }
        return bundle
    }
}
