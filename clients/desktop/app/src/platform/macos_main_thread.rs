//! AppKit and WebKit run on the main thread, which the test harness gives to
//! no test: a check there runs in this program started again, before `main`.

use nsh_platform_macos::objc2::MainThreadMarker;

const CHECK: &str = "HATCH_TEST_ON_MAIN_THREAD";
type Check = (&'static str, fn(MainThreadMarker));
const CHECKS: [Check; 3] = [
    (
        "a page leaves for a screen",
        super::macos_apps::tests::a_page_leaves_for_a_screen,
    ),
    (
        "an App led elsewhere does not open",
        super::macos_apps::tests::an_app_led_elsewhere_does_not_open,
    ),
    (
        "a menu is pressed",
        super::macos_menu_bar::tests::a_menu_is_pressed,
    ),
];

/// Runs the check `name` of [`CHECKS`].
pub(super) fn run(name: &str) {
    let run = std::process::Command::new(std::env::current_exe().unwrap())
        .env(CHECK, name)
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&run.stderr);
    assert!(run.status.success(), "{said}");
    assert_eq!(String::from_utf8_lossy(&run.stdout), "checked\n");
}

#[used]
#[unsafe(link_section = "__DATA,__mod_init_func")]
static BEFORE_MAIN: extern "C" fn() = {
    extern "C" fn before_main() {
        let Ok(name) = std::env::var(CHECK) else {
            return;
        };
        let mtm = MainThreadMarker::new().unwrap();
        let run = std::panic::catch_unwind(|| {
            let check = CHECKS.iter().find(|(it, _)| *it == name);
            check.expect("a check").1(mtm);
        });
        println!("checked");
        std::process::exit(run.is_err().into());
    }
    before_main
};
