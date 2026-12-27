//! Files, links, the clipboard and sharing: whose they are, and when.

use super::*;
use crate::trust::tests::Keys;

fn call(start: &NativeStart, name: &str, args: Value) -> Value {
    let (tx, rx) = mpsc::channel();
    let reply = Box::new(move |answer| tx.send(answer).unwrap());
    start.bridge.call(name, &args, reply);
    rx.recv_timeout(Duration::from_secs(20)).unwrap()
}

#[test]
fn only_an_app_the_user_sees_reaches_out_of_its_window() {
    let fx = fixture();
    Keys::new().serve_app(&fx.stub, "water", 4);
    fx.stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": "water", "slug": "water", "name": "Water", "currentDeploymentId": "d4",
                "frontend": { "runtime": "native", "packageBuild": 4,
                              "nativeGrants": [{ "capability": "menu-bar" }] },
            } } }),
        ),
    );
    let link = || json!({ "url": "https://a.example/" });
    let opened = fx.ask(json!({ "appId": "water", "surface": "app" }));
    let app = fx.start_native();
    answer(&opened);
    let features = call(&app, "hatch.native.supports", json!({}));
    assert_eq!(features["device"], json!(FEATURES));
    // One that was not shown yet is not on screen either.
    let early = call(&app, "hatch.links.open", link());
    assert_eq!(early["code"], "not_in_front");
    fx.sessions
        .set_visible(&HashSet::from([app.session.clone()]));
    assert_eq!(call(&app, "hatch.links.open", link())["ok"], true);
    let text = json!({ "text": "a" });
    assert_eq!(call(&app, "hatch.clipboard.write", text)["ok"], true);
    let handed = || fx.events.handed.lock().unwrap().clone();
    assert_eq!(handed(), ["https://a.example/", "a"]);
    // The test's system has no share sheet.
    let share = call(&app, "hatch.share.open", json!({ "text": "a" }));
    assert_eq!(share["code"], "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM");

    let widget = fx.widget("water", "p1");
    let card = fx.start_native();
    answer(&widget);
    fx.sessions.close(&app.session);
    let sessions = fx.sessions.clone();
    fx.runtime
        .spawn(async move { sessions.act("water", "add").await });
    let acting = fx.start_native();
    let both = [card.session.clone(), acting.session.clone()];
    fx.sessions.set_visible(&HashSet::from(both));
    for start in [card, acting] {
        let features = call(&start, "hatch.native.supports", json!({}));
        assert_eq!(features["device"], json!([]));
        for name in DEVICE_CALLS {
            assert!(!start.calls.contains(&name));
            assert_eq!(call(&start, name, link())["code"], "unimplemented");
        }
    }
    assert_eq!(handed().len(), 2);
}

const FEATURES: [&str; 3] = ["files", "links", "clipboard"];
