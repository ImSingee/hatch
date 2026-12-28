//! AppKit and WebKit run on the main thread, which the test harness gives to
//! no test: a check there runs in this program started again, before `main`.

use nsh_platform_macos::objc2::MainThreadMarker;

const CHECK: &str = "HATCH_TEST_ON_MAIN_THREAD";
type Check = (&'static str, fn(MainThreadMarker));
const CHECKS: [Check; 16] = [
    (
        "an app is full screen",
        super::macos_fullscreen::tests::an_app_is_full_screen,
    ),
    (
        "the window follows a change of mind",
        super::macos_fullscreen::tests::the_window_follows_a_change_of_mind,
    ),
    (
        "the app keeps its place",
        super::macos_fullscreen::tests::the_app_keeps_its_place,
    ),
    (
        "a touch is the app's own",
        super::macos_fullscreen::tests::a_touch_is_the_apps_own,
    ),
    (
        "the note is over what the app shows",
        super::macos_fullscreen::tests::the_note_is_over_what_the_app_shows,
    ),
    (
        "a text field keeps the keyboard",
        super::macos_fullscreen::tests::a_text_field_keeps_the_keyboard,
    ),
    (
        "a page leaves for a screen",
        super::macos_apps::tests::a_page_leaves_for_a_screen,
    ),
    (
        "an App led elsewhere does not open",
        super::macos_apps::tests::an_app_led_elsewhere_does_not_open,
    ),
    (
        "an action runs with no window",
        super::macos_apps::tests::an_action_runs_with_no_window,
    ),
    (
        "a menu is pressed",
        super::macos_menu_bar::tests::a_menu_is_pressed,
    ),
    ("a queue plays", super::macos_media::tests::a_queue_plays),
    (
        "a file that does not come fails",
        super::macos_media::tests::a_file_that_does_not_come_fails,
    ),
    (
        "the display stays on for a video",
        super::macos_media::tests::the_display_stays_on_for_a_video,
    ),
    (
        "a worker waits for nothing",
        super::macos_media::tests::a_worker_waits_for_nothing,
    ),
    (
        "one picture is read at a time",
        super::macos_media::tests::one_picture_is_read_at_a_time,
    ),
    (
        "a quiet Hatch appears",
        super::macos_quiet::tests::a_quiet_hatch_appears,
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
