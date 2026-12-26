use super::*;
use crate::paths::Paths;
use crate::platform::on_main;
use crate::platform::win_apps::{ENDED, LEFT, LOST, attach, show_web, stop_session, take_host};
use crate::platform::win_bench::{Desk, key, mouse, on_ui, pump, send, stroke, until};
use crate::platform::win_open::tests::Scheme;
use crate::shell::{DesktopHost, DesktopShell};
use hatch_desktop_core::apps::web::WebHandoff;
use hatch_desktop_core::downloads::Folders;
use hatch_desktop_core::host::{Host, HostInfo};
use hatch_desktop_core::instance::{Instances, User};
use hatch_desktop_core::store::{InstanceStore, MemoryCredentials};
use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use webview2_com::ExecuteScriptCompletedHandler;
use windows::Win32::Foundation::{CloseHandle, POINT, RECT};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
use windows::Win32::UI::Controls::TDM_CLICK_BUTTON;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetFocus, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, VK_A, VK_RETURN, VK_SPACE,
    VK_TAB,
};
use windows::Win32::UI::Input::Pointer::{
    InitializeTouchInjection, InjectTouchInput, POINTER_FLAG_DOWN, POINTER_FLAG_INCONTACT,
    POINTER_FLAG_INRANGE, POINTER_FLAG_UP, POINTER_FLAG_UPDATE, POINTER_TOUCH_INFO,
    TOUCH_FEEDBACK_NONE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetDlgItem, GetWindowRect, IDCANCEL, IDOK, IsWindow, IsWindowVisible,
    MESSAGEBOX_RESULT, PT_TOUCH, PostMessageW, SW_MINIMIZE, SW_RESTORE, SetCursorPos,
    SetWindowTextW, ShowWindow, WM_COMMAND,
};

const TICKET: &str = "ticket-0123456789abcdef";
/// Ones answered by leading elsewhere: with a redirect, and with a page that
/// goes there, as a proxy in front of the instance may.
const LED: &str = "led-elsewhere-0123456789";
const PROXY: &str = "proxy-0123456789abcdef";

/// A little instance: it signs a view in, and serves its page only to one
/// signed in.
pub(crate) struct Instance {
    origin: String,
    /// Each request's first line, its cookie, and its body.
    heard: Arc<Mutex<Vec<(String, String, String)>>>,
}

impl Instance {
    pub(crate) fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let heard = Arc::<Mutex<Vec<_>>>::default();
        let log = heard.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let log = log.clone();
                std::thread::spawn(move || answer(stream, &log));
            }
        });
        Self { origin, heard }
    }

    pub(crate) fn start(&self, page: &str) -> WebStart {
        let origin = &self.origin;
        WebStart {
            session: "web".into(),
            name: "Plants".into(),
            origin: origin.clone(),
            handoff: WebHandoff {
                consume_url: format!("{origin}/api/auth/handoffs/consume"),
                completion_url: format!("{origin}/api/auth/handoffs/complete"),
                ticket: TICKET.into(),
            },
            scope: Scope::App {
                target: "/app/plants/embed/".into(),
            },
            page: format!("{origin}/app/plants/embed/{page}"),
        }
    }

    /// The start of a page of the instance.
    fn page(&self, path: &str) -> WebStart {
        WebStart {
            name: "Hatch".into(),
            scope: Scope::Pages,
            page: format!("{}{path}", self.origin),
            ..self.start("")
        }
    }

    fn asked(&self, path: &str) -> usize {
        let heard = self.heard.lock().unwrap();
        heard
            .iter()
            .filter(|(line, ..)| line.contains(path))
            .count()
    }
}

fn answer(mut stream: TcpStream, log: &Mutex<Vec<(String, String, String)>>) {
    let mut bytes = Vec::new();
    let mut part = [0u8; 4096];
    let head = loop {
        match stream.read(&mut part) {
            Ok(0) | Err(_) => return,
            Ok(n) => bytes.extend(&part[..n]),
        }
        if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            break end + 4;
        }
    };
    let text = String::from_utf8_lossy(&bytes[..head]).into_owned();
    let header = |name: &str| {
        text.lines()
            .filter_map(|line| line.split_once(": "))
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.to_owned())
            .unwrap_or_default()
    };
    let length = header("content-length").parse().unwrap_or(0);
    while bytes.len() < head + length {
        match stream.read(&mut part) {
            Ok(0) | Err(_) => return,
            Ok(n) => bytes.extend(&part[..n]),
        }
    }
    let line = text.lines().next().unwrap_or_default().to_owned();
    let cookie = header("cookie");
    let body = String::from_utf8_lossy(&bytes[head..]).into_owned();
    log.lock()
        .unwrap()
        .push((line.clone(), cookie.clone(), body.clone()));
    let path = line.split(' ').nth(1).unwrap_or_default();
    let to = path.split_once('?').map_or("", |(_, to)| to);
    let leaves = format!("Location: {to}\r\n");
    let (status, extra, page): (_, &str, _) = match path.split('?').next().unwrap_or_default() {
        "/api/auth/handoffs/consume" if body == format!("ticket={TICKET}") => (
            "303 See Other",
            "Location: /api/auth/handoffs/complete\r\nSet-Cookie: s=1; HttpOnly; Path=/\r\n",
            "",
        ),
        "/api/auth/handoffs/consume" if body == format!("ticket={LED}") => {
            ("302 Found", "Location: /apps\r\n", "")
        }
        "/api/auth/handoffs/consume" if body == format!("ticket={PROXY}") => (
            "200 OK",
            "",
            "<script>location.href='http://sign-in.example.test/'</script>",
        ),
        "/api/auth/handoffs/complete" => ("200 OK", "", "done"),
        "/app/plants/embed/goes" => (
            "200 OK",
            "",
            "<script>location.href='/apps'</script><img src=/api/app/plants/page>",
        ),
        "/app/plants/embed/sent" => (
            "200 OK",
            "",
            "<script>location.href='leaves?/apps'</script><img src=/api/app/plants/page>",
        ),
        "/app/plants/embed/" if cookie != "s=1" => ("401 Unauthorized", "", "no"),
        "/app/plants/embed/" => (
            "200 OK",
            "",
            "<body style='margin:0;background:#00ff00'><input id=i aria-label=Leaf style='position:fixed;left:20px;top:20px;width:200px'><script>if(location.search=='?opens')open('https://example.com/a0')</script>",
        ),
        "/api/app/plants/report" => (
            "200 OK",
            "Content-Disposition: attachment; filename=\"report.txt\"\r\n",
            "rows",
        ),
        "/api/app/plants/refused" => {
            let (status, kind) = to.split_once(',').unwrap();
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Type: {kind}\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnone"
            );
            return;
        }
        "/api/app/plants/endless" => {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nContent-Length: 8\r\n\r\nhalf";
            let _ = stream.write_all(head.as_bytes());
            // Until the browser hangs up.
            let _ = stream.read(&mut part);
            return;
        }
        "/api/app/plants/slow" => {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nContent-Length: 8\r\n\r\nhalf";
            let _ = stream.write_all(head.as_bytes());
            while !RELEASED.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(20));
            }
            let _ = stream.write_all(b"half");
            return;
        }
        "/api/app/plants/page" => {
            std::thread::sleep(Duration::from_millis(500));
            ("200 OK", "", "a status")
        }
        "/app/plants/embed/missing" => ("404 Not Found", "", "none"),
        "/app/plants/embed/away" => ("302 Found", "Location: /apps\r\n", ""),
        "/app/plants/embed/leaves" | "/executions/leaves" => ("302 Found", &leaves, ""),
        _ => ("200 OK", "", "<body style='background:#ff0000'>"),
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\n{extra}Content-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
}

