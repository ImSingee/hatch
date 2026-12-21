//! JSON as RFC 8259 writes it, and nothing more, for bytes whose meaning
//! must not depend on the reader: no comments, other quotes, trailing
//! commas, byte order mark, invalid UTF-8, lone surrogate or more than 127
//! nested containers (`serde_json`'s limit, as NSH reads a package header),
//! and no object with a key twice, which readers resolve differently
//! (`serde_json` keeps the last copy, Darwin's `JSONSerialization` the
//! first). `scripts/grant.ts`, the Swift `StrictJSON` and the Kotlin
//! `StrictJson` read the same way
//! (`packages/hatch-platform-ui/grant-vectors.json`).

/// A JSON value as written. Numbers keep their text; object members keep
/// their order.
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

/// Why bytes were refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    NotJson,
    /// The path of a key's second copy (`capabilities.fs`,
    /// `capabilities.network.http[0].host`).
    Duplicate(String),
}

const MAX_DEPTH: usize = 127;

impl Json {
    /// Reads `bytes` whole.
    pub fn read(bytes: &[u8]) -> Result<Json, Refused> {
        let text = std::str::from_utf8(bytes).map_err(|_| Refused::NotJson)?;
        let mut reader = Reader {
            text: text.as_bytes(),
            at: 0,
            path: Vec::new(),
        };
        let value = reader.value(0)?;
        reader.whitespace();
        if reader.at != reader.text.len() {
            return Err(Refused::NotJson);
        }
        Ok(value)
    }

    /// The members of an object, `None` for anything else.
    pub fn members(&self) -> Option<&[(String, Json)]> {
        match self {
            Json::Object(members) => Some(members),
            _ => None,
        }
    }

    /// The value of `key` in an object.
    pub fn get(&self, key: &str) -> Option<&Json> {
        self.members()?
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, value)| value)
    }

    /// One spelling of the value: equal only for the same JSON written
    /// alike, members sorted by their keys' UTF-16 code units.
    pub fn canonical(&self) -> String {
        fn quoted(s: &str) -> String {
            format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
        }
        match self {
            Json::Null => "null".into(),
            Json::Bool(b) => b.to_string(),
            Json::Number(n) => n.clone(),
            Json::String(s) => quoted(s),
            Json::Array(items) => format!(
                "[{}]",
                items
                    .iter()
                    .map(Json::canonical)
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            Json::Object(members) => {
                let mut sorted: Vec<&(String, Json)> = members.iter().collect();
                sorted.sort_by(|a, b| utf16_order(&a.0, &b.0));
                format!(
                    "{{{}}}",
                    sorted
                        .iter()
                        .map(|(k, v)| format!("{}:{}", quoted(k), v.canonical()))
                        .collect::<Vec<_>>()
                        .join(",")
                )
            }
        }
    }
}

/// Orders strings by their UTF-16 code units, as JavaScript sorts them.
pub fn utf16_order(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    /// The path to the value being read, one segment per level (`.fs`,
    /// `[0]`), joined only to report a duplicate key.
    path: Vec<String>,
}

