//! A web App's view: signed in with a handoff of its own and kept on the
//! App's page. A port of the iOS host's `WebSurface` (itself the Mobile
//! app's `surface-navigation.ts`).

use crate::links;
use std::cell::{Cell, RefCell};
use url::Url;

pub const CONSUME_PATH: &str = "/api/auth/handoffs/consume";
pub const COMPLETION_PATH: &str = "/api/auth/handoffs/complete";
const HANDOFF_PREFIX: &str = "/api/auth/handoffs/";
/// Schemes a document resolves itself (`DOCUMENT_URL_SCHEMES` in
/// `packages/hatch-platform-api/deep-link.ts`).
const DOCUMENT_SCHEMES: [&str; 5] = ["about", "blob", "data", "file", "javascript"];

/// A sign-in handoff for one web view (`AuthService.CreateHandoff`): the
/// view POSTs `ticket` to `consume_url` and is signed in once the exact
/// `completion_url` loads. Both are fixed endpoints of the instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebHandoff {
    pub consume_url: String,
    pub completion_url: String,
    pub ticket: String,
}

impl WebHandoff {
    /// `None` unless both addresses are exactly the instance's endpoints
    /// and the ticket is plain. (The instance checks its expiry.)
    pub fn read(origin: &str, answer: &serde_json::Value) -> Option<Self> {
        let text = |key: &str| answer.get(key).and_then(serde_json::Value::as_str);
        let (url, ticket, completion) = (text("url")?, text("ticket")?, text("completionUrl")?);
        let plain = (20..=512).contains(&ticket.len())
            && ticket
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        (url == format!("{origin}{CONSUME_PATH}")
            && completion == format!("{origin}{COMPLETION_PATH}")
            && plain)
            .then(|| Self {
                consume_url: url.to_owned(),
                completion_url: completion.to_owned(),
                ticket: ticket.to_owned(),
            })
    }

    /// The body of the POST: the ticket in a form, never in an address.
    pub fn body(&self) -> String {
        format!("ticket={}", self.ticket)
    }
}

/// The path a web App's view shows (a trailing slash covers everything
/// below), and the address of its page at `route` (its fragment without
/// the `#` that starts it), with the platform the App's web player passes
/// on. `None` for a slug that is not a plain one.
pub fn app_page(origin: &str, slug: &str, route: &str, platform: &str) -> Option<(String, String)> {
    if !super::is_app_id(slug) {
        return None;
    }
    let target = format!("/app/{slug}/embed/");
    let fragment = if route.is_empty() {
        String::new()
    } else {
        format!("#{route}")
    };
    let address = format!("{origin}{target}?platform={platform}{fragment}");
    Some((target, address))
}

/// What the view does with a navigation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Load,
    Block,
    /// The view saves it as a file.
    Download,
    /// The view's browser session ended (the page went to sign-in).
    Expired,
    /// Only this address goes to the system, which opens the browser or the
    /// app that owns its scheme.
    External(String),
    /// A `hatch:` link to a page the app has a screen for: the app opens it.
    Link(String),
}

/// What the view does with the answer to a load it allowed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Loaded {
    Show,
    /// As a download, which tells the user when the instance refused it.
    Save,
    Drop,
}

/// What started a navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationType {
    Click,
    FormSubmit,
    BackForward,
    Reload,
    FormResubmit,
    Other,
}

/// What WebKit's error for a load of the view's page says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadError {
    /// A newer load replaced it: no failure.
    Replaced,
    /// The view's own policy refused where the load was sent on to, or its
    /// answer: nothing else loads in its place, and a page that was still
    /// loading does not finish. A page that asks to go straight to a refused
    /// place stays and goes on, and WebKit reports no error for it.
    Refused,
    Failed,
}

impl LoadError {
    pub fn of(domain: &str, code: i64) -> Self {
        match (domain, code) {
            ("NSURLErrorDomain", -999) => Self::Replaced,
            ("WebKitErrorDomain", 102) => Self::Refused,
            _ => Self::Failed,
        }
    }
}