pub(crate) type Outcome = Arc<Mutex<Option<Result<(), String>>>>;

pub(crate) fn folder() -> PathBuf {
    std::env::temp_dir().join(format!("hatch-web-test-{}", std::process::id()))
}

pub(crate) fn open(start: WebStart) -> (Rc<WebApp>, Outcome) {
    let outcome = Outcome::default();
    let set = outcome.clone();
    let session = start.session.clone();
    let app = WebApp::new(
        start,
        Box::new(move |result| {
            *set.lock().unwrap() = Some(result.map_err(|e| e.to_string()));
        }),
    );
    show_web(&session, &app);
    app.open(&folder());
    until("the App opened or failed", || {
        outcome.lock().unwrap().is_some()
    });
    (app, outcome)
}

/// Shows the App in the platform UI's first surface.
fn shows(app: &WebApp) {
    attach("web", "v1");
    until("the App shows", || app.placed());
}

/// Nothing was handed out of the App since the last look.
#[track_caller]
fn nothing_left() {
    assert_eq!(LEFT.take(), Vec::<String>::new());
}

/// Runs `script` in the page; what it gave, as JSON.
fn run_script(app: &WebApp, script: &str) -> Rc<RefCell<Option<String>>> {
    let given = Rc::new(RefCell::new(None));
    let set = given.clone();
    let done = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
        result?;
        set.replace(Some(json));
        Ok(())
    }));
    let web = app.view().unwrap().web.clone();
    // SAFETY: a WebView2 call on the live view.
    unsafe { web.ExecuteScript(&HSTRING::from(script), &done).unwrap() };
    given
}

fn script(app: &WebApp, text: &str) -> String {
    let given = run_script(app, text);
    until("the script ran", || given.borrow().is_some());
    given.take().unwrap()
}

/// The page's dialog on the screen.
fn dialog() -> Option<HWND> {
    // SAFETY: a plain query; the dialog class and the App's name.
    unsafe { FindWindowW(w!("#32770"), w!("Plants")) }.ok()
}

/// Lets the instance's slow file go on.
static RELEASED: AtomicBool = AtomicBool::new(false);

/// A host signed in to `origin`, which saves downloads in `folder`.
fn host_in(folder: &Path, origin: &str, io: &tokio::runtime::Runtime) -> Arc<DesktopHost> {
    let mut store = InstanceStore::open(None, Arc::new(MemoryCredentials::default()));
    let user = User {
        id: "u1".into(),
        name: "Ada".into(),
        email: None,
    };
    store.add(origin).unwrap();
    store.set_session(origin, "sample-token", user).unwrap();
    let info = HostInfo {
        name: "test".into(),
        version: "1".into(),
        platform: "windows".into(),
        links: true,
        notifications: false,
        app: None,
    };
    let shell = DesktopShell::new(Paths::at(folder.join("data")), None);
    let runtime = io.handle().clone();
    let host = Host::new(shell, Instances::new("test"), runtime, store, info, None);
    DesktopShell::bind(&host);
    host.serve_downloads(Folders {
        downloads: folder.join("Downloads"),
        staging: folder.join("staging"),
    });
    host
}

