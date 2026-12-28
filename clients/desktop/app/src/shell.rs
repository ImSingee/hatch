//! The core's [`Shell`] on this machine: an engine's channel answers the
//! platform UI's calls through the host, and the platform layer shows the
//! engine on its UI thread.

use crate::builtin;
use crate::paths::Paths;
use crate::platform;
#[cfg(target_os = "macos")]
use hatch_desktop_core::apps::consent::Answered;
use hatch_desktop_core::contract::{HELLO, INSTANCES_LIST};
use hatch_desktop_core::ground::Ground;
#[cfg(target_os = "macos")]
use hatch_desktop_core::host::ConsentQuestion;
use hatch_desktop_core::host::{Agreed, EngineId, EngineStart, Host, Question, Shell};
use hatch_desktop_core::menu_bar::MenuBarItem;
use hatch_desktop_core::notices::{Notice, Withdraw};
use nsh_engine::HostChannel;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

pub type DesktopHost = Host<DesktopShell>;

/// A smoke run (`HATCH_DESKTOP_SMOKE=1`) ends once the built-in UI has
/// started and asked the host for its contract and the instances: the
/// engine loaded, its calls reach the host, and the host replied to both.
/// It does not wait for the UI to read the replies.
#[derive(Default)]
pub struct Smoke {
    hello: AtomicBool,
    listed: AtomicBool,
    done: AtomicBool,
}

impl Smoke {
    /// Whether the run did what a smoke run checks.
    pub fn passed(&self) -> bool {
        self.done.load(Ordering::SeqCst)
    }

    fn answered(&self, name: &str) {
        match name {
            HELLO => self.hello.store(true, Ordering::SeqCst),
            INSTANCES_LIST => self.listed.store(true, Ordering::SeqCst),
            _ => return,
        }
        if self.hello.load(Ordering::SeqCst)
            && self.listed.load(Ordering::SeqCst)
            && !self.done.swap(true, Ordering::SeqCst)
        {
            println!(
                "hatch-desktop smoke: the platform UI started and the host answered hello and instances.list"
            );
            platform::quit(0);
        }
    }
}

pub struct DesktopShell {
    host: OnceLock<Weak<DesktopHost>>,
    /// The running engine's channel.
    channel: Mutex<Option<(EngineId, HostChannel)>>,
    paths: Paths,
    smoke: Option<Arc<Smoke>>,
}

impl DesktopShell {
    pub fn new(paths: Paths, smoke: Option<Arc<Smoke>>) -> Self {
        Self {
            host: OnceLock::new(),
            channel: Mutex::new(None),
            paths,
            smoke,
        }
    }

    /// What this copy's data is in: no other process uses it.
    pub fn data(&self) -> &std::path::Path {
        self.paths.root()
    }

    /// The id and the name the system's notifications are sent under; a
    /// smoke run sends none.
    #[cfg(windows)]
    pub fn notifies_as(&self) -> Option<(String, String)> {
        self.smoke.is_none().then(|| self.paths.app_id())
    }

    /// Whether the program alone, without `HATCH_DESKTOP_PROFILE`, starts
    /// this copy.
    #[cfg(windows)]
    pub fn starts_by_itself(&self) -> bool {
        let id = crate::platform::bundle_id();
        let development = crate::platform::development_run();
        self.paths.is_default_of(id.as_deref(), development)
    }

    /// Whether the system hands this copy `hatch:` links: the released one,
    /// which the program starts by itself.
    #[cfg(windows)]
    pub fn takes_links(&self) -> bool {
        self.smoke.is_none() && self.paths.is_released() && self.starts_by_itself()
    }

    /// Where the window's place is kept; a smoke run keeps none.
    #[cfg(windows)]
    pub fn window_file(&self) -> Option<std::path::PathBuf> {
        self.smoke.is_none().then(|| self.paths.window_file())
    }

    /// Where WebView2 keeps its own files.
    #[cfg(windows)]
    pub fn web_data(&self) -> std::path::PathBuf {
        self.paths.web_data_root()
    }