#[derive(Debug, Clone)]
pub struct WebSurface {
    pub origin: String,
    pub target: String,
    pub ticket: String,
    pub completion_url: String,
    /// The exact completion page loaded: the session cookie is stored.
    pub signed_in: bool,
    /// The App's page finished loading.
    pub ready: bool,
}

impl WebSurface {
    pub fn new(origin: &str, target: &str, handoff: &WebHandoff) -> Self {
        Self {
            origin: origin.to_owned(),
            target: target.to_owned(),
            ticket: handoff.ticket.clone(),
            completion_url: handoff.completion_url.clone(),
            signed_in: false,
            ready: false,
        }
    }

    /// A load inside the view: `top_frame` false for a subframe; `kind`
    /// what started it.
    pub fn decide_load(&self, value: &str, top_frame: bool, kind: NavigationType) -> Decision {
        if value == "about:blank" {
            return if !top_frame || !self.signed_in {
                Decision::Load
            } else {
                Decision::Block
            };
        }
        // Widgets mount in sandboxed srcdoc frames; an opaque document
        // never replaces the signed-in page.
        if value == "about:srcdoc" {
            return if top_frame {
                Decision::Block
            } else {
                Decision::Load
            };
        }
        let own = self.own_path(value);
        if !top_frame {
            if own.is_some() {
                return Decision::Load;
            }
            // A link followed inside an embedded frame leaves the app;
            // frames that load on their own stay blocked.
            return if kind == NavigationType::Click {
                self.leave(value)
            } else {
                Decision::Block
            };
        }
        if !self.signed_in {
            let allowed = own.as_deref() == Some(CONSUME_PATH)
                || (own.is_some() && value == self.completion_url);
            return if allowed {
                Decision::Load
            } else {
                Decision::Block
            };
        }
        // Followed links leave the view. Script navigation counts only
        // once the page is showing, so a page cannot send the person away
        // while it loads.
        let followed =
            kind == NavigationType::Click || (kind == NavigationType::Other && self.ready);
        match own {
            Some(own) if self.in_target(&own) => Decision::Load,
            // It may be a file: its answer says so (`answer`), and never
            // takes the page's place.
            Some(own) if self.ready && serves_files(&own) => Decision::Load,
            Some(own) if own == "/login" => Decision::Expired,
            Some(_) => Decision::Block,
            None if followed => self.leave(value),
            None => Decision::Block,
        }
    }

    /// A download the page starts (`<a download>`): a file its page made
    /// (`blob:`, `data:`), or one of the instance's, whichever frame asks.
    /// A link elsewhere leaves the app as any other: the browser downloads
    /// it. Nothing downloads before the App's page showed.
    pub fn decide_download(&self, value: &str) -> Decision {
        if !self.ready {
            return Decision::Block;
        }
        let url = value.strip_prefix("blob:").unwrap_or(value);
        match self.own_path(url) {
            // A hidden escape names no page.
            Some(own) if own.is_empty() || is_handoff(&own) => Decision::Block,
            Some(_) => Decision::Download,
            // A sandboxed frame's own files have no origin.
            None if value.starts_with("data:") || value.starts_with("blob:null/") => {
                Decision::Download
            }
            None => self.leave(value),
        }
    }

    /// What becomes of the answer `value` gave to a load the view allowed:
    /// one the instance calls a file (`attachment`), or that the view cannot
    /// show (`shows`), is saved. The App's page gives way to nothing else.
    pub fn answer(
        &self,
        value: &str,
        top_frame: bool,
        status: i64,
        attachment: bool,
        shows: bool,
    ) -> Loaded {
        if !self.ready {
            return Loaded::Show;
        }
        let file = attachment || !shows;
        let stays = top_frame
            && self
                .own_path(value)
                .is_some_and(|own| !self.in_target(&own));
        match (stays, status) {
            (true, 204 | 205) => Loaded::Drop,
            (true, 400..) => Loaded::Save,
            (true, _) if !file => Loaded::Drop,
            (false, 400..) => Loaded::Show,
            _ if file => Loaded::Save,
            _ => Loaded::Show,
        }
    }

