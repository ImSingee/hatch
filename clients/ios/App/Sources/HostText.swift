import Foundation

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

    /// The translation `language` means (`zh-CN` is `zh-Hans`).
    static func bundle(for language: String?) -> Bundle {
        guard let language,
            let name = Bundle.preferredLocalizations(from: Bundle.main.localizations, forPreferences: [language]).first,
            let path = Bundle.main.path(forResource: name, ofType: "lproj"), let bundle = Bundle(path: path)
        else { return .main }
        return bundle
    }
}
