//! Where a file of an App may go and come from: the App's own webhook, and
//! nowhere else, as the session's token goes with it. The rules are those of
//! `docs/media.md` ("Where the token goes") for an upload, and
//! `clients/phone-core/fixtures/media/addresses.json` holds every client to them.

use url::Url;

/// The longest link an App may have opened, in bytes.
const MAX_LINK: usize = 8192;

/// The address of `path` in the webhook of App `app_id` on `origin`.
pub fn webhook(origin: &str, app_id: &str, path: &str) -> Option<Url> {
    let clean = |path: &str| is_clean(path.split('?').next().unwrap_or_default());
    if !is_strict(path) || !clean(path) {
        return None;
    }
    let base = format!("/api/app/{app_id}/hook");
    let url = Url::parse(&format!("{origin}{base}{path}")).ok()?;
    // And once more as the request will have it.
    let within = url.path().strip_prefix(&base)?;
    (url.origin().ascii_serialization() == origin
        && url.username().is_empty()
        && url.password().is_none()
        && clean(within))
    .then_some(url)
}

/// Whether an App may have the system open `url`: `http(s)` with a host and
/// no name or password before it, `mailto` and `tel`.
/// `clients/phone-core/fixtures/device/links.json` holds every client to it.
pub fn is_link(url: &str) -> bool {
    if url.len() > MAX_LINK || !url.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else {
        return false;
    };
    match scheme.to_ascii_lowercase().as_str() {
        "mailto" | "tel" => !rest.is_empty(),
        "http" | "https" => rest.strip_prefix("//").is_some_and(|rest| {
            let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
            !host.is_empty() && !host.contains(['@', '\\']) && Url::parse(url).is_ok()
        }),
        _ => false,
    }
}

/// Printable ASCII without the signs an address may not hold as they are,
/// every `%` an escape and none of a control character: what no URL parser
/// reads its own way.
fn is_strict(text: &str) -> bool {
    text.bytes()
        .all(|b| (0x21..=0x7e).contains(&b) && !b"\"<>\\^`{|}#".contains(&b))
        && text
            .split('%')
            .skip(1)
            .all(|rest| escape(rest.as_bytes()).is_some_and(|value| value >= 0x20 && value != 0x7f))
}

/// The byte two hexadecimal digits at the start of `text` stand for.
fn escape(text: &[u8]) -> Option<u8> {
    let digit = |at: usize| char::from(*text.get(at)?).to_digit(16);
    Some((digit(0)? << 4 | digit(1)?) as u8)
}

/// Decodes every escape once; a `%` that begins none stays.
fn decoded(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((first, after)) = rest.split_first() {
        match escape(after).filter(|_| *first == b'%') {
            Some(value) => {
                out.push(value);
                rest = &after[2..];
            }
            None => {
                out.push(*first);
                rest = after;
            }
        }
    }
    out
}

/// A path that begins with `/` and whose segments stay what they are however
/// often they are decoded: none is `.` or `..`, holds a slash, is not UTF-8
/// or is empty, but for the last.
fn is_clean(path: &str) -> bool {
    let Some(path) = path.strip_prefix('/') else {
        return false;
    };
    let last = path.split('/').count() - 1;
    path.split('/').enumerate().all(|(index, segment)| {
        if segment.is_empty() {
            return index == last;
        }
        let mut bytes = segment.as_bytes().to_vec();
        loop {
            // Bytes that are no text are read in more than one way.
            let Ok(text) = std::str::from_utf8(&bytes) else {
                return false;
            };
            if text == "." || text == ".." || text.contains(['/', '\\']) {
                return false;
            }
            let next = decoded(&bytes);
            if next.len() == bytes.len() {
                return true;
            }
            bytes = next;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn files_go_to_the_apps_own_webhook_only() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../../clients/phone-core/fixtures/media/addresses.json"
        ))
        .unwrap();
        let cases = fixture["addresses"].as_array().unwrap();
        let uploads: Vec<&Value> = cases
            .iter()
            .filter(|case| {
                let uses = case["use"].as_array().unwrap();
                uses.iter().any(|name| name == "upload")
            })
            .collect();
        assert!(uploads.len() > 40);
        for case in uploads {
            let origin = case["instance"].as_str().unwrap_or("https://hatch.example");
            let url = webhook(origin, "podcasts", case["value"].as_str().unwrap());
            assert_eq!(url.is_some(), case["expected"] == "token", "{case}");
        }
    }

    #[test]
    fn web_mail_and_phone_links_open_only() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../../clients/phone-core/fixtures/device/links.json"
        ))
        .unwrap();
        for (key, opens) in [("opens", true), ("refused", false)] {
            for url in fixture[key].as_array().unwrap() {
                assert_eq!(is_link(url.as_str().unwrap()), opens, "{url}");
            }
        }
        let long = |length: usize| format!("https://a.example/{}", "x".repeat(length - 18));
        assert!(is_link(&long(MAX_LINK)));
        assert!(!is_link(&long(MAX_LINK + 1)));
    }
}