    /// Why an answer to a load ends the opening of the App: the instance
    /// refused the sign-in or the App's page (its error page is not the
    /// App). `status` is 0 when the answer has none.
    pub fn refused(&self, top_frame: bool, status: i64) -> Option<String> {
        (top_frame && status >= 400).then(|| {
            if self.signed_in {
                format!("The instance answered {status}.")
            } else {
                "The view could not sign in.".into()
            }
        })
    }

    /// A new window (`target="_blank"`, `window.open` on a click) always
    /// opens outside the app, even the App's own pages.
    pub fn decide_new_window(&self, value: &str) -> Decision {
        self.leave(value)
    }

    /// The view landed on `value` without a load request (the page's own
    /// routing): whether it is still the App's page, and the sign-in page
    /// when its session ended.
    pub fn decide_landed(&self, value: &str) -> Decision {
        let Some(own) = self.own_path(value) else {
            return Decision::Load;
        };
        if !self.signed_in || value == self.completion_url || self.in_target(&own) {
            return Decision::Load;
        }
        if own == "/login" {
            Decision::Expired
        } else {
            Decision::Block
        }
    }

    fn in_target(&self, path: &str) -> bool {
        path == self.target || (self.target.ends_with('/') && path.starts_with(&self.target))
    }

    /// The path of `value` when it is on this instance and carries no
    /// credentials, as the instance resolves it (ASCII escapes decoded, dot
    /// segments resolved; a trailing slash kept). A path that still hides
    /// an escape is "", which is no page.
    pub fn own_path(&self, value: &str) -> Option<String> {
        let url = Url::parse(value).ok()?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.origin().ascii_serialization() != self.origin
        {
            return None;
        }
        let raw = url.path();
        Some(match decode_ascii(raw) {
            Some(decoded) => {
                let mut path = normalize_path(&decoded);
                if path != "/" && (decoded.ends_with('/') || decoded.ends_with('\\')) {
                    path.push('/');
                }
                path
            }
            None => String::new(),
        })
    }

    /// Whether a frame showing `value` may put up the page's own dialogs
    /// (`alert`, `confirm`, `prompt`): the view's page, on this instance.
    pub fn may_ask(&self, value: &str, top_frame: bool) -> bool {
        top_frame && self.own_path(value).is_some()
    }

    fn leave(&self, value: &str) -> Decision {
        if !self.signed_in {
            return Decision::Block;
        }
        match self.external_url(value) {
            // A page the app has no screen for stays closed: the system's
            // browser may have no session there.
            Some(url) if links::is_link(&url) => {
                match links::parse(value).is_some_and(|link| links::has_screen(&link.path)) {
                    true => Decision::Link(value.to_owned()),
                    false => Decision::Block,
                }
            }
            Some(url) => Decision::External(url),
            None => Decision::Block,
        }
    }

    /// The only thing that leaves the app is an address for the system to
    /// open. It never carries the handoff ticket, however encoded; a web
    /// address also carries no credentials and is never a handoff page of
    /// the instance's machine, on either web scheme and any port.
    pub fn external_url(&self, value: &str) -> Option<String> {
        let url = Url::parse(value).ok()?;
        let scheme = url.scheme();
        if DOCUMENT_SCHEMES.contains(&scheme) {
            return None;
        }
        let web = matches!(scheme, "http" | "https");
        if web && (!url.username().is_empty() || url.password().is_some()) {
            return None;
        }
        let text = decode_ascii(value)?;
        if web
            && let (Some(host), Some(instance)) = (url.host_str(), Url::parse(&self.origin).ok())
            && same_machine(host, instance.host_str().unwrap_or_default())
        {
            let path = decode_ascii(url.path())?;
            if is_handoff(&path) {
                return None;
            }
        }
        if !self.ticket.is_empty() && text.contains(&self.ticket) {
            return None;
        }
        Some(url.to_string())
    }
}

/// Whether an App serves files under a decoded path: its backend's routes,
/// and its archive.
fn serves_files(path: &str) -> bool {
    path.starts_with("/api/app/")
}

