//! The view of a web App, or of a page of the instance: signed in with a
//! handoff of its own, and kept on the App's page or on the instance's
//! pages. A port of the iOS host's `WebSurface` (itself, for an App, the
//! Mobile app's `surface-navigation.ts`).

use super::OpenFailure;
use crate::links;
use crate::pages::{self, Place};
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

/// What a view is for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    /// A web App: the path it shows; a trailing slash covers everything
    /// below.
    App { target: String },
    /// The instance's own pages ([`crate::pages`]): it moves between them,
    /// and what the platform UI has a screen for opens there.
    Pages,
}

#[derive(Debug, Clone)]
pub struct WebSurface {
    pub origin: String,
    pub scope: Scope,
    pub ticket: String,
    pub completion_url: String,
    /// The exact completion page loaded: the session cookie is stored.
    pub signed_in: bool,
    /// The view's page is in the view, though it may load still
    /// ([`Self::committed`]).
    shown: bool,
    /// The view's page finished loading.
    pub ready: bool,
}

impl WebSurface {
    pub fn new(origin: &str, scope: Scope, handoff: &WebHandoff) -> Self {
        Self {
            origin: origin.to_owned(),
            scope,
            ticket: handoff.ticket.clone(),
            completion_url: handoff.completion_url.clone(),
            signed_in: false,
            shown: false,
            ready: false,
        }
    }

    /// The view shows the document of `value` now: its load committed.
    pub fn committed(&mut self, value: &str) {
        self.shown |= self.signed_in && self.is_own_page(value);
    }

    /// Whether refusing this load ends the open. Before the view's page is
    /// there nothing else is on its way (a proxy's sign-in page on another
    /// site stands where it should come). While that page still loads, a
    /// load the instance sent on elsewhere (`redirected`) ends it too, as in
    /// WebKit, where the page then never finishes ([`LoadError::Refused`]);
    /// a page that only asks to go straight to a refused place stays, and
    /// the App opens. A link the view may not lead away by is refused too.
    pub fn refusal_ends_open(
        &self,
        decision: &Decision,
        top_frame: bool,
        redirected: bool,
        on_screen: bool,
    ) -> bool {
        let refused = match decision {
            Decision::Block => true,
            Decision::External(_) | Decision::Link(_) => !self.leads_away(on_screen),
            _ => false,
        };
        refused && top_frame && !self.ready && (redirected || !self.shown)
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
                // A page's view holds the user's session: no App runs in it.
                let app = self.scope == Scope::Pages && pages::is_app_content(value, &self.origin);
                return if app { Decision::Block } else { Decision::Load };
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
        // while it loads. Nobody clicked before the page shows: WebView2
        // counts what the host's own script loads as the user's.
        let followed = match kind {
            NavigationType::Click => self.shown || self.ready,
            NavigationType::Other => self.ready,
            _ => false,
        };
        let Scope::App { target } = &self.scope else {
            return match self.decide_page(value) {
                Decision::External(_) | Decision::Link(_) if !followed => Decision::Block,
                decision => decision,
            };
        };
        match own {
            Some(own) if in_target(target, &own) => Decision::Load,
            // It may be a file: its answer says so (`answer`), and never
            // takes the page's place.
            Some(own) if self.ready && serves_files(&own) => Decision::Load,
            Some(own) if own == "/login" => Decision::Expired,
            Some(_) if followed && kind == NavigationType::Click => self.instance_link(value),
            Some(_) => Decision::Block,
            None if followed => self.leave(value),
            None => Decision::Block,
        }
    }

    /// The link that opens another page of the instance, for one the user
    /// follows in an App: its own view shows only the App. A page that sends
    /// itself there stays, but on Windows for seconds after a click: WebView2
    /// calls all it loads by then a click.
    fn instance_link(&self, value: &str) -> Decision {
        match pages::place(value, &self.origin) {
            Place::Screen(link) => self.leave(&link),
            Place::Page => Url::parse(value).map_or(Decision::Block, |url| {
                let link = format!("hatch:{}", &url[url::Position::BeforePath..]);
                // Longer than a link may be, say: the browser has it.
                match links::parse(&link) {
                    Some(_) => self.leave(&link),
                    None => self.leave(value),
                }
            }),
            _ => Decision::Block,
        }
    }

