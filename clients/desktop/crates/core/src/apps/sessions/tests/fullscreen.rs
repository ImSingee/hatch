//! An App's calls for full screen.

use super::*;
use crate::trust::tests::Keys;

fn serve(fx: &Fixture, grants: Value) {
    fx.stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": "water", "slug": "water", "name": "Water", "currentDeploymentId": "d4",
                "frontend": { "runtime": "native", "packageBuild": 4, "nativeGrants": grants },
            } } }),
        ),
    );
}

fn call(start: &NativeStart, name: &str) -> Value {
    let (tx, rx) = mpsc::channel();
    let reply = Box::new(move |answer| tx.send(answer).unwrap());
    start.bridge.call(name, &json!({}), reply);
    rx.recv_timeout(Duration::from_secs(20)).unwrap()
}

#[test]
fn only_an_app_on_its_own_screen_that_holds_it_is_full_screen() {
    let fx = fixture();
    Keys::new().serve_app(&fx.stub, "water", 4);
    let asked = || std::mem::take(&mut *fx.runner.full.lock().unwrap());
    let held = json!([{ "capability": "fullscreen" }, { "capability": "menu-bar" }]);

    // One without the grant has no such call.
    serve(&fx, json!([]));
    let opened = fx.ask(json!({ "appId": "water", "surface": "app" }));
    let app = fx.start_native();
    answer(&opened);
    assert!(!app.calls.contains(&catalog::FULLSCREEN_ENTER));
    assert_eq!(
        call(&app, catalog::FULLSCREEN_ENTER)["code"],
        "ERR_ACCESS_DENIED"
    );
    fx.sessions.close(&app.session);

    serve(&fx, held);
    let opened = fx.ask(json!({ "appId": "water", "surface": "app" }));
    let app = fx.start_native();
    answer(&opened);
    assert!(app.calls.contains(&catalog::FULLSCREEN_ENTER));
    assert_eq!(call(&app, catalog::FULLSCREEN_ENTER)["code"], "needs_touch");
    assert_eq!(call(&app, catalog::FULLSCREEN_EXIT), json!({ "ok": true }));
    let session = &app.session;
    assert_eq!(
        asked(),
        [format!("{session} true"), format!("{session} false")]
    );

    // Attached, it takes the place of any other App, which a widget does not.
    let widget = fx.widget("water", "p1");
    let card = fx.start_native();
    answer(&widget);
    fx.sessions.attach(&card.session, "v1", Box::new(|_| {}));
    assert!(asked().is_empty());
    fx.sessions.attach(session, "v2", Box::new(|_| {}));
    assert_eq!(asked(), [format!("Unless({session:?})")]);

    // A widget, and an engine started for an action, have no screen.
    fx.sessions.close(session);
    let sessions = fx.sessions.clone();
    fx.runtime
        .spawn(async move { sessions.act("water", "add").await });
    for start in [card, fx.start_native()] {
        let host = start.grant["host"].to_string();
        assert!(host.contains("hatch.native.fullscreen."));
        assert!(start.calls.contains(&catalog::FULLSCREEN_ENTER));
        assert_eq!(
            call(&start, catalog::FULLSCREEN_ENTER)["code"],
            "not_in_front"
        );
        assert_eq!(call(&start, catalog::FULLSCREEN_EXIT)["ok"], true);
    }
    assert!(asked().is_empty());
}
