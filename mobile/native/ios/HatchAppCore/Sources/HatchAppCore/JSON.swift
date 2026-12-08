import Foundation

enum JSON {
    /// Whether a value JSONSerialization decoded was `true` or `false`.
    static func isBool(_ value: Any) -> Bool {
        #if canImport(Darwin)
            guard let number = value as? NSNumber else { return false }
            return CFGetTypeID(number) == CFBooleanGetTypeID()
        #else
            // swift-corelibs-foundation decodes JSON booleans as its
            // `__NSCFBoolean` (`objCType` "c"; JSON numbers are never chars),
            // and literals are Swift `Bool`. Any JSON 0 or 1 casts to `Bool`.
            if type(of: value) == Bool.self { return true }
            guard let number = value as? NSNumber else { return false }
            return String(cString: number.objCType) == "c"
        #endif
    }
}