impl Reader<'_> {
    fn next(&self) -> Option<u8> {
        self.text.get(self.at).copied()
    }

    fn whitespace(&mut self) {
        while matches!(self.next(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn expect(&mut self, literal: &str) -> Result<(), Refused> {
        for byte in literal.bytes() {
            if self.next() != Some(byte) {
                return Err(Refused::NotJson);
            }
            self.at += 1;
        }
        Ok(())
    }

    fn hex4(&mut self) -> Result<u32, Refused> {
        let mut unit = 0;
        for _ in 0..4 {
            let digit = self
                .next()
                .and_then(|c| (c as char).to_digit(16))
                .ok_or(Refused::NotJson)?;
            unit = unit << 4 | digit;
            self.at += 1;
        }
        Ok(unit)
    }

    fn string(&mut self) -> Result<String, Refused> {
        self.expect("\"")?;
        let mut out = String::new();
        loop {
            let start = self.at;
            // Plain text up to a quote, a backslash or a control character.
            while let Some(c) = self.next() {
                if c == b'"' || c == b'\\' || c < 0x20 {
                    break;
                }
                self.at += 1;
            }
            // The input is UTF-8 and the stops are ASCII, so this is whole.
            out.push_str(std::str::from_utf8(&self.text[start..self.at]).expect("UTF-8"));
            match self.next() {
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.at += 1;
                    let escape = self.next().ok_or(Refused::NotJson)?;
                    self.at += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let mut unit = self.hex4()?;
                            if (0xDC00..=0xDFFF).contains(&unit) {
                                return Err(Refused::NotJson);
                            }
                            if (0xD800..=0xDBFF).contains(&unit) {
                                self.expect("\\u")?;
                                let low = self.hex4()?;
                                if !(0xDC00..=0xDFFF).contains(&low) {
                                    return Err(Refused::NotJson);
                                }
                                unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                            }
                            out.push(char::from_u32(unit).ok_or(Refused::NotJson)?);
                        }
                        _ => return Err(Refused::NotJson),
                    }
                }
                _ => return Err(Refused::NotJson),
            }
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.at;
        while matches!(self.next(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
        self.at - start
    }

    fn number(&mut self) -> Result<Json, Refused> {
        let start = self.at;
        if self.next() == Some(b'-') {
            self.at += 1;
        }
        match self.next() {
            Some(b'0') => self.at += 1,
            Some(b'1'..=b'9') => {
                self.digits();
            }
            _ => return Err(Refused::NotJson),
        }
        if self.next() == Some(b'.') {
            self.at += 1;
            if self.digits() == 0 {
                return Err(Refused::NotJson);
            }
        }
        if matches!(self.next(), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.next(), Some(b'+' | b'-')) {
                self.at += 1;
            }
            if self.digits() == 0 {
                return Err(Refused::NotJson);
            }
        }
        let written = std::str::from_utf8(&self.text[start..self.at]).expect("ASCII");
        Ok(Json::Number(written.to_owned()))
    }

    fn duplicate(&self, key: &str) -> Refused {
        // A key at the top is written bare; one in an array after its index.
        let joined = format!("{}.{key}", self.path.concat());
        Refused::Duplicate(joined.strip_prefix('.').unwrap_or(&joined).to_owned())
    }

    fn value(&mut self, depth: usize) -> Result<Json, Refused> {
        self.whitespace();
        match self.next().ok_or(Refused::NotJson)? {
            b'[' => {
                if depth >= MAX_DEPTH {
                    return Err(Refused::NotJson);
                }
                self.at += 1;
                self.whitespace();
                let mut items = Vec::new();
                if self.next() == Some(b']') {
                    self.at += 1;
                    return Ok(Json::Array(items));
                }
                loop {
                    self.path.push(format!("[{}]", items.len()));
                    items.push(self.value(depth + 1)?);
                    self.path.pop();
                    self.whitespace();
                    if self.next() == Some(b']') {
                        self.at += 1;
                        return Ok(Json::Array(items));
                    }
                    self.expect(",")?;
                }
            }
            b'{' => {
                if depth >= MAX_DEPTH {
                    return Err(Refused::NotJson);
                }
                self.at += 1;
                self.whitespace();
                let mut members: Vec<(String, Json)> = Vec::new();
                let mut seen = std::collections::HashSet::new();
                if self.next() == Some(b'}') {
                    self.at += 1;
                    return Ok(Json::Object(members));
                }
                loop {
                    self.whitespace();
                    let key = self.string()?;
                    if !seen.insert(key.clone()) {
                        return Err(self.duplicate(&key));
                    }
                    self.whitespace();
                    self.expect(":")?;
                    self.path.push(format!(".{key}"));
                    let value = self.value(depth + 1)?;
                    self.path.pop();
                    members.push((key, value));
                    self.whitespace();
                    if self.next() == Some(b'}') {
                        self.at += 1;
                        return Ok(Json::Object(members));
                    }
                    self.expect(",")?;
                }
            }
            b'"' => Ok(Json::String(self.string()?)),
            b't' => self.expect("true").map(|()| Json::Bool(true)),
            b'f' => self.expect("false").map(|()| Json::Bool(false)),
            b'n' => self.expect("null").map(|()| Json::Null),
            _ => self.number(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_plain_json_and_refuses_the_rest() {
        let read = |text: &str| Json::read(text.as_bytes());
        assert_eq!(
            read(r#" {"a":[1,-0.5e+3,"\u00e9\ud83d\ude00",true,null]} "#),
            Ok(Json::Object(vec![(
                "a".into(),
                Json::Array(vec![
                    Json::Number("1".into()),
                    Json::Number("-0.5e+3".into()),
                    Json::String("é😀".into()),
                    Json::Bool(true),
                    Json::Null,
                ])
            )]))
        );
        for text in [
            "\u{feff}{}",
            "{\"a\":1,}",
            "[1 2]",
            "{'a':1}",
            "// x\n{}",
            "\"\\ud800\"",
            "\"\\udc00\"",
            "01",
            "1.",
            "\"a\nb\"",
            "{} {}",
            "",
        ] {
            assert_eq!(read(text), Err(Refused::NotJson), "{text:?}");
        }
        assert_eq!(Json::read(b"\"\xff\""), Err(Refused::NotJson));
        let deep = |n: usize| format!("{}{}", "[".repeat(n), "]".repeat(n));
        assert!(read(&deep(127)).is_ok());
        assert_eq!(read(&deep(128)), Err(Refused::NotJson));
    }

    #[test]
    fn a_key_twice_is_refused_at_its_path() {
        let read = |text: &str| Json::read(text.as_bytes());
        assert_eq!(
            read(r#"{"a":1,"a":2}"#),
            Err(Refused::Duplicate("a".into()))
        );
        assert_eq!(
            read(r#"{"c":{"n":{"http":[{"host":"x","h\u006fst":"y"}]}}}"#),
            Err(Refused::Duplicate("c.n.http[0].host".into()))
        );
        // Compared by scalar values, not by canonical equivalence.
        assert!(read("{\"\u{e9}\":1,\"e\u{301}\":2}").is_ok());
    }
}