    /// Where an address leads in the window of a page of the instance, once
    /// signed in.
    fn decide_page(&self, value: &str) -> Decision {
        match pages::place(value, &self.origin) {
            Place::Page => Decision::Load,
            Place::Screen(link) => Decision::Link(link),
            Place::SignIn => Decision::Expired,
            // Its answer says whether it is a file (`answer`).
            Place::Download if self.ready => Decision::Load,
            Place::Download | Place::Refused => Decision::Block,
            Place::Elsewhere => self.leave(value),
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
            Some(_) if self.scope == Scope::Pages && url == value => {
                match pages::place(value, &self.origin) {
                    Place::Page | Place::Download => Decision::Download,
                    _ => Decision::Block,
                }
            }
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
    /// show (`shows`), is saved. The view's page gives way to nothing else.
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
        let stays = top_frame && self.own_path(value).is_some() && !self.is_own_page(value);
        match (stays, status) {
            (true, 204 | 205) => Loaded::Drop,
            (true, 400..) => Loaded::Save,
            (true, _) if !file => Loaded::Drop,
            (false, 400..) => Loaded::Show,
            _ if file => Loaded::Save,
            _ => Loaded::Show,
        }
    }

    /// Why an answer to a load ends the opening of the view: the instance
    /// refused the sign-in or the view's page (its error page is not the
    /// App). `status` is 0 when the answer has none.
    pub fn refused(&self, top_frame: bool, status: i64) -> Option<OpenFailure> {
        (top_frame && status >= 400).then(|| {
            // Only once signed in is it the page's own answer.
            if !self.signed_in {
                return OpenFailure::new(
                    OpenFailure::PACKAGE_UNAVAILABLE,
                    "The view could not sign in.",
                );
            }
            let code = match (&self.scope, status) {
                (Scope::Pages, 404) => OpenFailure::NOT_FOUND,
                _ => OpenFailure::PACKAGE_UNAVAILABLE,
            };
            OpenFailure::new(code, format!("The instance answered {status}."))
        })
    }

    /// A new window (`target="_blank"`, `window.open` on a click): an App's
    /// always opens outside the app, even its own pages. The view of the
    /// instance's pages has no other window, and the system's browser no
    /// session: another page takes the place of this one ([`Decision::Load`]).
    pub fn decide_new_window(&self, value: &str) -> Decision {
        match self.scope {
            Scope::App { .. } => self.leave(value),
            Scope::Pages if self.signed_in => self.decide_page(value),
            Scope::Pages => Decision::Block,
        }
    }

    /// The view landed on `value` without a load request (the page's own
    /// routing): whether it is still one of the view's pages, a `hatch:`
    /// link when the platform UI has the screen for it, and the sign-in
    /// page when its session ended.
    pub fn decide_landed(&self, value: &str) -> Decision {
        let Some(own) = self.own_path(value) else {
            return Decision::Load;
        };
        if !self.signed_in || value == self.completion_url {
            return Decision::Load;
        }
        match &self.scope {
            Scope::App { target } if in_target(target, &own) => Decision::Load,
            Scope::App { .. } if own == "/login" => Decision::Expired,
            Scope::App { .. } => Decision::Block,
            Scope::Pages => self.decide_page(value),
        }
    }

    /// Whether the page may send the user elsewhere ([`Decision::Link`],
    /// [`Decision::External`]): not from a view they do not see, where only
    /// a script can have asked. A page of the instance that still opens may:
    /// they asked for it, and its view is not in the UI yet.
    pub fn leads_away(&self, on_screen: bool) -> bool {
        on_screen || (self.scope == Scope::Pages && !self.ready)
    }

    /// Whether `value` is a page the view is for: the App's, or one of the
    /// instance's.
    fn is_own_page(&self, value: &str) -> bool {
        match &self.scope {
            Scope::App { target } => self
                .own_path(value)
                .is_some_and(|own| in_target(target, &own)),
            Scope::Pages => pages::place(value, &self.origin) == Place::Page,
        }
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
            // A link that leads to no page is not followed: the UI could open nothing.
            Some(url) if links::is_link(&url) => {
                match links::parse(value).is_some_and(|link| {
                    links::has_screen(&link.path) || pages::opens(&link.path, &self.origin)
                }) {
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

fn in_target(target: &str, path: &str) -> bool {
    path == target || (target.ends_with('/') && path.starts_with(target))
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

pub(crate) fn decode_once(text: &str) -> String {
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
pub(crate) fn normalize_path(path: &str) -> String {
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

/// The script that puts `address` in the place of a view's document: the one
/// before it leaves the view's history.
pub fn replace_with(address: &str) -> String {
    let address = serde_json::Value::from(address);
    format!("location.replace({address})")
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
        let target = "/app/notes/embed/".to_owned();
        surface_for(Scope::App { target }, signed_in)
    }

    fn surface_for(scope: Scope, signed_in: bool) -> WebSurface {
        let handoff = WebHandoff::read(
            ORIGIN,
            &json!({
                "url": format!("{ORIGIN}{CONSUME_PATH}"), "ticket": TICKET,
                "completionUrl": format!("{ORIGIN}{COMPLETION_PATH}"),
                "expiresAt": "2099-01-01T00:00:00Z",
            }),
        )
        .unwrap();
        let mut surface = WebSurface::new(ORIGIN, scope, &handoff);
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
        for blocked in ["/api/auth/x", "/api/app/../auth/x"] {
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
            let failure = OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why);
            assert_eq!(view.refused(true, 500), Some(failure));
            assert_eq!(view.refused(false, 500), None, "a frame inside the page");
            assert_eq!(view.refused(true, 200), None);
            // It opened, so the instance has the App.
            let missing = view.refused(true, 404).unwrap();
            assert_eq!(missing.code, OpenFailure::PACKAGE_UNAVAILABLE);
            // Only once signed in is a 404 the page's own.
            let page = WebSurface {
                scope: Scope::Pages,
                ..view
            };
            let code = match signed_in {
                true => OpenFailure::NOT_FOUND,
                false => OpenFailure::PACKAGE_UNAVAILABLE,
            };
            assert_eq!(page.refused(true, 404).unwrap().code, code);
        }
        assert_eq!(LoadError::of("NSURLErrorDomain", -999), LoadError::Replaced);
        assert_eq!(LoadError::of("WebKitErrorDomain", 102), LoadError::Refused);
        assert_eq!(LoadError::of("NSURLErrorDomain", -1004), LoadError::Failed);
    }

    /// A refused load ends the open until the view's page is there, and a
    /// refused redirect until it loaded.
    #[test]
    fn a_refused_load_ends_an_open_whose_page_cannot_come() {
        let mut view = surface(false);
        let ends = |view: &WebSurface, url: &str, top, redirected| {
            let decision = view.decide_load(url, top, NavigationType::Other);
            view.refusal_ends_open(&decision, top, redirected, false)
        };
        let elsewhere = "https://sso.example/login";
        let page = format!("{ORIGIN}/app/notes/embed/");
        let completion = format!("{ORIGIN}{COMPLETION_PATH}");
        // The sign-in, then the App's page, answered by another site.
        assert!(ends(&view, elsewhere, true, false));
        assert!(!ends(&view, &completion, true, false));
        view.committed(&completion);
        view.signed_in = true;
        assert!(ends(&view, elsewhere, true, false));
        // WebView2 counts what the host's script loads as the user's.
        let clicks = |view: &WebSurface| view.decide_load(elsewhere, true, NavigationType::Click);
        assert_eq!(clicks(&view), Decision::Block, "no one saw a link yet");
        let own = format!("{ORIGIN}/apps");
        let click = |view: &WebSurface| view.decide_load(&own, true, NavigationType::Click);
        assert_eq!(click(&view), Decision::Block, "nor one to Hatch");
        assert!(ends(&view, &format!("{ORIGIN}/settings"), true, true));
        assert!(!ends(&view, &page, true, true));
        assert!(!ends(&view, elsewhere, false, false));
        // In the view and still loading: its script cannot leave, and the
        // page stays; one sent on elsewhere does not come.
        view.committed(&page);
        assert!(!ends(&view, elsewhere, true, false));
        assert!(ends(&view, elsewhere, true, true));
        assert_eq!(clicks(&view), Decision::External(elsewhere.into()));
        // So does one WebView2 calls a click, unless the user sees the App.
        for led in [clicks(&view), click(&view)] {
            assert!(view.refusal_ends_open(&led, true, true, false), "{led:?}");
            assert!(!view.refusal_ends_open(&led, true, false, false));
            assert!(!view.refusal_ends_open(&led, true, true, true));
        }
        // The sign-in page is the session's end, not a page of another.
        assert!(!ends(&view, &format!("{ORIGIN}/login"), true, true));
        view.ready = true;
        assert!(!ends(&view, elsewhere, true, true));
    }

    /// Only a page the user sees, or one that opens for them, leads away.
    #[test]
    fn a_page_off_screen_leads_nowhere() {
        let app = Scope::App {
            target: "/app/notes/embed/".into(),
        };
        for (scope, ready, leads) in [
            (app.clone(), true, false),
            (app, false, false),
            (Scope::Pages, true, false),
            (Scope::Pages, false, true),
        ] {
            let mut view = surface_for(scope, true);
            view.ready = ready;
            assert_eq!(view.leads_away(false), leads);
            assert!(view.leads_away(true));
        }
    }

    /// The view of the instance's pages moves between them; what the
    /// platform UI has a screen for opens there, and no App runs in it.
    #[test]
    fn a_page_leads_to_other_pages_and_leaves_for_the_uis_screens() {
        let page = surface_for(Scope::Pages, true);
        let own = |path: &str| format!("{ORIGIN}{path}");
        let load = |view: &WebSurface, url: &str, kind| view.decide_load(url, true, kind);
        let link = |to: &str| Decision::Link(to.into());
        let away = Decision::External("https://docs.example/a".into());
        for (url, decision) in [
            (own("/passkeys/add"), Decision::Load),
            (own("/settings/users"), link("hatch:settings/users")),
            (
                own("/app/notes/manage#data"),
                link("hatch:app/notes/manage#data"),
            ),
            (own("/dashboard/d1"), link("hatch:dashboard/d1")),
            (own("/app/notes#/a"), link("hatch:app/notes#/a")),
            (own("/login?redirect=x"), Decision::Expired),
            (own("/api/rpc/x"), Decision::Block),
            (own(COMPLETION_PATH), Decision::Block),
            ("https://docs.example/a".into(), away.clone()),
        ] {
            // A new window's page takes the place of this one, as there is
            // no other window with the session.
            assert_eq!(load(&page, &url, NavigationType::Click), decision, "{url}");
            assert_eq!(page.decide_new_window(&url), decision, "{url}");
        }
        let mut opening = surface_for(Scope::Pages, true);
        opening.ready = false;
        for url in [own("/dashboard"), "https://docs.example/a".into()] {
            // Neither a script of a page that still loads nor a form sends
            // the user away.
            assert_eq!(load(&opening, &url, NavigationType::Other), Decision::Block);
            assert_eq!(
                load(&page, &url, NavigationType::FormSubmit),
                Decision::Block
            );
        }
        let frame = |path: &str| page.decide_load(&own(path), false, NavigationType::Other);
        assert_eq!(frame("/passkeys/add"), Decision::Load);
        assert_eq!(frame("/app/notes/embed/"), Decision::Block);
        assert_eq!(frame("/api/app/a1/app/"), Decision::Block);
        let signing_in = surface_for(Scope::Pages, false);
        assert_eq!(
            load(&signing_in, &own(CONSUME_PATH), NavigationType::Other),
            Decision::Load
        );
        for early in [own("/passkeys/add"), "https://docs.example/a".into()] {
            assert_eq!(signing_in.decide_new_window(&early), Decision::Block);
        }

        // The web's own routing moves without a load.
        for (url, decision) in [
            (own("/passkeys/add"), Decision::Load),
            (own("/apps"), link("hatch:apps")),
            (own("/login"), Decision::Expired),
            (own("/cli/authorize"), Decision::Block),
            // Its answer says what becomes of it.
            (own("/api/app/a1/download?mode=source"), Decision::Load),
            (own(COMPLETION_PATH), Decision::Load),
        ] {
            assert_eq!(page.decide_landed(&url), decision, "{url}");
        }
    }

    /// A page's files are saved, as an App's; its own endpoints are not.
    #[test]
    fn a_page_of_the_instance_saves_files_and_stays() {
        let mut page = surface_for(Scope::Pages, true);
        let source = format!("{ORIGIN}/api/app/a1/download?mode=source");
        assert_eq!(page.decide_download(&source), Decision::Download);
        for blocked in ["/api/rpc/x", "/dashboard", "/api/app/a1%2Fdownload"] {
            let url = format!("{ORIGIN}{blocked}");
            assert_eq!(page.decide_download(&url), Decision::Block, "{blocked}");
        }
        let blob = format!("blob:{ORIGIN}/1f0e");
        assert_eq!(page.decide_download(&blob), Decision::Download);
        let click = |page: &WebSurface| page.decide_load(&source, true, NavigationType::Click);
        assert_eq!(click(&page), Decision::Load);
        assert_eq!(page.answer(&source, true, 200, true, false), Loaded::Save);
        assert_eq!(page.answer(&source, true, 200, false, true), Loaded::Drop);
        assert_eq!(page.answer(&source, true, 404, false, true), Loaded::Save);
        // A page the instance has not: the web says so.
        let missing = format!("{ORIGIN}/not-a-page");
        assert_eq!(page.answer(&missing, true, 404, false, true), Loaded::Show);
        page.ready = false;
        assert_eq!(click(&page), Decision::Block);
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
            format!("{ORIGIN}/api/rpc"),
            format!("{ORIGIN}/passkeys/add?t={TICKET}"),
        ] {
            assert_eq!(click(&kept), Decision::Block, "{kept}");
        }
        // A `hatch:` link to a page opens in the app, and so does the page's
        // own address; one that sends itself there stays.
        for link in ["hatch://agent/c1", "hatch://settings/members?tab=2"] {
            assert_eq!(click(link), Decision::Link(link.into()));
        }
        for (page, link) in [
            ("/app/reading#/books/7", "hatch:app/reading#/books/7"),
            ("/agent/c1", "hatch:agent/c1"),
            // What a link does not carry stays behind.
            (&format!("/settings?t={TICKET}"), "hatch:settings"),
            (
                "/settings/members?tab=2#top",
                "hatch:/settings/members?tab=2#top",
            ),
        ] {
            let page = format!("{ORIGIN}{page}");
            assert_eq!(click(&page), Decision::Link(link.into()), "{page}");
            assert_eq!(top(&after, &page), Decision::Block, "{page}");
        }
        // Longer than a link may be: the browser has it.
        let long = format!("{ORIGIN}/app/reading/manage#{}", "a".repeat(2049));
        assert_eq!(click(&long), Decision::External(long.clone()));
        assert_eq!(top(&after, &long), Decision::Block);
        for kept in [
            "hatch://mobile/settings",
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
