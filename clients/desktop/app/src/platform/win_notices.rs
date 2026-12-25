//! The instance's notifications in Windows's (toasts). The app is not
//! packaged, so it tells the system who sends them itself, for this user: an
//! id with a name, and the class ([`Presses`]) a press is told to, which the
//! system starts the app for when it does not run.
//!
//! What shows carries its [`Tag`], so a press or a withdrawal in a later run
//! still finds what it is about. Windows asks the user for no permission.

use super::win_links::show_window;
use super::{on_main, win_install};
use crate::shell::DesktopHost;
use hatch_desktop_core::notices::{Notice, Tag, Withdraw};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, OnceLock};
use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{
    NotificationSetting, ToastNotification, ToastNotificationManager,
};
use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_POINTER};
use windows::Win32::System::Com::{
    CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED, CoInitializeEx, CoRegisterClassObject,
    IClassFactory, IClassFactory_Impl, REGCLS_MULTIPLEUSE,
};
use windows::Win32::UI::Notifications::{
    INotificationActivationCallback, INotificationActivationCallback_Impl,
    NOTIFICATION_USER_INPUT_DATA,
};
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::core::{BOOL, GUID, HSTRING, IUnknown, Interface, PCWSTR, Ref, Result, implement};
use windows_registry::CURRENT_USER;

/// The group all of them are in: a tag names one within its group.
const GROUP: &str = "hatch";
/// The system shows a few lines, and refuses a toast of more than 5 KB.
const LONGEST_LINE: usize = 100;
const LONGEST_TEXT: usize = 300;

enum Work {
    Show(Notice),
    Withdraw(Withdraw),
}

/// To the thread that talks to the system, in the order of the changes: its
/// answers may take a moment, which the window must not wait for.
static WORK: OnceLock<Sender<Work>> = OnceLock::new();

type Pressed = Arc<dyn Fn(Tag) + Send + Sync>;

pub fn notifications() -> bool {
    true
}

pub fn notify(notice: Notice) {
    send(Work::Show(notice));
}

pub fn withdraw(which: Withdraw) {
    send(Work::Withdraw(which));
}

fn send(work: Work) {
    if let Some(thread) = WORK.get() {
        let _ = thread.send(work);
    }
}

/// Tells the system who sends them, and hears presses from now on. Before
/// the first window: the taskbar knows the app by the same id.
pub(super) fn listen(host: Arc<DesktopHost>) {
    let Some((id, name)) = host.shell().notifies_as() else {
        return;
    };
    // SAFETY: a plain call with a string that lives through it.
    let named = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(&id)) };
    if let Err(error) = named {
        log::warn!("hatch: the app has no id for the system: {error}");
    }
    // The system starts the program without this run's variables: where that
    // is another copy, a press opens nothing once this one quit.
    let starts = host.shell().starts_by_itself();
    let program = std::env::current_exe().ok();
    // `bundle-windows.ps1` puts it there; a development run has none.
    let icon = program
        .as_deref()
        .map(|program| program.with_file_name(win_install::ICON))
        .filter(|icon| icon.is_file());
    let program = program.filter(|_| starts);
    let pressed = Arc::new(move |tag: Tag| {
        let host = host.clone();
        on_main(Box::new(move || {
            if host.notice_pressed(&tag) {
                show_window();
            }
        }));
    });
    let (work, todo) = mpsc::channel();
    std::thread::spawn(move || {
        let mut toasts = match Toasts::new(&id, &name, icon.as_deref(), program.as_deref(), pressed)
        {
            Ok(toasts) => toasts,
            Err(error) => {
                log::error!("hatch: notifications do not show: {error}");
                return;
            }
        };
        for work in todo {
            match work {
                Work::Show(notice) => toasts.show(notice),
                Work::Withdraw(which) => toasts.withdraw(&which),
            }
        }
    });
    let _ = WORK.set(work);
}

