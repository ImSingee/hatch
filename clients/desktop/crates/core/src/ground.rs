//! The colour the window is drawn on. The platform UI paints its window in
//! the theme's `background`; the title bar around it, which the system
//! draws, takes the same colour and goes dark or light with it, whatever the
//! system is set to.

use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ground {
    /// Red, green and blue.
    pub color: [u8; 3],
    /// Whether what the system draws on it is light.
    pub dark: bool,
}

/// The built-in theme's: the picker's, and an instance's whose theme was not
/// read.
impl Default for Ground {
    fn default() -> Self {
        Self {
            color: [0xED, 0xEB, 0xE6],
            dark: false,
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
            .map_or_else(Self::default, |color| Self {
                color,
                dark: is_dark(color),
            })
    }

    /// The ground of an answer of `/api/theme/native`, which says whether
    /// its theme is a dark one.
    pub fn of_answer(answer: &Value) -> Self {
        let ground = Self::of(&answer["theme"]);
        Self {
            dark: match answer["appearance"].as_str() {
                Some("dark") => true,
                Some("light") => false,
                _ => ground.dark,
            },
            ..ground
        }
    }

    /// The same for one of its widgets, which lies on a card.
    pub fn of_card(answer: &Value) -> Self {
        let ground = Self::of_answer(answer);
        let card = answer["theme"]["cssVars"]["light"]["card"].as_str();
        Self {
            color: card.and_then(hex).unwrap_or(ground.color),
            ..ground
        }
    }
}

/// Whether text on `color` is light: its WCAG luminance is below mid grey's.
fn is_dark(color: [u8; 3]) -> bool {
        let linear = |channel: u8| {
            let value = f64::from(channel) / 255.0;
            if value <= 0.03928 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        };
        let [r, g, b] = color.map(linear);
        0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18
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
        assert!(of(json!("#1a2B3c")).dark);
        assert!(!of(json!("#F6F5F1")).dark);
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