/// Whether a decoded path is a sign-in handoff's.
fn is_handoff(path: &str) -> bool {
    let normalized = normalize_path(path).to_ascii_lowercase();
    normalized == HANDOFF_PREFIX.trim_end_matches('/') || normalized.starts_with(HANDOFF_PREFIX)
}

/// Whether two hosts, as the URL standard writes them, name one machine:
/// trailing dots aside, and an IPv4-mapped IPv6 address as its IPv4 one.
fn same_machine(a: &str, b: &str) -> bool {
    fn identity(host: &str) -> String {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']'))
            && let Ok(std::net::IpAddr::V6(v6)) = inner.parse::<std::net::IpAddr>()
            && let Some(v4) = v6.to_ipv4_mapped()
        {
            return v4.to_string();
        }
        host
    }
    identity(a) == identity(b)
}

/// `value` with ASCII escapes decoded, four levels deep; `None` when one is
/// still left (it hides something).
pub(crate) fn decode_ascii(value: &str) -> Option<String> {
    let mut text = value.to_owned();
    for _ in 0..4 {
        let decoded = decode_once(&text);
        if decoded == text {
            return Some(text);
        }
        text = decoded;
    }
    (!has_ascii_escape(&text)).then_some(text)
}

fn hex(byte: u8) -> Option<u8> {
    (byte as char).to_digit(16).map(|d| d as u8)
}

fn ascii_escape_at(bytes: &[u8], at: usize) -> Option<u8> {
    if bytes.get(at) != Some(&b'%') {
        return None;
    }
    let high = hex(*bytes.get(at + 1)?)?;
    let low = hex(*bytes.get(at + 2)?)?;
    (high < 8).then_some(high * 16 + low)
}