/// The class the presses of `id`'s toasts are told to: the same in each run.
fn class(id: &str) -> GUID {
    let hash = Sha256::digest(format!("hatch notices {id}"));
    let mut bytes: [u8; 16] = hash[..16].try_into().expect("16 bytes");
    // A name-based UUID with a hash of our own (RFC 9562, version 8).
    bytes[6] = bytes[6] & 0x0f | 0x80;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    GUID::from_u128(u128::from_be_bytes(bytes))
}

fn sender_key(id: &str) -> String {
    format!(r"Software\Classes\AppUserModelId\{id}")
}

fn class_key(id: &str) -> String {
    format!(r"Software\Classes\CLSID\{{{:?}}}", class(id))
}

/// What the toast of a notification is known by, at most 64 characters.
fn key(tag: &Tag) -> String {
    let hash = Sha256::digest(format!("{}|{}", tag.origin, tag.position.id));
    hash[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// Text as XML: what XML cannot say is left out.
fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\n' | '\t' => out.push(c),
            '\u{fffe}' | '\u{ffff}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn toast_xml(notice: &Notice) -> String {
    let tag = serde_json::to_string(&notice.tag).expect("a tag serializes");
    let mut lines = String::new();
    for (text, longest) in [
        (&notice.title, LONGEST_LINE),
        (&notice.subtitle, LONGEST_LINE),
        (&notice.body, LONGEST_TEXT),
    ] {
        if text.is_empty() {
            continue;
        }
        let mut short: String = text.chars().take(longest).collect();
        if short.len() < text.len() {
            short.push('\u{2026}');
        }
        lines.push_str(&format!("<text>{}</text>", escaped(&short)));
    }
    let audio = if notice.quiet {
        r#"<audio silent="true"/>"#
    } else {
        ""
    };
    format!(
        r#"<toast launch="{}"><visual><binding template="ToastGeneric">{lines}</binding></visual>{audio}</toast>"#,
        escaped(&tag)
    )
}

struct Toasts {
    id: HSTRING,
    /// Those of this run, by [`key`]: the system lists one only a moment
    /// after it was shown.
    shown: HashMap<String, Tag>,
}

impl Toasts {
    /// On the thread it is used on from then on. `program` is what a press
    /// starts while the app does not run, `icon` a picture they show.
    fn new(
        id: &str,
        name: &str,
        icon: Option<&std::path::Path>,
        program: Option<&std::path::Path>,
        pressed: Pressed,
    ) -> std::result::Result<Self, String> {
        let registered = || -> windows_registry::Result<()> {
            let sender = CURRENT_USER.create(sender_key(id))?;
            sender.set_string("DisplayName", name)?;
            // With a name of its own here, Windows does not take the icon of
            // the Start menu's entry.
            match icon {
                Some(icon) => sender.set_string("IconUri", icon.display().to_string())?,
                None => drop(sender.remove_value("IconUri")),
            }
            sender.set_string("CustomActivator", format!("{{{:?}}}", class(id)))?;
            if let Some(program) = program {
                CURRENT_USER
                    .create(format!(r"{}\LocalServer32", class_key(id)))?
                    .set_string("", format!("\"{}\"", program.display()))?;
            }
            Ok(())
        };
        registered().map_err(|e| format!("the registry: {e}"))?;
        let hears: IClassFactory = PressesFactory(pressed).into();
        // SAFETY: set-up of this thread, and a class registered for as long
        // as the process runs.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED)
                .ok()
                .and_then(|()| {
                    CoRegisterClassObject(
                        &class(id),
                        &hears,
                        CLSCTX_LOCAL_SERVER,
                        REGCLS_MULTIPLEUSE,
                    )
                })
                .map_err(|e| format!("presses: {e}"))?;
        }
        Ok(Self {
            id: HSTRING::from(id),
            shown: HashMap::new(),
        })
    }

    fn show(&mut self, notice: Notice) {
        let named = &notice.tag.position.id;
        match self.showing(&notice) {
            Ok(NotificationSetting::Enabled) => {
                log::info!("hatch: notification {named} went to the system");
            }
            Ok(_) => log::info!("hatch: the system's settings do not allow notifications"),
            Err(error) => {
                // The version before, if any, stays the one that shows.
                log::warn!("hatch: notification {named} does not show: {error}");
                return;
            }
        }
        self.shown.insert(key(&notice.tag), notice.tag);
    }

    fn showing(&self, notice: &Notice) -> Result<NotificationSetting> {
        let content = XmlDocument::new()?;
        content.LoadXml(&HSTRING::from(toast_xml(notice)))?;
        let toast = ToastNotification::CreateToastNotification(&content)?;
        // It takes the place of one of the same tag.
        toast.SetTag(&HSTRING::from(key(&notice.tag)))?;
        toast.SetGroup(&HSTRING::from(GROUP))?;
        toast.SetSuppressPopup(notice.quiet)?;
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&self.id)?;
        notifier.Show(&toast)?;
        // An app the system has not seen before has no setting yet.
        Ok(notifier.Setting().unwrap_or(NotificationSetting::Enabled))
    }

    /// Those the system still shows, of earlier runs too.
    fn listed(&self) -> Result<Vec<(String, Tag)>> {
        let list = ToastNotificationManager::History()?.GetHistoryWithId(&self.id)?;
        Ok(list
            .into_iter()
            .filter_map(|toast| {
                let launch = toast.Content().ok()?.DocumentElement().ok()?;
                let launch = launch.GetAttribute(&HSTRING::from("launch")).ok()?;
                let tag = serde_json::from_str(&launch.to_string()).ok()?;
                Some((toast.Tag().ok()?.to_string(), tag))
            })
            .collect())
    }

    fn withdraw(&mut self, which: &Withdraw) {
        let mut keys: Vec<String> = self
            .shown
            .extract_if(|_, tag| which.takes(tag))
            .map(|(key, _)| key)
            .collect();
        match self.listed() {
            Ok(listed) => keys.extend(
                listed
                    .into_iter()
                    // Not one a newer version is taking the place of.
                    .filter(|(key, tag)| which.takes(tag) && !self.shown.contains_key(key))
                    .map(|(key, _)| key),
            ),
            Err(error) => log::warn!("hatch: the notifications shown are not known: {error}"),
        }
        for key in keys {
            let removed = ToastNotificationManager::History().and_then(|history| {
                let group = HSTRING::from(GROUP);
                history.RemoveGroupedTagWithId(&HSTRING::from(&key), &group, &self.id)
            });
            if let Err(error) = removed {
                log::warn!("hatch: a notification stays: {error}");
            }
        }
    }
}