    /// Ties the shell to the host that owns it, before the first engine.
    pub fn bind(host: &Arc<DesktopHost>) {
        let _ = host.shell().host.set(Arc::downgrade(host));
    }

    /// A channel whose calls go to the host as `engine`'s.
    fn channel(&self, engine: EngineId) -> HostChannel {
        let channel = HostChannel::new();
        let host = self.host.get().cloned().unwrap_or_default();
        for name in builtin::host_calls() {
            let host = host.clone();
            let smoke = self.smoke.clone();
            channel.handle(name, move |call| {
                let Some(host) = host.upgrade() else {
                    call.reject("the host is closing");
                    return;
                };
                let name = call.name().to_owned();
                let data = call.data().clone();
                let smoke = smoke.clone();
                let answered = name.clone();
                host.call(
                    engine,
                    &name,
                    data,
                    Box::new(move |result| {
                        let ok = result.is_ok();
                        call.reply(result);
                        if ok && let Some(smoke) = smoke {
                            smoke.answered(&answered);
                        }
                    }),
                );
            });
        }
        channel
    }
}

impl Shell for DesktopShell {
    fn start_engine(&self, start: EngineStart) {
        let channel = self.channel(start.id);
        *self.channel.lock().unwrap_or_else(|e| e.into_inner()) = Some((start.id, channel.clone()));
        let storage = self.paths.ui_storage(start.storage.as_deref());
        platform::on_main(Box::new(move || {
            platform::show_engine(start, channel, storage)
        }));
    }

    fn send(&self, engine: EngineId, name: &str, data: Value) {
        let channel = match &*self.channel.lock().unwrap_or_else(|e| e.into_inner()) {
            Some((id, channel)) if *id == engine => channel.clone(),
            _ => return,
        };
        if let Err(error) = channel.send(name, data) {
            log::warn!("hatch: event {name} was not sent: {error}");
        }
    }

    fn show_ground(&self, window: Ground, content: Ground) {
        platform::on_main(Box::new(move || platform::show_ground(window, content)));
    }

    fn open_url(&self, url: &str) -> bool {
        platform::open_url(url)
    }

    fn copy(&self, text: &str) -> bool {
        platform::copy(text)
    }

    fn open_in_hatch(&self, link: &str) -> bool {
        platform::open_in_hatch(link)
    }

    fn come_forward(&self) {
        platform::on_main(Box::new(platform::come_forward));
    }

    fn ask(&self, question: Question, answer: Agreed) {
        platform::ask(question, answer);
    }

    #[cfg(target_os = "macos")]
    fn ask_consent(&self, id: u64, question: ConsentQuestion, answer: Answered) {
        platform::ask_consent(id, question, answer);
    }

    #[cfg(target_os = "macos")]
    fn languages(&self) -> Vec<String> {
        platform::languages()
    }

    #[cfg(target_os = "macos")]
    fn unask_consent(&self, id: u64) {
        platform::unask_consent(id);
    }

    fn forget_instance(&self, storage: &str) {
        self.paths.forget_storage(storage);
    }

    fn mark_download(&self, file: &std::path::Path) {
        platform::mark_download(file);
    }

    fn downloaded(&self, file: &std::path::Path) {
        platform::downloaded(file);
    }

    fn notify(&self, notice: Notice) {
        platform::notify(notice);
    }

    fn withdraw(&self, which: Withdraw) {
        platform::withdraw(which);
    }

    fn show_menu_bar(&self, items: Vec<MenuBarItem>) {
        if let Some(host) = self.host.get().and_then(Weak::upgrade) {
            platform::show_menu_bar(host, items);
        }
    }

    #[cfg(target_os = "macos")]
    fn in_use(&self, used: bool) {
        platform::in_use(used);
    }

    #[cfg(target_os = "macos")]
    fn shortcuts_changed(&self) {
        platform::shortcuts_changed();
    }

    #[cfg(target_os = "macos")]
    fn unused(&self) {
        if let Some(host) = self.host.get().and_then(Weak::upgrade) {
            platform::unused(host);
        }
    }

    fn quit(&self) {
        platform::quit(0);
    }
}