/// Answers the host's own dialogs from now on; how many there were.
fn answers_dialogs() -> Arc<AtomicUsize> {
    let told = Arc::new(AtomicUsize::new(0));
    let counts = Arc::downgrade(&told);
    std::thread::spawn(move || {
        while let Some(told) = counts.upgrade() {
            // SAFETY: plain calls on a window found here.
            unsafe {
                if let Ok(dialog) = FindWindowW(w!("#32770"), w!("Hatch")) {
                    let ok = WPARAM(IDOK.0 as usize);
                    let click = TDM_CLICK_BUTTON.0 as u32;
                    while IsWindow(Some(dialog)).as_bool() {
                        let _ = PostMessageW(Some(dialog), click, ok, LPARAM(0));
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    told.fetch_add(1, Ordering::SeqCst);
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    });
    told
}

/// What the page downloads comes to the Downloads folder, marked as from
/// the network, and goes on when its App stops; the page stays where it is.
#[test]
fn a_page_downloads_files() {
    on_ui(|| {
        let _desk = Desk::new();
        let instance = Instance::new();
        let folder = tempfile::tempdir().unwrap();
        let io = tokio::runtime::Runtime::new().unwrap();
        let host = host_in(folder.path(), &instance.origin, &io);
        take_host(Arc::downgrade(&host));
        let (app, _) = open(instance.start(""));
        let file = |name: &str| folder.path().join("Downloads").join(name);
        let told = answers_dialogs();
        let holds = |name: &str, text: &str| {
            until("the file is saved", || {
                std::fs::read_to_string(file(name)).is_ok_and(|found| found == text)
            });
        };
        script(&app, "location.href='/api/app/plants/report';0");
        holds("report.txt", "rows");
        let zone = std::fs::read_to_string(file("report.txt:Zone.Identifier")).unwrap();
        assert!(zone.contains("ZoneId=3"), "{zone}");
        script(
            &app,
            "const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['made']));a.download='report.txt';a.click();0",
        );
        holds("report (2).txt", "made");
        // The same address again: at once, and later.
        let saved = || {
            let files = std::fs::read_dir(folder.path().join("Downloads")).unwrap();
            files.count()
        };
        script(
            &app,
            "location.href='/api/app/plants/report';location.href='/api/app/plants/report';0",
        );
        until("the file is saved again", || saved() > 2);
        pump(1000);
        let before = saved();
        script(&app, "location.href='/api/app/plants/report';0");
        until("the file is saved once more", || saved() == before + 1);
        // A page, which would take the App's place, clicked twice before it
        // answers.
        script(&app, "location.href='/api/app/plants/page';0");
        until("it is asked for", || instance.asked("/plants/page") == 1);
        script(&app, "location.href='/api/app/plants/page';0");
        until("it is asked for again", || {
            instance.asked("/plants/page") == 2
        });
        pump(1500);
        assert_eq!((saved(), told.load(Ordering::SeqCst)), (before + 1, 0));
        // The user hears why there is no file.
        let refused = ["401,text/html", "404,text/plain", "500,application/json"];
        for (at, answer) in refused.iter().enumerate() {
            let link = format!("location.href='/api/app/plants/refused?{answer}';0");
            script(&app, &link);
            until("the user is told", || told.load(Ordering::SeqCst) > at);
        }
        pump(500);
        let told = told.load(Ordering::SeqCst);
        assert_eq!((saved(), told), (before + 1, refused.len()));
        let page = format!("\"{}/app/plants/embed/\"", instance.origin);
        assert_eq!(script(&app, "location.href"), page);

        script(&app, "location.href='/api/app/plants/slow';0");
        until("it is asked for", || instance.asked("/plants/slow") > 0);
        pump(1000);
        stop_session("web");
        pump(500);
        RELEASED.store(true, Ordering::SeqCst);
        holds("slow.csv", "halfhalf");
        // Its copy in the making goes after the file has its name.
        until("nothing else is left", || saved() == before + 2);
    });
}

type Step = Box<dyn FnOnce(HWND) + Send>;

fn press(button: MESSAGEBOX_RESULT) -> Step {
    Box::new(move |dialog| send(dialog, WM_COMMAND, button.0 as usize, 0))
}

/// Runs each step in a dialog of its own, on the UI thread: a dialog runs a
/// message loop itself, so the test goes on only once it closed.
fn in_dialogs(steps: Vec<Step>) {
    std::thread::spawn(move || {
        let mut last = 0;
        for step in steps {
            let end = std::time::Instant::now() + std::time::Duration::from_secs(20);
            last = loop {
                // SAFETY: a plain query.
                let shows = dialog().filter(|d| unsafe { IsWindowVisible(*d) }.as_bool());
                match shows.map(|d| d.0 as isize) {
                    Some(next) if next != last => break next,
                    _ => assert!(std::time::Instant::now() < end, "no dialog shows"),
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            };
            on_main(Box::new(move || step(HWND(last as *mut _))));
        }
    });
}

/// A web App signs in with its handoff alone, shows in its surface under
/// the platform UI's dialog, and hears the mouse and the keyboard.
#[test]
fn a_web_app_signs_in_and_shows() {
    on_ui(|| {
        let desk = Desk::new();
        let instance = Instance::new();
        let (app, outcome) = open(instance.start("?platform=windows"));
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
        desk.shows(400, 330, "#ffffff");
        assert!(super::super::win_apps::attach("web", "v1"));
        desk.shows(400, 330, "#00ff00");
        desk.shows(44, 104, "#ffffff");
        desk.channel.send("dialog", json!(true)).unwrap();
        desk.shows(400, 300, "#ff0000");
        desk.channel.send("dialog", json!(false)).unwrap();
        desk.shows(400, 300, "#00ff00");

        // Its text field, where the page has it.
        desk.click(160, 132);
        until("the page has the keyboard", || app.focused.get());
        key(VK_A);
        until("the page hears the key", || {
            script(&app, "i.value") == "\"a\""
        });
        LOST.take();
        desk.click(200, 132);
        assert!(app.focused.get());
        assert_eq!(LOST.take(), 0, "a click takes no keyboard away");
        // Pressed in the page, let go outside it: the page hears both.
        script(
            &app,
            "window.said=[];for(const t of ['mousedown','mouseup'])addEventListener(t,()=>said.push(t));0",
        );
        desk.point_at(400, 330);
        mouse(MOUSEEVENTF_LEFTDOWN, 0);
        desk.point_at(400, 30);
        mouse(MOUSEEVENTF_LEFTUP, 0);
        until("the page hears both", || {
            script(&app, "said") == r#"["mousedown","mouseup"]"#
        });
        assert!(desk.said.take().is_empty());

        // Another session starts with no cookie of this one.
        let mut other = instance.start("?platform=windows");
        other.session = "other".into();
        let (_other, outcome) = open(other);
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
        let heard = instance.heard.lock().unwrap();
        let consumes = heard.iter().filter(|(line, ..)| line.contains("/consume"));
        assert!(consumes.clone().all(|(_, cookie, _)| cookie.is_empty()));
        assert_eq!(consumes.count(), 2);
        assert!(heard.iter().all(|(line, ..)| !line.contains(TICKET)));
    });
}

/// The App's page gives way to nothing else: other addresses open outside
/// the app or nowhere.
#[test]
fn a_web_app_stays_on_its_page() {
    on_ui(|| {
        let _desk = Desk::new();
        let instance = Instance::new();
        let other = Instance::new();
        let out = &other.origin;
        LEFT.take();
        // Its script opens a window as it loads, with no click.
        let (app, _) = open(instance.start("?opens"));
        ENDED.take();
        // In no surface yet, a click by its script takes the user nowhere.
        for to in ["hatch://agent", &format!("{out}/a")] {
            script(
                &app,
                &format!("{{const a=document.createElement('a');a.href='{to}';a.click()}}0"),
            );
        }
        pump(500);
        nothing_left();
        shows(&app);
        let asked = |path: &str| instance.asked(path);
        let stays = |app: &WebApp| {
            pump(500);
            let page = format!("\"{}/app/plants/embed/?opens\"", instance.origin);
            assert_eq!(script(app, "location.href"), page);
        };
        script(&app, &format!("location.href='{out}/a';0"));
        until("the address opens outside", || {
            LEFT.with_borrow(|l| !l.is_empty())
        });
        assert_eq!(LEFT.take(), [format!("{out}/a")]);
        stays(&app);
        script(&app, &format!("location.href='{out}/a#part';0"));
        until("the address opens outside", || {
            LEFT.with_borrow(|l| !l.is_empty())
        });
        assert_eq!(LEFT.take(), [format!("{out}/a#part")]);
        stays(&app);
        script(&app, "location.href='mailto:someone@example.com';0");
        until("the mail app opens", || LEFT.with_borrow(|l| !l.is_empty()));
        assert_eq!(LEFT.take(), ["mailto:someone@example.com"]);
        stays(&app);
        script(&app, "location.href='hatch://agent';0");
        until("the link opens", || LEFT.with_borrow(|l| !l.is_empty()));
        assert_eq!(LEFT.take(), ["hatch://agent"]);
        stays(&app);
        // What Windows would open, but no app has as its link.
        let run = [
            r"shell:System\\calc.exe",
            r"c:\\windows\\system32\\calc.exe",
            "search-ms:query=x",
            "ms-msdt:/id",
        ];
        for url in run {
            script(&app, &format!("location.href='{url}';0"));
            script(&app, &format!("open('{url}');0"));
            script(
                &app,
                &format!("{{const a=document.createElement('a');a.href='{url}';a.click()}}0"),
            );
        }
        stays(&app);
        nothing_left();
        let taken = Scheme::new("web");
        script(&app, &format!("location.href='{}:plants';0", taken.0));
        until("the other app opens", || {
            LEFT.with_borrow(|l| !l.is_empty())
        });
        assert_eq!(LEFT.take(), [format!("{}:plants", taken.0)]);
        stays(&app);
        // Another page of the instance opens in Hatch, once. The page sends
        // itself there, but WebView2 calls that a click, as for seconds after
        // one: see below.
        script(&app, "location.href='/apps';0");
        until("the page opens", || LEFT.with_borrow(|l| !l.is_empty()));
        stays(&app);
        assert_eq!(LEFT.take(), ["hatch:apps"]);
        // Once the browser says that the click has worn off, it stays. The page
        // tells the instance as it goes: a script from here would be a click.
        script(
            &app,
            "const worn=setInterval(()=>{if(navigator.userActivation.isActive)return;clearInterval(worn);fetch('went');location.href='/apps'},100);0",
        );
        until("the click wears off", || asked("/embed/went") > 0);
        stays(&app);
        nothing_left();
        // One that may be a file is asked for as a file, once, which no host
        // saves here.
        script(&app, "location.href='/api/app/plants/report';0");
        stays(&app);
        assert_eq!((asked("/apps"), asked("/api/app/")), (0, 1));
        // What a script run from here does counts as the user's, as after a
        // click: a window it opens is, a frame's own address is not.
        nothing_left();
        for (kind, to) in [
            ("iframe", "src=url"),
            ("iframe", "src=url+'#part'"),
            ("object", "data=url"),
            ("embed", "src=url"),
            // The instance sends it on.
            ("iframe", "src='/app/plants/embed/leaves?'+url"),
            ("iframe", "src='/app/plants/embed/leaves?'+url+'#part'"),
        ] {
            script(
                &app,
                &format!(
                    "{{const url='{out}/c',f=document.createElement('{kind}');f.{to};document.body.append(f)}}0"
                ),
            );
            stays(&app);
            nothing_left();
        }
        assert_eq!(asked("/leaves"), 2);
        // Frames that go to one address at once.
        script(
            &app,
            &format!(
                "for(let i=0;i<4;i++){{const f=document.createElement('iframe');f.src='{out}/c';document.body.append(f)}}0"
            ),
        );
        stays(&app);
        nothing_left();
        assert!(other.heard.lock().unwrap().is_empty());
        script(&app, &format!("open('{out}/b');0"));
        until("the window opens outside", || {
            LEFT.with_borrow(|l| !l.is_empty())
        });
        stays(&app);
        assert_eq!(LEFT.take(), [format!("{out}/b")]);
        // A link in a frame, and in a frame of that frame: both go on
        // showing what they do.
        script(
            &app,
            &format!(
                "const g=document.createElement('iframe');g.srcdoc='<a href={out}/d>d</a><iframe srcdoc=\"<a href={out}/d>d</a>\"></iframe>';document.body.append(g);0"
            ),
        );
        for frame in ["g", "g.contentDocument?.querySelector('iframe')"] {
            let link = format!("{frame}?.contentDocument?.querySelector('a')");
            let shows = format!("!!{link}");
            until(&format!("{frame} shows"), || script(&app, &shows) == "true");
            script(&app, &format!("{link}.click();0"));
            until("the link opens outside", || {
                LEFT.with_borrow(|l| !l.is_empty())
            });
            stays(&app);
            assert_eq!(LEFT.take(), [format!("{out}/d")]);
            assert_eq!(script(&app, &shows), "true");
        }
        assert!(ENDED.take().is_empty());
        // Nothing asked for what was refused.
        assert!(other.heard.lock().unwrap().is_empty());
        // Its sign-in ended.
        script(&app, "location.href='/login';0");
        until("the session ends", || ENDED.with_borrow(|e| !e.is_empty()));
        assert_eq!(ENDED.take(), [("web".to_owned(), Ended::Closed)]);
    });
}

/// What the view draws where its page has not drawn.
fn ground(app: &WebApp) -> COREWEBVIEW2_COLOR {
    let mut color = COREWEBVIEW2_COLOR::default();
    let controller = app.view().unwrap().controller.clone();
    // SAFETY: a WebView2 call on the live controller.
    unsafe {
        controller
            .cast::<ICoreWebView2Controller2>()
            .and_then(|view| view.DefaultBackgroundColor(&mut color))
            .unwrap();
    }
    color
}

/// The page is told the window's ground, whatever the system is set to.
#[test]
fn a_page_is_dark_on_a_dark_ground() {
    use crate::platform::win::show_ground;
    use hatch_desktop_core::ground::Ground;
    on_ui(|| {
        let _desk = Desk::new();
        let ground = |color: &str| {
            let theme = json!({ "cssVars": { "light": { "background": color } } });
            let ground = Ground::of(&theme);
            show_ground(ground, ground);
        };
        let dark = |app: &WebApp| script(app, "matchMedia('(prefers-color-scheme: dark)').matches");
        ground("#101820");
        let instance = Instance::new();
        let (app, _outcome) = open(instance.start(""));
        until("dark from the start", || dark(&app) == "true");
        script(&app, "window.before=1;location.reload();0");
        until("the page loads again", || {
            script(&app, "!window.before&&document.readyState=='complete'") == "true"
        });
        assert_eq!(dark(&app), "true");
        ground("#edebe6");
        until("light again", || dark(&app) == "false");
    });
}

/// A page of the instance moves by its own routing, which loads nothing:
/// what the platform UI has a screen for opens there, and the sign-in page
/// ends the session.
#[test]
fn a_page_of_the_instance_moves_between_pages() {
    on_ui(|| {
        let _desk = Desk::new();
        let instance = Instance::new();
        let at = |app: &WebApp, path: &str| {
            let address = format!("\"{}{path}\"", instance.origin);
            until(path, || script(app, "location.href") == address);
        };
        let ends = || {
            until("the session ends", || ENDED.with_borrow(|e| !e.is_empty()));
            assert_eq!(ENDED.take(), [("web".to_owned(), Ended::Closed)]);
            stop_session("web");
        };
        LEFT.take();
        ENDED.take();
        let (app, outcome) = open(instance.page("/settings"));
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
        shows(&app);
        assert!(script(&app, "navigator.userAgent").ends_with(" HatchPage/1\""));
        // Nothing white shows before the page's first frame.
        assert_eq!(ground(&app).A, 0);
        script(&app, "history.pushState(0,'','/settings/users');0");
        // Another page takes this one's place, a new window's too.
        script(&app, "open('/executions');0");
        at(&app, "/executions");
        assert_eq!(instance.asked("/executions"), 1);
        nothing_left();
        script(&app, "history.pushState(0,'','/app/plants#/a');0");
        until("the link opens", || LEFT.with_borrow(|l| !l.is_empty()));
        assert_eq!(LEFT.take(), ["hatch:app/plants#/a"]);
        at(&app, "/executions");
        // A redirect there opens it once, and the page stays.
        script(&app, "location.href='/executions/leaves?/app/plants';0");
        until("the link opens", || LEFT.with_borrow(|l| !l.is_empty()));
        pump(500);
        assert_eq!(LEFT.take(), ["hatch:app/plants"]);
        at(&app, "/executions");
        assert!(ENDED.take().is_empty());
        script(&app, "history.pushState(0,'','/login');0");
        ends();

        // Nothing to go back to, the sign-in neither.
        let (app, _) = open(instance.page("/settings"));
        // Until the page adds an entry itself, its first one too.
        script(&app, "history.pushState(0,'','/cli/authorize');0");
        at(&app, "/settings");
        assert!(ENDED.take().is_empty());
        script(&app, "history.replaceState(0,'','/cli/authorize');0");
        ends();

        let (app, _) = open(instance.start(""));
        assert!(!script(&app, "navigator.userAgent").contains("HatchPage"));
        assert_eq!(ground(&app).A, 255);
    });
}

/// An App whose page does not load does not open, and one whose page
/// crashes ends.
#[test]
fn a_web_app_that_fails_says_so() {
    on_ui(|| {
        let _desk = Desk::new();
        let instance = Instance::new();
        let failure = |start: WebStart| {
            let (_, outcome) = open(start);
            stop_session("web");
            let outcome = outcome.lock().unwrap().take().unwrap();
            outcome.unwrap_err()
        };
        assert!(failure(instance.start("missing")).contains("404"));
        for led in [
            "away",
            "leaves?https://sign-in.example.test/",
            // There already, and still loading.
            "sent",
        ] {
            assert!(failure(instance.start(led)).starts_with("page_refused: "));
        }
        for ticket in [LED, PROXY] {
            let mut led = instance.start("");
            led.handoff.ticket = ticket.into();
            assert!(failure(led).starts_with("page_refused: "));
        }
        assert_eq!(LEFT.take(), [""; 0], "no browser opens");
        // The page that is there and asks to go elsewhere stays.
        let (_, outcome) = open(instance.start("goes"));
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
        stop_session("web");
        ENDED.take();
        assert!(failure(instance.start("leaves?/login")).contains("sign in"));
        assert!(ENDED.take().is_empty(), "no session ended");
        let mut refused = instance.start("");
        refused.handoff.ticket = "another-ticket-0123456789".into();
        // The instance answers a page of its own, which is not the
        // completion page.
        refused.handoff.consume_url = format!("{}/app/plants/embed/missing", instance.origin);
        refused.handoff.completion_url = refused.handoff.consume_url.clone();
        assert!(failure(refused).contains("sign in"));
        ENDED.take();

        let (app, outcome) = open(instance.start(""));
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
        let web = app.view().unwrap().web.clone();
        let done =
            webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| {
                Ok(())
            }));
        // SAFETY: a WebView2 call on the live view.
        unsafe {
            web.CallDevToolsProtocolMethod(w!("Page.crash"), w!("{}"), &done)
                .unwrap();
        }
        until("the session ends", || ENDED.with_borrow(|e| !e.is_empty()));
        assert_eq!(ENDED.take(), [("web".to_owned(), Ended::Crashed)]);
        // Stopping what crashed, and starting over.
        stop_session("web");
        let (_app, outcome) = open(instance.start(""));
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
    });
}

/// The browser fetches a download on after its App closed: gone, it takes
/// the download with it, and the next App starts another.
#[test]
fn a_download_ends_with_the_browser_after_its_app_closed() {
    on_ui(|| {
        let _desk = Desk::new();
        let instance = Instance::new();
        let folder = tempfile::tempdir().unwrap();
        let io = tokio::runtime::Runtime::new().unwrap();
        let host = host_in(folder.path(), &instance.origin, &io);
        take_host(Arc::downgrade(&host));
        let (app, _) = open(instance.start(""));
        let told = answers_dialogs();
        let view = app.view().unwrap();
        script(&app, "location.href='/api/app/plants/endless';0");
        until("the download begins", || view.saves.get() == 1);
        stop_session("web");
        drop(app);
        pump(500);
        assert_eq!(view.saves.get(), 1);
        // SAFETY: WebView2 and process calls on the live view's browser; the
        // handle is closed here.
        unsafe {
            let mut browser = 0;
            view.web.BrowserProcessId(&mut browser).unwrap();
            let browser = OpenProcess(PROCESS_TERMINATE, false, browser).unwrap();
            TerminateProcess(browser, 1).unwrap();
            let _ = CloseHandle(browser);
        }
        until("the download ends", || view.saves.get() == 0);
        until("the user is told", || told.load(Ordering::SeqCst) == 1);
        let (_app, outcome) = open(instance.start(""));
        assert_eq!(*outcome.lock().unwrap(), Some(Ok(())));
    });
}

/// Screen readers find what a page has.
#[test]
fn a_page_is_read_out() {
    on_ui(|| {
        let desk = Desk::new();
        let instance = Instance::new();
        let (_app, _) = open(instance.start(""));
        super::super::win_apps::attach("web", "v1");
        desk.shows(400, 330, "#00ff00");
        assert!(desk.reads_out("Leaf"));
        stop_session("web");
        assert!(!desk.reads_out("Leaf"));
    });
}

/// Reads the clipboard into `r`.
const READS: &str = "window.r='';navigator.clipboard.readText()\
    .then((text)=>{r='read '+text},(e)=>{r=e.name+': '+e.message});0";

/// Puts what [`has_read`] expects in the clipboard.
fn copy() {
    let copies = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", "Set-Clipboard copied"])
        .status();
    assert!(copies.unwrap().success());
}

#[track_caller]
fn has_read(app: &WebApp) -> bool {
    let mut said = String::new();
    until("the page hears whether it may read", || {
        said = script(app, "window.r");
        said != "\"\""
    });
    // Chromium gives an empty text where it takes the page to have no right.
    let read = said == "\"read copied\"";
    assert!(read || said.contains("NotAllowed"), "{said}");
    read
}

/// The user allows a page to read the clipboard, and it reads at once,
/// however long they took. A key that was meant for the page allows nothing.
#[test]
fn a_page_reads_the_clipboard_once_allowed() {
    copy();
    on_ui(|| {
        let desk = Desk::new();
        let instance = Instance::new();
        let (app, _) = open(instance.start(""));
        super::super::win_apps::attach("web", "v1");
        desk.shows(400, 330, "#00ff00");
        desk.click(160, 132);
        until("the page has the keyboard", || app.focused.get());
        // Held as the question comes, the key repeats in it.
        stroke(VK_RETURN, Default::default());
        let types = std::thread::spawn(|| {
            let wait = |ms| std::thread::sleep(Duration::from_millis(ms));
            let end = std::time::Instant::now() + Duration::from_secs(20);
            while dialog().is_none() && std::time::Instant::now() < end {
                wait(20);
            }
            // Typed on: these would go to Allow and press it.
            for key in [VK_TAB, VK_SPACE] {
                stroke(key, Default::default());
                stroke(key, KEYEVENTF_KEYUP);
            }
            for _ in 0..16 {
                stroke(VK_RETURN, Default::default());
                wait(50);
            }
            stroke(VK_RETURN, KEYEVENTF_KEYUP);
            wait(300);
            let waits = dialog().is_some();
            // Pressed in the dialog itself, it is Cancel's.
            stroke(VK_RETURN, Default::default());
            stroke(VK_RETURN, KEYEVENTF_KEYUP);
            waits
        });
        script(&app, READS);
        until("the keys are pressed", || types.is_finished());
        assert!(types.join().unwrap(), "typing answers nothing");
        assert!(!has_read(&app), "the page may not read");
        desk.click(160, 132);
        // For 5 seconds after a click, a page may read without a permission.
        in_dialogs(vec![Box::new(|dialog| {
            std::thread::sleep(Duration::from_secs(6));
            press(IDOK)(dialog);
        })]);
        script(&app, READS);
        assert!(has_read(&app));
        // Not asked again.
        script(&app, READS);
        assert!(has_read(&app));
    });
}

/// A finger's press in the middle of `button`, lifted `after` that long.
fn finger(button: RECT, after: Duration) {
    let mut contact = POINTER_TOUCH_INFO::default();
    contact.pointerInfo.pointerType = PT_TOUCH;
    contact.pointerInfo.ptPixelLocation = POINT {
        x: (button.left + button.right) / 2,
        y: (button.top + button.bottom) / 2,
    };
    let mut tell = |flags| {
        contact.pointerInfo.pointerFlags = flags;
        // SAFETY: input for the test's own desktop.
        unsafe { InjectTouchInput(&[contact]).unwrap() };
    };
    let touches = POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT;
    tell(POINTER_FLAG_DOWN | touches);
    let lifts = std::time::Instant::now() + after;
    while std::time::Instant::now() < lifts {
        std::thread::sleep(Duration::from_millis(50));
        // One that says nothing for a while is taken away.
        tell(POINTER_FLAG_UPDATE | touches);
    }
    tell(POINTER_FLAG_UP);
}

/// A page asks on the first press of a double click, with "Allow" coming up
/// where the second one goes: that one allows nothing, whether of a mouse or
/// of a finger, which presses only as it lifts. A press on the question the user has
/// seen does.
#[test]
fn a_press_meant_for_the_page_allows_nothing() {
    let click = |button: RECT| {
        let (x, y) = (
            (button.left + button.right) / 2,
            (button.top + button.bottom) / 2,
        );
        // SAFETY: input for the test's own desktop.
        unsafe { SetCursorPos(x, y).unwrap() };
        for _ in 0..2 {
            mouse(MOUSEEVENTF_LEFTDOWN, 0);
            mouse(MOUSEEVENTF_LEFTUP, 0);
        }
    };
    copy();
    // SAFETY: a plain call.
    unsafe { InitializeTouchInjection(1, TOUCH_FEEDBACK_NONE) }.unwrap();
    let tap = |button| finger(button, Duration::ZERO);
    // Down in the first half second, and up after it.
    let hold = |button| {
        std::thread::sleep(Duration::from_millis(250));
        finger(button, Duration::from_millis(350));
    };
    for (hasty, later) in [
        (click as fn(RECT), click as fn(RECT)),
        (tap, tap),
        (hold, tap),
    ] {
        on_ui(move || {
            let desk = Desk::new();
            let instance = Instance::new();
            let (app, _) = open(instance.start(""));
            super::super::win_apps::attach("web", "v1");
            desk.shows(400, 330, "#00ff00");
            desk.click(160, 132);
            let presses = std::thread::spawn(move || {
                let end = std::time::Instant::now() + Duration::from_secs(20);
                // SAFETY: plain queries.
                let shows = || dialog().filter(|d| unsafe { IsWindowVisible(*d) }.as_bool());
                while shows().is_none() && std::time::Instant::now() < end {
                    std::thread::sleep(Duration::from_millis(5));
                }
                let mut allow = RECT::default();
                // SAFETY: as above.
                unsafe {
                    let button = GetDlgItem(shows(), IDOK.0).unwrap();
                    GetWindowRect(button, &mut allow).unwrap();
                }
                hasty(allow);
                std::thread::sleep(Duration::from_millis(1200));
                let waits = dialog().is_some();
                later(allow);
                std::thread::sleep(Duration::from_millis(500));
                // The test ends all the same.
                if let Some(still) = dialog() {
                    press(IDCANCEL)(still);
                }
                waits
            });
            script(&app, READS);
            until("the button is pressed", || presses.is_finished());
            assert!(presses.join().unwrap(), "the hasty press answers nothing");
            assert!(has_read(&app), "the later one allows");
        });
    }
}

/// A page that reads the clipboard whenever it gets the keyboard, as it does
/// when a question closes, asks once and not without end.
#[test]
fn a_refused_page_asks_again_only_after_a_click() {
    on_ui(|| {
        let desk = Desk::new();
        let instance = Instance::new();
        let (app, _) = open(instance.start(""));
        super::super::win_apps::attach("web", "v1");
        desk.shows(400, 330, "#00ff00");
        desk.click(160, 132);
        until("the page has the keyboard", || app.focused.get());
        script(
            &app,
            &format!("window.f=0;addEventListener('focus',()=>{{f++;{READS}}});0"),
        );
        for _ in 0..2 {
            let asked = std::thread::spawn(|| {
                let mut asked = 0;
                let mut last = 0;
                for _ in 0..150 {
                    let shows = dialog().map_or(0, |dialog| dialog.0 as isize);
                    if shows != 0 && shows != last {
                        asked += 1;
                        on_main(Box::new(move || press(IDCANCEL)(HWND(shows as *mut _))));
                    }
                    last = shows;
                    std::thread::sleep(Duration::from_millis(20));
                }
                asked
            });
            script(&app, READS);
            until("the questions end", || asked.is_finished());
            assert_eq!(asked.join().unwrap(), 1);
            assert!(!has_read(&app));
            assert_ne!(script(&app, "f"), "0", "the page has the keyboard again");
            desk.click(160, 132);
        }
    });
}

/// A page the user reached with Tab and then clicked in keeps the keyboard,
/// and has it again in a window that was minimized.
#[test]
fn a_page_has_the_keyboard_again_after_a_minimized_window() {
    on_ui(|| {
        let desk = Desk::new();
        let instance = Instance::new();
        let (app, _) = open(instance.start(""));
        super::super::win_apps::attach("web", "v1");
        desk.channel.send("strip", json!(true)).unwrap();
        desk.shows(400, 80, "#00ffff");
        desk.shows(400, 330, "#00ff00");
        desk.click(400, 80);
        let tabs_in = (0..8).any(|_| {
            key(VK_TAB);
            app.focused.get()
        });
        assert!(tabs_in, "Tab goes into the page");
        desk.click(120, 132);
        assert!(app.focused.get(), "the page has the keyboard");
        // SAFETY: plain calls on our own window.
        unsafe {
            let _ = ShowWindow(desk.window, SW_MINIMIZE);
            pump(700);
            let _ = ShowWindow(desk.window, SW_RESTORE);
        }
        desk.shows(400, 330, "#00ff00");
        pump(500);
        key(VK_A);
        until("the page hears the key", || {
            script(&app, "i.value") == "\"a\""
        });
        // It still gives the keyboard back as it leaves.
        desk.channel.send("views", json!([])).unwrap();
        until("the platform UI has it", || {
            // SAFETY: a plain query.
            unsafe { GetFocus() == desk.ui.hwnd() }
        });
    });
}

/// A page's dialogs: answered by the user while the App is on show, and
/// dismissed when it is not.
#[test]
fn a_page_asks_the_user() {
    on_ui(|| {
        let desk = Desk::new();
        let instance = Instance::new();
        let (app, _) = open(instance.start(""));
        // Not on show: answered at once.
        assert_eq!(script(&app, "confirm('Sure?')"), "false");
        assert!(dialog().is_none());

        super::super::win_apps::attach("web", "v1");
        desk.shows(400, 330, "#00ff00");
        let given = |script: &str, steps: Vec<Step>| {
            let given = run_script(&app, script);
            in_dialogs(steps);
            until("the page went on", || given.borrow().is_some());
            given.take().unwrap()
        };
        assert_eq!(given("confirm('Sure?')", vec![press(IDOK)]), "true");
        assert_eq!(given("confirm('Sure?')", vec![press(IDCANCEL)]), "false");
        let two = given(
            "alert('One');alert('Two');7",
            vec![press(IDOK), press(IDOK)],
        );
        assert_eq!(two, "7");
        let name = given("prompt('Name?','Fern')", vec![press(IDOK)]);
        assert_eq!(name, "\"Fern\"");
        let types: Step = Box::new(|dialog| {
            // SAFETY: a window of this thread.
            unsafe {
                let field = GetDlgItem(Some(dialog), win_dialog::FIELD).unwrap();
                SetWindowTextW(field, w!("Moss")).unwrap();
            }
            press(IDOK)(dialog);
        });
        assert_eq!(given("prompt('Name?')", vec![types]), "\"Moss\"");
        assert_eq!(given("prompt('Name?')", vec![press(IDCANCEL)]), "null");

        // A long text, which can take the keyboard, does not.
        let (tells, told) = std::sync::mpsc::channel();
        let looks: Step = Box::new(move |dialog| {
            // SAFETY: plain queries of this thread's windows.
            let on = unsafe { GetFocus() == GetDlgItem(Some(dialog), IDOK.0).unwrap() };
            tells.send(on).unwrap();
            press(IDOK)(dialog);
        });
        given("alert('One line\\n'.repeat(200))", vec![looks]);
        assert!(told.recv().unwrap(), "OK has the keyboard");

        // Minimized: before the page asks, and just after.
        let minimize = |how| {
            // SAFETY: a plain call on our own window.
            let _ = unsafe { ShowWindow(desk.window, how) };
        };
        minimize(SW_MINIMIZE);
        assert_eq!(script(&app, "confirm('Sure?')"), "false");
        assert!(dialog().is_none());
        minimize(SW_RESTORE);
        let (tells, told) = std::sync::mpsc::channel();
        let _down = win_dialog::show(Dialog {
            title: "Plants".into(),
            text: "Sure?".into(),
            field: None,
            agree: "OK",
            cancels: true,
            guards: false,
            done: Box::new(move |answer| tells.send(answer).unwrap()),
        });
        minimize(SW_MINIMIZE);
        let mut answer = None;
        until("the question is answered", || {
            answer = told.try_recv().ok();
            answer.is_some()
        });
        assert_eq!(answer, Some(Answer::Unseen));
        assert!(dialog().is_none());
        minimize(SW_RESTORE);
        desk.shows(400, 330, "#00ff00");
        assert_eq!(given("confirm('Sure?')", vec![press(IDOK)]), "true");

        // The App left the screen while its page asked.
        let channel = desk.channel.clone();
        let leaves: Step = Box::new(move |_| channel.send("views", json!([])).unwrap());
        assert_eq!(given("confirm('Sure?')", vec![leaves]), "false");
        assert!(dialog().is_none());
        // And stopped while it did.
        desk.channel.send("views", json!(["v1"])).unwrap();
        desk.shows(400, 330, "#00ff00");
        let _asks = run_script(&app, "confirm('Sure?')");
        let (stops, stopped) = std::sync::mpsc::channel();
        in_dialogs(vec![Box::new(move |_| {
            stop_session("web");
            stops.send(()).unwrap();
        })]);
        until("the session stops", || stopped.try_recv().is_ok());
        until("the dialog goes", || dialog().is_none());
        assert!(win_dialog::free());
    });
}
