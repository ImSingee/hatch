//! The icon of the application of one App: the App's own picture, or its
//! monogram, in the shape macOS gives its icons.

use hatch_desktop_core::applications::icns;
use hatch_desktop_core::standalone::StandaloneApp;
use nsh_platform_macos::objc2::rc::{Retained, autoreleasepool};
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{AnyThread, ClassType};
use nsh_platform_macos::objc2_app_kit::{
    NSBezierPath, NSBitmapImageFileType, NSBitmapImageRep, NSColor, NSColorSpace,
    NSCompositingOperation, NSDeviceRGBColorSpace, NSFont, NSFontAttributeName,
    NSFontWeightSemibold, NSForegroundColorAttributeName, NSGraphicsContext, NSImage,
    NSImageInterpolation,
};
use nsh_platform_macos::objc2_foundation::{
    NSData, NSDictionary, NSPoint, NSRect, NSSize, NSString,
};
use objc2_app_kit::NSStringDrawing;

/// The parts of a 1024 point icon: the margin around its body, and the
/// radius of the body's corners.
const MARGIN: f64 = 100.0 / 1024.0;
const RADIUS: f64 = 185.4 / 1024.0;

/// The light tile colours of `@hatch/ui` (`sdk-internal/ui/src/theme.json`),
/// as its monograms use them.
const TILES: [u32; 11] = [
    0xC2410C, 0x7C3AED, 0x0F766E, 0x4338CA, 0xB45309, 0x334155, 0x9A3412, 0x0369A1, 0xBE185D,
    0x15803D, 0x475569,
];

/// The colour of the monogram of the App `id`: `tileIndex` of `@hatch/ui`,
/// so it is the one the App has in Hatch.
fn tile(id: &str) -> [f64; 3] {
    let hash = id.chars().fold(0x811c_9dc5_u32, |hash, c| {
        (hash ^ u32::from(c)).wrapping_mul(0x0100_0193)
    });
    let [_, red, green, blue] = TILES[hash as usize % TILES.len()].to_be_bytes();
    [red, green, blue].map(|channel| f64::from(channel) / 255.0)
}

/// The icon file of `app`'s application, with `picture` on it.
pub fn icon(app: &StandaloneApp, picture: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let picture = match picture {
        None => None,
        Some(bytes) => Some(
            NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(bytes))
                .filter(|image| image.isValid() && image.size().width > 0.0)
                .ok_or("the App's icon is not a picture")?,
        ),
    };
    let letter = app.name.trim().chars().next().unwrap_or('?');
    let letter: String = letter.to_uppercase().collect();
    icns(|size| {
        autoreleasepool(|_| {
            draw(size, |body| match &picture {
                Some(picture) => {
                    let whole = NSRect::new(NSPoint::new(0.0, 0.0), picture.size());
                    picture.drawInRect_fromRect_operation_fraction(
                        body,
                        whole,
                        NSCompositingOperation::SourceOver,
                        1.0,
                    );
                }
                None => monogram(&letter, tile(&app.id), body),
            })
        })
    })
}

fn monogram(letter: &str, [red, green, blue]: [f64; 3], body: NSRect) {
    NSColor::colorWithDeviceRed_green_blue_alpha(red, green, blue, 1.0).setFill();
    NSBezierPath::fillRect(body);
    // SAFETY: AppKit's own constants.
    let (font_name, colour_name, weight) = unsafe {
        (
            NSFontAttributeName,
            NSForegroundColorAttributeName,
            NSFontWeightSemibold,
        )
    };
    let font = NSFont::systemFontOfSize_weight(body.size.height * 0.5, weight);
    let white = NSColor::colorWithDeviceRed_green_blue_alpha(1.0, 1.0, 1.0, 1.0);
    let attributes = NSDictionary::from_slices(
        &[font_name, colour_name],
        &[font.as_super() as &AnyObject, white.as_super()],
    );
    let letter = NSString::from_str(letter);
    // SAFETY: the attributes are a font and a colour, as their names ask.
    unsafe {
        let size = letter.sizeWithAttributes(Some(&attributes));
        let at = NSPoint::new(
            body.origin.x + (body.size.width - size.width) / 2.0,
            body.origin.y + (body.size.height - size.height) / 2.0,
        );
        letter.drawAtPoint_withAttributes(at, Some(&attributes));
    }
}

/// A PNG `size` pixels wide of the icon whose body `paint` fills.
fn draw(size: u32, paint: impl FnOnce(NSRect)) -> Result<Vec<u8>, String> {
    let failed = || "the icon could not be drawn".to_owned();
    // SAFETY: with no planes given, the bitmap owns its own.
    let bitmap = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            size as isize,
            size as isize,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            0,
            0,
        )
    }
    .ok_or_else(failed)?;
    // Whatever display the Mac has, the same numbers.
    let bitmap: Retained<NSBitmapImageRep> = bitmap
        .bitmapImageRepByRetaggingWithColorSpace(&NSColorSpace::sRGBColorSpace())
        .unwrap_or(bitmap);
    let context =
        NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap).ok_or_else(failed)?;
    NSGraphicsContext::saveGraphicsState_class();
    NSGraphicsContext::setCurrentContext(Some(&context));
    context.setImageInterpolation(NSImageInterpolation::High);
    let whole = f64::from(size);
    let margin = whole * MARGIN;
    let body = NSRect::new(
        NSPoint::new(margin, margin),
        NSSize::new(whole - 2.0 * margin, whole - 2.0 * margin),
    );
    let radius = whole * RADIUS;
    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(body, radius, radius).addClip();
    paint(body);
    context.flushGraphics();
    NSGraphicsContext::restoreGraphicsState_class();
    // SAFETY: a PNG takes no properties.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    };
    png.map(|data| data.to_vec()).ok_or_else(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(name: &str) -> StandaloneApp {
        StandaloneApp {
            origin: "https://a.example.com".into(),
            id: "app1".into(),
            slug: "todo".into(),
            name: name.into(),
        }
    }

    /// The system knows the application by these bytes.
    #[test]
    fn the_same_app_has_the_same_icon_file() {
        let once = icon(&app("待办"), None).unwrap();
        assert_eq!(once, icon(&app("待办"), None).unwrap());
        assert_ne!(once, icon(&app("Todo"), None).unwrap());
        let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&once)).unwrap();
        assert_eq!(image.representations().len(), 10);
        // An icon file is a picture itself.
        let pictured = icon(&app("Todo"), Some(&once)).unwrap();
        assert_ne!(pictured, once);
        assert!(icon(&app("Todo"), Some(b"<svg/>")).is_err());
    }
}
