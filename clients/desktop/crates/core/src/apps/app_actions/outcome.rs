//! What came of a run (`docs/app-actions.md`, "The answer"), and the words the
//! user reads for it, those of the iOS client in the device's language.

use super::Kind;
use crate::tongue::Tongue;
use serde_json::Value;

/// Of what an App says and of its error, in code points.
const MAX_SAY: usize = 300;
const MAX_VALUE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Done {
    /// Shown and spoken; `None`: nothing.
    pub say: Option<String>,
    /// The result of the shortcut's step.
    pub value: String,
}

/// Why a run failed, as the user hears of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// The App's own words.
    Said(String),
    CouldNot,
    TooMuch,
    /// The App is open since before it got the action.
    Reopen,
    /// No answer in time.
    TooLong,
    /// Its grant was revoked, or the App archived or deleted, or it has no
    /// such action any more.
    Gone,
    /// The App to open is gone, or has nothing to show.
    NoApp,
    /// Nobody is signed in to the action's instance.
    SignedOut,
    /// The session there ended.
    Expired,
    /// The instance does not answer.
    Unreachable,
    /// The system gives the session out only with the user's word, which a
    /// Hatch that shows nothing cannot ask for.
    Locked,
}

fn cut(text: &str) -> String {
    text.chars().take(MAX_SAY).collect()
}

/// Reads an App's answer; `open` when the App the user has open gave it.
pub fn read(answer: &Value, open: bool) -> Result<Done, Failure> {
    let text = |at: &str| answer.pointer(at).and_then(Value::as_str);
    if answer["ok"] != true {
        return Err(match text("/error/code") {
            Some("failed") => {
                let message = cut(text("/error/message").unwrap_or_default());
                if message.trim().is_empty() {
                    Failure::CouldNot
                } else {
                    Failure::Said(message)
                }
            }
            Some("value_too_large") => Failure::TooMuch,
            Some("unknown_action") if open => Failure::Reopen,
            _ => Failure::CouldNot,
        });
    }
    let say = text("/say").map(cut);
    let value = text("/value").or(say.as_deref()).unwrap_or_default();
    if value.len() > MAX_VALUE_BYTES {
        return Err(Failure::TooMuch);
    }
    let value = value.to_owned();
    Ok(Done { say, value })
}

/// What the words name.
#[derive(Debug, Clone, Copy)]
pub struct Named<'a> {
    /// The App, where this device knows its name.
    pub app: Option<&'a str>,
    /// Its instance.
    pub host: &'a str,
    /// This application.
    pub hatch: &'a str,
}

impl Failure {
    pub fn words(&self, tongue: Tongue, named: Named<'_>) -> String {
        let Named { host, hatch, .. } = named;
        let app = named.app.unwrap_or(host);
        match tongue {
            Tongue::English => match self {
                Self::Said(words) => words.clone(),
                Self::CouldNot => format!("{app} could not do this."),
                Self::TooMuch => format!("{app} returned too much."),
                Self::Reopen => format!("Reopen {app} to use this action."),
                Self::TooLong => format!("{app} took too long."),
                Self::Gone => format!("{app} no longer offers this action."),
                Self::NoApp => format!("{app} cannot be opened any more."),
                Self::SignedOut => format!("Sign in to {host} in {hatch}."),
                Self::Expired => format!("Open {hatch} and sign in again."),
                Self::Unreachable => format!("{hatch} cannot be reached."),
                Self::Locked => format!("Open {hatch} once, then try again."),
            },
            Tongue::Chinese => match self {
                Self::Said(words) => words.clone(),
                Self::CouldNot => format!("“{app}”未能完成此操作。"),
                Self::TooMuch => format!("“{app}”返回的内容过多。"),
                Self::Reopen => format!("请重新打开“{app}”，再使用此操作。"),
                Self::TooLong => format!("“{app}”用时过长。"),
                Self::Gone => format!("“{app}”不再提供此操作。"),
                Self::NoApp => format!("“{app}”已无法打开。"),
                Self::SignedOut => format!("请在 {hatch} 中登录 {host}。"),
                Self::Expired => format!("请打开 {hatch} 重新登录。"),
                Self::Unreachable => format!("无法连接 {hatch}。"),
                Self::Locked => format!("请先打开一次 {hatch}，然后重试。"),
            },
        }
    }
}

/// What a run of `action` ends with, `say` being the App's words. The system
/// shows an empty box for no words at all, so an App that says nothing gets
/// some.
pub fn dialog(say: Option<&str>, action: &str, unused: &[Kind], tongue: Tongue) -> String {
    let done = match tongue {
        Tongue::English => format!("“{action}” is done."),
        Tongue::Chinese => format!("“{action}”已完成。"),
    };
    let said = say.filter(|it| !it.trim().is_empty());
    let mut all = vec![said.map_or(done, str::to_owned)];
    all.extend(unused.iter().map(|kind| match tongue {
        Tongue::English => {
            let field = match kind {
                Kind::Text => "Text",
                Kind::Number => "Number",
                Kind::Date => "Date",
                Kind::Choice => "Choice",
            };
            format!("{action} does not use {field}.")
        }
        Tongue::Chinese => {
            let field = match kind {
                Kind::Text => "文本",
                Kind::Number => "数字",
                Kind::Date => "日期",
                Kind::Choice => "选项",
            };
            format!("“{action}”用不到{field}。")
        }
    }));
    all.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ANSWERS: &str =
        include_str!("../../../../../../../mobile/native/fixtures/app-actions/answers.json");

    /// `{ "repeat": { of, times } }` stands for that text, repeated.
    fn whole(value: &Value) -> Value {
        if let Some(repeat) = value.get("repeat") {
            let times = repeat["times"].as_u64().unwrap() as usize;
            return repeat["of"].as_str().unwrap().repeat(times).into();
        }
        match value {
            Value::Object(map) => {
                Value::Object(map.iter().map(|(k, v)| (k.clone(), whole(v))).collect())
            }
            other => other.clone(),
        }
    }

    #[test]
    fn the_shared_cases_read_an_answer() {
        let fixture: Value = serde_json::from_str(ANSWERS).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 20);
        let named = Named {
            app: Some("Garden"),
            host: "hatch.example.test",
            hatch: "Hatch",
        };
        for case in cases {
            let answer = whole(&case["done"]);
            let came = match read(&answer, case["open"] == true) {
                Ok(done) => json!({ "say": done.say, "value": done.value }),
                Err(why) => json!({ "error": why.words(Tongue::English, named) }),
            };
            assert_eq!(came, whole(&case["expected"]), "{}", case["name"]);
        }
    }

    #[test]
    fn a_run_ends_with_words() {
        let done = |say, unused: &[Kind]| dialog(say, "Log water", unused, Tongue::English);
        assert_eq!(done(Some("500 ml today."), &[]), "500 ml today.");
        assert_eq!(done(None, &[]), "“Log water” is done.");
        assert_eq!(
            done(Some(" \n"), &[Kind::Text, Kind::Date]),
            "“Log water” is done. Log water does not use Text. Log water does not use Date."
        );
    }
}
