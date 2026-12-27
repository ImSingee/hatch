//! The languages the host speaks itself, those of the platform UI.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tongue {
    English,
    Chinese,
}

impl Tongue {
    /// The one of a language tag, if it is one of them.
    pub fn of(tag: &str) -> Option<Self> {
        let mut parts = tag.split(['-', '_']);
        match parts.next()?.to_ascii_lowercase().as_str() {
            "en" => Some(Self::English),
            // The UI has simplified Chinese alone.
            "zh" if !parts.any(|part| ["Hant", "TW", "HK", "MO"].contains(&part)) => {
                Some(Self::Chinese)
            }
            _ => None,
        }
    }

    /// The first of the device's `languages` that is one of them.
    pub fn of_device(languages: &[String]) -> Self {
        let mut spoken = languages.iter().filter_map(|tag| Self::of(tag));
        spoken.next().unwrap_or(Self::English)
    }
}
