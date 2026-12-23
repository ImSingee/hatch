//! The colour the window is drawn on. The platform UI paints its window in
//! the theme's `background`; the title bar around it, which the system
//! draws, takes the same colour and goes dark or light with it, whatever the
//! system is set to.

use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ground {
    /// Red, green and blue.
    pub color: [u8; 3],
}

/// The built-in theme's: the picker's, and an instance's whose theme was not
/// read.
impl Default for Ground {
    fn default() -> Self {
        Self {
            color: [0xED, 0xEB, 0xE6],
        }
    }
}

impl Ground {
    /// The ground of a theme as an instance answers it; the built-in one's
    /// for a colour that is not `#RRGGBB`.
    pub fn of(theme: &Value) -> Self {
        theme["cssVars"]["light"]["background"]
            .as_str()
            .and_then(hex)
            .map_or_else(Self::default, |color| Self { color })
    }

    /// Whether text on it is light: its WCAG luminance is below mid grey's.
    pub fn is_dark(self) -> bool {
        let linear = |channel: u8| {
            let value = f64::from(channel) / 255.0;
            if value <= 0.03928 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        };
        let [r, g, b] = self.color.map(linear);
        0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18
    }
}

fn hex(text: &str) -> Option<[u8; 3]> {
    let digits = text.strip_prefix('#').filter(|d| d.len() == 6)?;
    if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let [_, r, g, b] = u32::from_str_radix(digits, 16).ok()?.to_be_bytes();
    Some([r, g, b])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_window_is_drawn_on_the_themes_background() {
        let of = |background: Value| {
            Ground::of(&json!({ "cssVars": { "light": { "background": background } } }))
        };
        assert_eq!(of(json!("#1a2B3c")).color, [0x1a, 0x2b, 0x3c]);
        assert!(of(json!("#1a2B3c")).is_dark());
        assert!(!of(json!("#F6F5F1")).is_dark());
        for other in [json!("rgba(0, 0, 0, 0.5)"), json!("#+12345"), Value::Null] {
            assert_eq!(of(other), Ground::default());
        }
        // The theme `@hatch/ui` draws without an instance's.
        let built_in: Value = serde_json::from_str(include_str!(
            "../../../../../sdk-internal/ui/src/theme.json"
        ))
        .unwrap();
        assert_eq!(built_in["cssVars"]["light"]["background"], "#EDEBE6");
        assert_eq!(Ground::of(&built_in), Ground::default());
    }
}