fn decode_once(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        match ascii_escape_at(bytes, at) {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

fn has_ascii_escape(text: &str) -> bool {
    let bytes = text.as_bytes();
    (0..bytes.len()).any(|at| ascii_escape_at(bytes, at).is_some())
}

/// A decoded path as a web address resolves it: backslashes as slashes,
/// dot segments resolved, and empty segments dropped (the instance's
/// routes match them).
fn normalize_path(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    let mut segments: Vec<&str> = Vec::new();
    for segment in replaced.split('/').filter(|s| !s.is_empty()) {
        match segment {
            "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    format!("/{}", segments.join("/"))
}

/// Whether a `content-disposition` header has the answer saved.
pub fn is_attachment(header: &str) -> bool {
    header
        .split(';')
        .next()
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("attachment"))
}

/// How much of a page's dialog text shows.
const DIALOG_TEXT: usize = 2000;

/// The start of `text` that a page's dialog shows.
pub fn dialog_text(text: &str) -> &str {
    match text.char_indices().nth(DIALOG_TEXT) {
        Some((end, _)) => &text[..end],
        None => text,
    }
}

/// What the page waits on: `true` when the user agreed (OK, Open).
pub type Answer = Box<dyn FnOnce(bool)>;
/// Takes a question off the screen.
pub type Close = Box<dyn FnOnce()>;

/// The question a web App's page waits on (a dialog, the file panel): one
/// at a time, and each answered exactly once, as WebKit requires. Used on
/// the platform's UI thread.
#[derive(Default)]
pub struct Question {
    stopped: Cell<bool>,
    /// The answer waited for, and what takes the question off the screen.
    asked: RefCell<Option<(Answer, Close)>>,
}

impl Question {
    /// Puts a question up with `show`, which returns what takes it down
    /// again; [`Self::answered`] ends it. One the user cannot be asked now
    /// (`can` is false, another waits, the App stopped) is answered as
    /// dismissed at once.
    pub fn ask(&self, can: bool, answer: Answer, show: impl FnOnce() -> Close) {
        if !can || self.stopped.get() || self.asked.borrow().is_some() {
            answer(false);
            return;
        }
        let close = show();
        *self.asked.borrow_mut() = Some((answer, close));
    }

    /// The user answered; nothing when no question waits any more.
    pub fn answered(&self, agreed: bool) {
        // Taken first: the page may ask again as it hears the answer.
        let asked = self.asked.borrow_mut().take();
        if let Some((answer, _)) = asked {
            answer(agreed);
        }
    }

    /// The App stopped: its waiting question goes, and none is asked from
    /// now on.
    pub fn stop(&self) {
        self.stopped.set(true);
        self.dismiss();
    }

    /// Whether the page waits on an answer.
    pub fn waits(&self) -> bool {
        self.asked.borrow().is_some()
    }

    /// A waiting question is answered as dismissed and leaves the screen;
    /// the page may ask again.
    pub fn dismiss(&self) {
        let asked = self.asked.borrow_mut().take();
        if let Some((answer, close)) = asked {
            answer(false);
            close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::rc::Rc;

    const ORIGIN: &str = "https://hatch.example";
    const TICKET: &str = "abcdefghijklmnopqrstuvwxyz012345";

    fn surface(signed_in: bool) -> WebSurface {
        let handoff = WebHandoff::read(
            ORIGIN,
            &json!({
                "url": format!("{ORIGIN}{CONSUME_PATH}"), "ticket": TICKET,
                "completionUrl": format!("{ORIGIN}{COMPLETION_PATH}"),
                "expiresAt": "2099-01-01T00:00:00Z",
            }),
        )
        .unwrap();
        let mut surface = WebSurface::new(ORIGIN, "/app/notes/embed/", &handoff);
        surface.signed_in = signed_in;
        surface.ready = signed_in;
        surface
    }

    #[test]
    fn a_page_saves_its_own_files_and_the_instances() {
        let page = surface(true);
        let own = |path: &str| format!("{ORIGIN}{path}");
        for saved in [
            format!("blob:{ORIGIN}/1f0e"),
            "blob:null/1f0e".into(),
            "data:text/csv,a%2Cb".into(),
            own("/app/notes/embed/report.csv"),
            own("/api/agent/attachments/at_1"),
        ] {
            assert_eq!(page.decide_download(&saved), Decision::Download, "{saved}");
        }
        for blocked in [
            "blob:https://elsewhere.example/1f0e".into(),
            "file:///etc/passwd".into(),
            "javascript:alert(1)".into(),
            own(CONSUME_PATH),
            own("/api/auth/%2568andoffs/complete"),
            own("/%25252525252568"),
        ] {
            assert_eq!(page.decide_download(&blocked), Decision::Block, "{blocked}");
        }
        assert_eq!(
            page.decide_download("https://elsewhere.example/a.zip"),
            Decision::External("https://elsewhere.example/a.zip".into())
        );
        let shown = own("/app/notes/embed/report");
        let answer = |url: &str, status, attachment, shows| {
            page.answer(url, true, status, attachment, shows)
        };
        assert_eq!(answer(&shown, 200, true, true), Loaded::Save);
        assert_eq!(answer(&shown, 200, false, false), Loaded::Save);
        assert_eq!(answer(&shown, 200, false, true), Loaded::Show);
        assert_eq!(answer(&shown, 404, true, true), Loaded::Show);
        // While the App opens, an answer that is no page is a failure.
        let opening = surface(false);
        let blob = format!("blob:{ORIGIN}/1f0e");
        assert_eq!(opening.decide_download(&blob), Decision::Block);
        assert_eq!(opening.answer(&shown, true, 200, true, true), Loaded::Show);
        assert!(is_attachment("Attachment; filename=a.csv"));
        assert!(!is_attachment("inline; filename=attachment"));
    }

    /// `<a href="/api/app/…">` without `download`: only the answer says
    /// whether it is a file, and nothing else replaces the App's page.
    #[test]
    fn a_link_to_the_apps_backend_saves_a_file_or_leaves_the_page() {
        let page = surface(true);
        let file = format!("{ORIGIN}/api/app/a1/app/export");
        let load =
            |page: &WebSurface, url: &str| page.decide_load(url, true, NavigationType::Click);
        assert_eq!(load(&page, &file), Decision::Load);
        let answer =
            |status, attachment, shows| page.answer(&file, true, status, attachment, shows);
        assert_eq!(answer(200, true, true), Loaded::Save);
        assert_eq!(answer(200, false, false), Loaded::Save);
        assert_eq!(answer(404, false, true), Loaded::Save, "it says why not");
        assert_eq!(answer(200, false, true), Loaded::Drop);
        assert_eq!(answer(204, false, false), Loaded::Drop);
        // A frame inside the page shows what it loads.
        assert_eq!(page.answer(&file, false, 200, false, true), Loaded::Show);
        for blocked in ["/settings", "/api/auth/x", "/api/app/../auth/x"] {
            let url = format!("{ORIGIN}{blocked}");
            assert_eq!(load(&page, &url), Decision::Block, "{blocked}");
        }
        let mut opening = surface(true);
        opening.ready = false;
        assert_eq!(load(&opening, &file), Decision::Block);
    }

    #[test]
    fn only_the_apps_own_page_puts_up_dialogs_and_long_text_is_cut() {
        let surface = surface(true);
        let page = format!("{ORIGIN}/app/notes/embed/");
        assert!(surface.may_ask(&page, true));
        assert!(!surface.may_ask(&page, false), "a frame inside the page");
        for other in ["https://elsewhere.example/", "about:blank", ""] {
            assert!(!surface.may_ask(other, true), "{other}");
        }
        assert_eq!(dialog_text("é?"), "é?");
        assert_eq!(dialog_text(&"é".repeat(5000)), "é".repeat(2000));
    }

    /// Every question a page asks is answered exactly once, whatever
    /// becomes of it: WebKit ends the process over one that is not.
    #[test]
    fn a_question_is_answered_once_and_dismissed_when_the_app_stops() {
        let question = Rc::new(Question::default());
        let answers: Rc<RefCell<Vec<(u32, bool)>>> = Rc::default();
        let closed = Rc::new(Cell::new(0));
        let ask = |id: u32, can: bool| {
            let (answers, closed) = (answers.clone(), closed.clone());
            let shown = Cell::new(false);
            question.ask(
                can,
                Box::new(move |agreed| answers.borrow_mut().push((id, agreed))),
                || {
                    shown.set(true);
                    Box::new(move || closed.set(closed.get() + 1))
                },
            );
            shown.get()
        };
        let answered = || std::mem::take(&mut *answers.borrow_mut());
        // The App is off screen: not shown.
        assert!(!ask(1, false));
        assert_eq!(answered(), [(1, false)]);
        // One at a time; the one on show waits on.
        assert!(ask(2, true));
        assert!(!ask(3, true));
        assert_eq!(answered(), [(3, false)]);
        question.answered(true);
        question.answered(true);
        assert_eq!(answered(), [(2, true)]);
        assert_eq!(closed.get(), 0);
        // The App leaves the screen: dismissed and taken down, and the page
        // may ask again.
        assert!(ask(6, true));
        question.dismiss();
        assert_eq!((answered(), closed.get()), (vec![(6, false)], 1));
        question.dismiss();
        assert!(answered().is_empty());
        // The App stops: dismissed, taken down, and none after it.
        assert!(ask(4, true));
        question.stop();
        assert_eq!((answered(), closed.get()), (vec![(4, false)], 2));
        question.answered(true);
        assert!(!ask(5, true));
        assert_eq!(answered(), [(5, false)]);
    }

    #[test]
    fn a_handoff_is_only_the_instances_own_endpoints_with_a_plain_ticket() {
        let answer = |url: &str, ticket: &str| {
            json!({ "url": url, "ticket": ticket,
                    "completionUrl": format!("{ORIGIN}{COMPLETION_PATH}") })
        };
        let consume = format!("{ORIGIN}{CONSUME_PATH}");
        assert!(WebHandoff::read(ORIGIN, &answer(&consume, TICKET)).is_some());
        for (url, ticket) in [
            (
                "https://elsewhere.example/api/auth/handoffs/consume",
                TICKET,
            ),
            (consume.as_str(), "short"),
            (consume.as_str(), "abcdefghijklmnopqrstuvwxyz&x=1"),
        ] {
            assert!(
                WebHandoff::read(ORIGIN, &answer(url, ticket)).is_none(),
                "{url} {ticket}"
            );
        }
        assert_eq!(
            app_page(ORIGIN, "notes", "/a#b", "macos").unwrap().1,
            "https://hatch.example/app/notes/embed/?platform=macos#/a#b"
        );
        assert!(app_page(ORIGIN, "../x", "", "macos").is_none());
    }

    /// An error page the instance answers with is not the App, nor is one
    /// the view refuses to be sent on to; a load a newer one replaced is no
    /// failure.
    #[test]
    fn only_a_refused_page_or_a_real_error_fails_the_open() {
        for (signed_in, why) in [
            (false, "The view could not sign in."),
            (true, "The instance answered 500."),
        ] {
            let view = surface(signed_in);
            assert_eq!(view.refused(true, 500).as_deref(), Some(why));
            assert_eq!(view.refused(false, 500), None, "a frame inside the page");
            assert_eq!(view.refused(true, 200), None);
        }
        assert_eq!(LoadError::of("NSURLErrorDomain", -999), LoadError::Replaced);
        assert_eq!(LoadError::of("WebKitErrorDomain", 102), LoadError::Refused);
        assert_eq!(LoadError::of("NSURLErrorDomain", -1004), LoadError::Failed);
    }

    #[test]
    fn the_view_stays_on_the_apps_page_and_signs_in_only_through_the_handoff() {
        let before = surface(false);
        let top = |s: &WebSurface, url: &str| s.decide_load(url, true, NavigationType::Other);
        assert_eq!(
            top(&before, &format!("{ORIGIN}{CONSUME_PATH}")),
            Decision::Load
        );
        assert_eq!(
            top(&before, &format!("{ORIGIN}{COMPLETION_PATH}")),
            Decision::Load
        );
        assert_eq!(
            top(&before, &format!("{ORIGIN}/app/notes/embed/")),
            Decision::Block
        );
        let after = surface(true);
        assert_eq!(
            top(&after, &format!("{ORIGIN}/app/notes/embed/x?y")),
            Decision::Load
        );
        for escaped in [
            "/app/notes/embed/../../settings",
            "/app/notes/embed/%2e%2e/%2e%2e/settings",
            "/app/notes/embed/%252e%252e/%252e%252e/settings",
            "/app/notes/embed/..%5C..%5Csettings",
        ] {
            assert_eq!(
                top(&after, &format!("{ORIGIN}{escaped}")),
                Decision::Block,
                "{escaped}"
            );
        }
        assert_eq!(top(&after, &format!("{ORIGIN}/login")), Decision::Expired);
        assert_eq!(
            after.decide_landed(&format!("{ORIGIN}/login?x")),
            Decision::Expired
        );
        // Links leave for the browser, never carrying the ticket or
        // reaching a handoff page.
        let click = |url: &str| after.decide_load(url, true, NavigationType::Click);
        assert_eq!(
            click("https://docs.example/a"),
            Decision::External("https://docs.example/a".into())
        );
        for kept in [
            format!("https://docs.example/?t={TICKET}"),
            "http://hatch.example:8080/api/auth/handoffs/consume".into(),
            "https://user:pw@docs.example/".into(),
            "javascript:alert(1)".into(),
            "hatch://open/app/notes".into(),
        ] {
            assert_eq!(click(&kept), Decision::Block, "{kept}");
        }
        // A `hatch:` link opens in the app, where it has a screen for it.
        assert_eq!(
            click("hatch://agent/c1"),
            Decision::Link("hatch://agent/c1".into())
        );
        for kept in [
            "hatch://settings",
            "hatch://api/x",
            // Never to the system, however the scheme is written.
            " hatch://agent",
            "ha\ttch://agent",
            "\u{1}HATCH://agent",
            &format!("hatch://app/notes#{TICKET}"),
        ] {
            assert_eq!(click(kept), Decision::Block, "{kept}");
        }
        // Before the page shows, a script cannot send the person away.
        let mut loading = surface(true);
        loading.ready = false;
        assert_eq!(
            loading.decide_load("https://docs.example/", true, NavigationType::Other),
            Decision::Block
        );
    }
}