#[implement(IClassFactory)]
struct PressesFactory(Pressed);

impl IClassFactory_Impl for PressesFactory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        iid: *const GUID,
        object: *mut *mut core::ffi::c_void,
    ) -> Result<()> {
        if object.is_null() || iid.is_null() {
            return Err(E_POINTER.into());
        }
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let presses: INotificationActivationCallback = Presses(self.0.clone()).into();
        // SAFETY: the caller's own out pointer, checked above.
        unsafe { presses.query(iid, object).ok() }
    }

    fn LockServer(&self, _lock: BOOL) -> Result<()> {
        Ok(())
    }
}

#[implement(INotificationActivationCallback)]
struct Presses(Pressed);

impl INotificationActivationCallback_Impl for Presses_Impl {
    fn Activate(
        &self,
        _app: &PCWSTR,
        launch: &PCWSTR,
        _input: *const NOTIFICATION_USER_INPUT_DATA,
        _inputs: u32,
    ) -> Result<()> {
        // SAFETY: the caller's string, for the length of the call.
        let launch = unsafe { launch.to_string() }.unwrap_or_default();
        if let Ok(tag) = serde_json::from_str(&launch) {
            (self.0)(tag);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hatch_desktop_core::notices::Position;
    use std::time::{Duration, Instant};
    use windows::Win32::System::Com::CoCreateInstance;

    fn notice(id: &str, title: &str) -> Notice {
        Notice {
            tag: Tag {
                origin: "https://a.example.com".into(),
                position: Position {
                    at: "2026-12-22T00:00:00.000Z".into(),
                    id: id.into(),
                },
                url: Some("/apps?a=\"1\"&b=<2>".into()),
            },
            title: title.into(),
            subtitle: "Plants & <pots>".into(),
            body: "种".repeat(1000),
            thread: "plants".into(),
            quiet: true,
        }
    }

    /// The keys an earlier run would find.
    fn listed(toasts: &Toasts, count: usize) -> Vec<(String, Tag)> {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let listed = toasts.listed().unwrap();
            if listed.len() == count || Instant::now() > end {
                assert_eq!(listed.len(), count);
                return listed;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// Waits until the system lists two, one of them `tag`'s.
    fn shows(toasts: &Toasts, tag: &Tag) {
        let end = Instant::now() + Duration::from_secs(20);
        while !listed(toasts, 2).iter().any(|(_, listed)| listed == tag) {
            assert!(Instant::now() < end, "the newer version does not show");
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    #[test]
    fn a_toast_shows_hears_a_press_and_leaves() {
        let id = format!("app.hatch.desktop.test.{}", std::process::id());
        let (tell, told) = mpsc::channel();
        let pressed = Arc::new(move |tag| tell.send(tag).unwrap());
        let mut toasts = Toasts::new(&id, "Hatch test", None, None, pressed).unwrap();
        let (first, mut second) = (notice("n1", "First"), notice("n2", "Second"));
        second.tag.position.at = "2026-12-22T03:00:00.000Z".into();
        toasts.show(first.clone());
        toasts.show(second.clone());
        // A newer version takes the place of the one before.
        let mut newer = first.clone();
        newer.tag.position.at = "2026-12-22T01:00:00.000Z".into();
        toasts.show(newer.clone());
        shows(&toasts, &newer.tag);

        // As the system tells a press, in this run or a later one.
        let launch = serde_json::to_string(&second.tag).unwrap();
        // SAFETY: COM calls on this thread, set up by `Toasts::new`.
        unsafe {
            let presses: INotificationActivationCallback =
                CoCreateInstance(&class(&id), None, CLSCTX_LOCAL_SERVER).unwrap();
            presses
                .Activate(&HSTRING::from(&id), &HSTRING::from(launch), &[])
                .unwrap();
        }
        let heard: Tag = told.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(heard, second.tag);

        // Read: the first version, not the newer one that shows.
        toasts.withdraw(&Withdraw::ReadThrough {
            origin: first.tag.origin.clone(),
            position: first.tag.position.clone(),
        });
        assert_eq!(listed(&toasts, 2).len(), 2);
        // The same as the next version is sent: the system may still list
        // the one before.
        let read = newer.tag.position.clone();
        newer.tag.position.at = "2026-12-22T02:00:00.000Z".into();
        toasts.show(newer.clone());
        toasts.withdraw(&Withdraw::ReadThrough {
            origin: first.tag.origin.clone(),
            position: read,
        });
        shows(&toasts, &newer.tag);
        assert_eq!(listed(&toasts, 2).len(), 2);
        toasts.withdraw(&Withdraw::These {
            origin: second.tag.origin.clone(),
            ids: vec!["n2".into()],
        });
        assert_eq!(listed(&toasts, 1)[0].1, newer.tag);
        // A later run knows only what the system lists.
        toasts.shown.clear();
        toasts.withdraw(&Withdraw::Instance(first.tag.origin.clone()));
        listed(&toasts, 0);
        // A newer version the system refuses leaves the one before, which
        // still goes once it is read.
        toasts.show(first.clone());
        listed(&toasts, 1);
        let mut refused = first.clone();
        refused.tag.position.at = "2026-12-22T04:00:00.000Z".into();
        refused.tag.url = Some("&".repeat(20_000));
        toasts.show(refused);
        toasts.withdraw(&Withdraw::ReadThrough {
            origin: first.tag.origin,
            position: first.tag.position,
        });
        listed(&toasts, 0);
        let _ = CURRENT_USER.remove_tree(sender_key(&id));
        let _ = CURRENT_USER.remove_tree(class_key(&id));
    }
}
