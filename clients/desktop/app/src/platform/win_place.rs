//! Where the window was when it last closed, and whether it was maximized.
//! macOS keeps the frame itself.

use serde::{Deserialize, Serialize};
use std::path::Path;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, IntersectRect, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL,
    MONITOR_FROM_FLAGS, MONITORINFO, MonitorFromRect,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SW_SHOWNORMAL, SetWindowPlacement,
    WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

/// In the system's own units: what one call gives, the other takes.
#[derive(Serialize, Deserialize)]
struct Place {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    maximized: bool,
}

fn placement() -> WINDOWPLACEMENT {
    WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    }
}

/// Writes to `file` where `window` is.
pub(super) fn keep(window: HWND, file: &Path) {
    let mut now = placement();
    // SAFETY: a structure of the size it names, for our own window.
    if let Err(error) = unsafe { GetWindowPlacement(window, &mut now) } {
        log::warn!("hatch: the window's place is not known: {error}");
        return;
    }
    let RECT {
        left,
        top,
        right,
        bottom,
    } = now.rcNormalPosition;
    // In the taskbar, it comes back as it was before.
    let maximized = now.showCmd == SW_SHOWMAXIMIZED.0 as u32
        || now.showCmd == SW_SHOWMINIMIZED.0 as u32 && now.flags.contains(WPF_RESTORETOMAXIMIZED);
    let place = Place {
        left,
        top,
        right,
        bottom,
        maximized,
    };
    let text = serde_json::to_vec(&place).expect("numbers");
    if let Err(error) = std::fs::write(file, text) {
        log::warn!("hatch: the window's place was not kept: {error}");
    }
}

/// The middle half of the title bar of a window at `place`, on the screen.
/// `place` counts from where `display`'s work area starts, which a taskbar at
/// the top or the left moves.
fn title_middle(place: RECT, display: &MONITORINFO) -> RECT {
    let (work, whole) = (display.rcWork, display.rcMonitor);
    let (right, down) = (work.left - whole.left, work.top - whole.top);
    let quarter = (place.right - place.left) / 4;
    RECT {
        left: place.left + right + quarter,
        top: place.top + down + 12,
        right: place.right + right - quarter,
        bottom: place.top + down + 13,
    }
}

/// The display that shows most of `area`.
fn display_of(area: &RECT, or: MONITOR_FROM_FLAGS) -> Option<MONITORINFO> {
    let mut display = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: queries with a rectangle that lives through them, and a
    // structure of the size it names; no display is an answer too.
    unsafe { GetMonitorInfoW(MonitorFromRect(area, or), &mut display) }
        .as_bool()
        .then_some(display)
}

/// `place`, or the corner of the nearest display when none shows any of the
/// middle half of its title bar (a display that is gone, or a taskbar over
/// it): the system moves only a window no display shows any of, and one whose
/// title bar shows no more than its end cannot be moved.
fn in_reach(place: RECT) -> RECT {
    let Some(display) = display_of(&place, MONITOR_DEFAULTTONEAREST) else {
        return place;
    };
    let title = title_middle(place, &display);
    let shows = display_of(&title, MONITOR_DEFAULTTONULL).is_some_and(|on| {
        // SAFETY: rectangles that live through the call.
        unsafe { IntersectRect(&mut RECT::default(), &title, &on.rcWork) }.as_bool()
    });
    if shows {
        return place;
    }
    // The display's corner, counted as `place` is: the work area's own.
    let RECT { left, top, .. } = display.rcMonitor;
    RECT {
        left,
        top,
        right: left + place.right - place.left,
        bottom: top + place.bottom - place.top,
    }
}

