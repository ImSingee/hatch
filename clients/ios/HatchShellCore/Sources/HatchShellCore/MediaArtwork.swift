import CoreGraphics
import Foundation
import ImageIO

/// The picture beside a title. Its file comes from an App's backend or from
/// anywhere, and a small file may hold a picture that fills the memory.
public enum MediaArtwork {
    /// The longer side of what is shown.
    static let side = 1024
    /// The largest picture that is read at all.
    static let maxPixels = 50_000_000.0

    /// The picture, made small and upright; nil for what is none.
    public static func thumbnail(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
            let shape = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let width = shape[kCGImagePropertyPixelWidth] as? Double,
            let height = shape[kCGImagePropertyPixelHeight] as? Double, width * height <= maxPixels
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side, kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}
