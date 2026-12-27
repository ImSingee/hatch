//! An App's calls for sound and video, and what its engines hear.

use super::*;
use crate::media;
use crate::trust::tests::Keys;

fn call(start: &NativeStart, name: &str) -> Value {
    let (tx, rx) = mpsc::channel();
    let reply = Box::new(move |answer| tx.send(answer).unwrap());
    start.bridge.call(name, &json!({}), reply);
    rx.recv_timeout(Duration::from_secs(20)).unwrap()
}

#[test]
fn each_engine_plays_as_what_it_is_and_hears_of_its_own_app() {
    let fx = fixture();
    let serve = |app_id: &str, grants: Value| {
        fx.stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "view": {
                    "id": app_id, "slug": app_id, "name": "It", "currentDeploymentId": "d4",
                    "frontend": {
                        "runtime": "native", "packageBuild": 4, "nativeGrants": grants,
                    },
                } } }),
            ),
        );
    };
    let open = |app_id: &str| {
        let opened = fx.ask(json!({ "appId": app_id, "surface": "app" }));
        let start = fx.start_native();
        answer(&opened);
        start
    };
    let calls = || std::mem::take(&mut *fx.events.media.lock().unwrap());

    // One without the grant has no such call, and no picture.
    let keys = Keys::new();
    keys.serve_app(&fx.stub, "notes", 4);
    serve("notes", json!([]));
    let notes = open("notes");
    assert!(!notes.calls.contains(&media::PLAY));
    assert_eq!(notes.media, None);
    assert_eq!(call(&notes, media::PLAY)["code"], "ERR_ACCESS_DENIED");
    assert_eq!(fx.sessions.player_of(&notes.session), None);

    keys.serve_app(&fx.stub, "radio", 4);
    serve(
        "radio",
        json!([{ "capability": "media" }, { "capability": "menu-bar" }]),
    );
    let app = open("radio");
    let widget = fx.widget("radio", "p1");
    let card = fx.start_native();
    answer(&widget);
    let owner = app.media.clone().unwrap();
    assert_eq!(owner.app_id, "radio");
    let said = |start: &NativeStart| {
        assert_eq!(call(start, media::PLAY)["ok"], true);
        calls().remove(0)
    };
    // The user just opened it, sees it, and sees it no more.
    let play = |surface: &str| format!("radio hatch.native.media.play {surface}");
    assert_eq!(said(&app), play("App { in_front: true }"));
    let session = &app.session;
    fx.sessions.set_visible(&[session.clone()].into());
    assert_eq!(said(&app), play("App { in_front: true }"));
    assert_eq!(said(&card), play("Widget"));

    let hears = |each_second: bool| {
        fx.runner.sent.lock().unwrap().clear();
        let state = json!({ "status": "playing" });
        fx.sessions.media_changed(&owner, &state, each_second);
        let sent = std::mem::take(&mut *fx.runner.sent.lock().unwrap());
        let mut to: Vec<String> = Vec::new();
        for (session, name, data) in sent {
            assert_eq!((&*name, data), (media::EVENT, json!({ "state": state })));
            to.push(session);
        }
        to.sort();
        to
    };
    let mut both = vec![session.clone(), card.session.clone()];
    both.sort();
    assert_eq!(hears(false), both);
    assert_eq!(hears(true), [&**session], "on screen only");
    fx.sessions.set_visible(&HashSet::new());
    assert_eq!(said(&app), play("App { in_front: false }"));
    assert!(hears(true).is_empty());

    // An engine started for an action has no window. The App it closed is
    // still the one the user means.
    fx.sessions.close(session);
    assert_eq!(fx.sessions.player_of(session), Some(owner.clone()));
    let sessions = fx.sessions.clone();
    fx.runtime
        .spawn(async move { sessions.act("radio", "add").await });
    let action = fx.start_native();
    let host = action.grant["host"].to_string();
    assert!(host.contains(media::STATUS));
    assert_eq!(said(&action), play("Headless"));
    // Another account's App of this id is another one.
    let other = Owner {
        directory: "elsewhere".into(),
        ..owner.clone()
    };
    fx.runner.sent.lock().unwrap().clear();
    fx.sessions.media_changed(&other, &Value::Null, false);
    assert!(fx.runner.sent.lock().unwrap().is_empty());
}