/// Shows `window` where `file` says; `false` when it says nothing.
pub(super) fn show(window: HWND, file: &Path) -> bool {
    let Some(place) = std::fs::read(file)
        .ok()
        .and_then(|text| serde_json::from_slice::<Place>(&text).ok())
        .filter(|place| place.left < place.right && place.top < place.bottom)
        // Far beyond any display: not what `keep` wrote.
        .filter(|place| {
            [place.left, place.top, place.right, place.bottom]
                .iter()
                .all(|edge| edge.unsigned_abs() < 1 << 24)
        })
    else {
        return false;
    };
    let mut then = placement();
    then.rcNormalPosition = in_reach(RECT {
        left: place.left,
        top: place.top,
        right: place.right,
        bottom: place.bottom,
    });
    then.showCmd = if place.maximized {
        SW_SHOWMAXIMIZED.0 as u32
    } else {
        SW_SHOWNORMAL.0 as u32
    };
    // Twice: on a display of another scale the first is followed by a resize
    // for that scale (`WM_DPICHANGED`), and the size kept already is of it.
    // SAFETY: a structure of the size it names, for our own window.
    (0..2).all(|_| unsafe { SetWindowPlacement(window, &then) }.is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::win_bench::{on_ui, pump};
    use windows::Win32::UI::WindowsAndMessaging::{
        CW_USEDEFAULT, CreateWindowExW, DestroyWindow, GetSystemMetrics, GetWindowRect, IsZoomed,
        SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_MINIMIZE,
        SWP_NOZORDER, SetWindowPos, ShowWindow, WS_OVERLAPPEDWINDOW,
    };
    use windows::core::w;

    /// A plain window with a frame.
    fn window() -> HWND {
        let (class, any) = (w!("STATIC"), CW_USEDEFAULT);
        // SAFETY: a window of this thread, of a class the system has.
        unsafe {
            CreateWindowExW(
                Default::default(),
                class,
                None,
                WS_OVERLAPPEDWINDOW,
                any,
                any,
                any,
                any,
                None,
                None,
                None,
                None,
            )
        }
        .unwrap()
    }

    /// A taskbar at the top or the left moves what the system counts from.
    #[test]
    fn the_title_bar_is_looked_for_where_it_is_on_the_screen() {
        let rect = |left, top, right, bottom| RECT {
            left,
            top,
            right,
            bottom,
        };
        let display = MONITORINFO {
            rcMonitor: rect(1000, 0, 2000, 800),
            rcWork: rect(1060, 40, 2000, 800),
            ..Default::default()
        };
        // Its title bar would be above the display without the taskbar.
        let middle = title_middle(rect(1100, -30, 1500, 300), &display);
        assert_eq!(middle, rect(1260, 22, 1460, 23));
    }

    #[test]
    fn the_window_opens_where_it_was() {
        on_ui(|| {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join("window.json");
            // SAFETY: plain calls on windows of this thread, here and below.
            let rect = |window: HWND| unsafe {
                let mut r = RECT::default();
                GetWindowRect(window, &mut r).unwrap();
                (r.left, r.top, r.right, r.bottom)
            };
            let zoomed = |window: HWND| unsafe { IsZoomed(window) }.as_bool();
            let close = |window: HWND| unsafe { DestroyWindow(window) }.unwrap();
            let first = window();
            assert!(!show(first, &file), "nothing kept yet");
            std::fs::write(&file, "{").unwrap();
            assert!(!show(first, &file), "nothing to read");
            for (left, top) in [(i32::MIN, 0), (0, i32::MAX - 1)] {
                let text = format!(
                    r#"{{"left":{left},"top":{top},"right":1,"bottom":{},"maximized":false}}"#,
                    i32::MAX
                );
                std::fs::write(&file, text).unwrap();
                assert!(!show(first, &file), "{left},{top}");
            }
            unsafe { SetWindowPos(first, None, 40, 30, 790, 580, SWP_NOZORDER) }.unwrap();
            let there = rect(first);
            keep(first, &file);
            close(first);

            let second = window();
            assert_ne!(rect(second), there);
            assert!(show(second, &file));
            pump(50);
            assert_eq!((rect(second), zoomed(second)), (there, false));

            // Maximized, then closed from the taskbar.
            unsafe {
                let _ = ShowWindow(second, SW_SHOWMAXIMIZED);
                let _ = ShowWindow(second, SW_MINIMIZE);
            }
            keep(second, &file);
            close(second);
            let third = window();
            assert!(show(third, &file));
            pump(50);
            assert!(zoomed(third));
            unsafe {
                let _ = ShowWindow(third, SW_SHOWNORMAL);
            }
            pump(50);
            assert_eq!(rect(third), there);
            close(third);

            // Half beside the display it is on, it stays. Partly, all but the
            // end of its title bar and wholly on one that is gone, it moves,
            // as it does with its title bar just under the work area (behind
            // a taskbar there).
            // SAFETY: plain queries.
            let [wide, x, y, all] = [
                SM_CXSCREEN,
                SM_XVIRTUALSCREEN,
                SM_YVIRTUALSCREEN,
                SM_CXVIRTUALSCREEN,
            ]
            .map(|of| unsafe { GetSystemMetrics(of) });
            let main = display_of(&RECT::default(), MONITOR_DEFAULTTONEAREST).unwrap();
            let under = main.rcWork.bottom - main.rcWork.top + main.rcMonitor.top;
            for (left, top, stays) in [
                (wide - 300, 40, true),
                (100, under - 10, false),
                (x + 100, y - 400, false),
                (x + all - 20, y + 40, false),
                (90_000, -90_000, false),
            ] {
                let place = Place {
                    left,
                    top,
                    right: left + 600,
                    bottom: top + 500,
                    maximized: false,
                };
                std::fs::write(&file, serde_json::to_vec(&place).unwrap()).unwrap();
                let fourth = window();
                assert!(show(fourth, &file));
                pump(50);
                let (x, y, right, bottom) = rect(fourth);
                // Counted as what was kept is, not from the screen's corner.
                let mut now = placement();
                // SAFETY: a structure of the size it names.
                unsafe { GetWindowPlacement(fourth, &mut now) }.unwrap();
                let at = (now.rcNormalPosition.left, now.rcNormalPosition.top);
                assert_eq!(at == (left, top), stays, "{left},{top}: {at:?}");
                let on = RECT {
                    left: x + 150,
                    top: y,
                    right: right - 150,
                    bottom: y + 1,
                };
                // SAFETY: a plain query.
                let display = unsafe { MonitorFromRect(&on, MONITOR_DEFAULTTONULL) };
                assert!(!display.is_invalid(), "{left},{top}: {x},{y}");
                assert_eq!((right - x, bottom - y), (600, 500));
                close(fourth);
            }
        });
    }
}
