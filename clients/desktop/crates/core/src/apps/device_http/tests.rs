//! No test here listens on an address others can reach: only on 127.0.0.1.

use super::*;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use std::collections::BTreeMap;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

const REQUESTS: &str =
    include_str!("../../../../../../../clients/phone-core/fixtures/device-http/requests.json");
const ANSWERS: &str =
    include_str!("../../../../../../../clients/phone-core/fixtures/device-http/answers.json");

const HERE: Ipv4Addr = Ipv4Addr::LOCALHOST;

/// What an App and its host hear.
#[derive(Debug, PartialEq)]
enum Heard {
    Request(Value),
    Changed(Value),
    Listens(bool),
    Left(String),
    Silent,
}

struct Hears(mpsc::UnboundedSender<Heard>);

impl Outside for Hears {
    fn request(&self, request: Value) {
        let _ = self.0.send(Heard::Request(request));
    }
    fn left(&self, id: &str) {
        let _ = self.0.send(Heard::Left(id.to_owned()));
    }
    fn silent(&self) {
        let _ = self.0.send(Heard::Silent);
    }
    fn changed(&self, state: Value) {
        let _ = self.0.send(Heard::Changed(state));
    }
    fn listens(&self, listens: bool) {
        let _ = self.0.send(Heard::Listens(listens));
    }
}

struct Fixture {
    server: Arc<Server>,
    servers: Arc<Servers>,
    heard: mpsc::UnboundedReceiver<Heard>,
    places: Arc<Mutex<Vec<Place>>>,
    _dir: tempfile::TempDir,
}

/// A server of an App on screen, on a device in the network of 127.0.0.1.
fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let places = Arc::new(Mutex::new(vec![Place::new(HERE, Ipv4Addr::BROADCAST)]));
    let now = places.clone();
    let servers = Servers::new(
        tokio::runtime::Handle::current(),
        Box::new(move || now.lock().unwrap().clone()),
        Keys::new(dir.path().join(keys::FILE)),
    );
    let (sender, heard) = mpsc::unbounded_channel();
    let server = Server::new("app1", servers.clone(), true, Box::new(Hears(sender)));
    Fixture {
        server,
        servers,
        heard,
        places,
        _dir: dir,
    }
}

const LINK: Wish = Wish {
    access: Access::Link,
    background: false,
    port: None,
};
const OPEN: Wish = Wish {
    access: Access::Open,
    ..LINK
};

impl Server {
    async fn start(self: &Arc<Self>, wish: Wish) -> Result<Value, String> {
        self.begin(wish)?;
        self.settled().await
    }
}

impl Fixture {
    async fn next(&mut self) -> Heard {
        let heard = tokio::time::timeout(Duration::from_secs(10), self.heard.recv());
        let heard = heard.await.expect("the App hears of it");
        heard.expect("the server stands")
    }

    async fn request(&mut self) -> Value {
        loop {
            if let Heard::Request(request) = self.next().await {
                return request;
            }
        }
    }

    /// The state after the next change of it.
    async fn changed(&mut self) -> Value {
        loop {
            if let Heard::Changed(state) = self.next().await {
                return state;
            }
        }
    }

    /// Answers every request with 200 from now on; gives back those heard.
    fn answers(&mut self) -> Arc<Mutex<Vec<Value>>> {
        let requests: Arc<Mutex<Vec<Value>>> = Arc::default();
        let (server, seen) = (self.server.clone(), requests.clone());
        let mut heard = std::mem::replace(&mut self.heard, mpsc::unbounded_channel().1);
        tokio::spawn(async move {
            while let Some(heard) = heard.recv().await {
                if let Heard::Request(request) = heard {
                    let id = request["requestId"].as_str().unwrap().to_owned();
                    seen.lock().unwrap().push(request);
                    server.respond(&id, answer(json!({ "status": 200, "body": "yes" })));
                }
            }
        });
        requests
    }
}

fn answer(given: Value) -> DeviceAnswer {
    DeviceAnswer::read(given.as_object().unwrap()).unwrap()
}

/// The status and the headers of an answer, by name in small letters, and
/// its body.
fn parse(answer: &[u8]) -> Option<(u16, BTreeMap<String, String>, Vec<u8>)> {
    let end = answer.windows(4).position(|four| four == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&answer[..end]).unwrap();
    let mut lines = head.split("\r\n");
    let status = lines.next()?.split(' ').nth(1)?.parse().ok()?;
    let headers = lines
        .map(|line| line.split_once(": ").unwrap())
        .map(|(name, value)| (name.to_ascii_lowercase(), value.to_owned()))
        .collect();
    Some((status, headers, answer[end + 4..].to_vec()))
}

/// Sends `request` to `address` and reads until the server closes.
async fn send(port: u16, request: &str) -> Vec<u8> {
    let mut stream = TcpStream::connect((HERE, port)).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut read = Vec::new();
    let _ = stream.read_to_end(&mut read).await;
    read
}

async fn get(port: u16, path: &str) -> u16 {
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    parse(&send(port, &request).await).unwrap().0
}

fn port(state: &Value) -> u16 {
    u16::try_from(state["port"].as_u64().unwrap()).unwrap()
}

#[derive(Deserialize)]
struct Requests {
    address: Ipv4Addr,
    port: u16,
    key: String,
    cases: Vec<RequestCase>,
}

#[derive(Deserialize)]
struct RequestCase {
    name: String,
    access: Option<String>,
    head: Vec<String>,
    repeat: Option<Repeat>,
    body: Option<Value>,
    expect: ExpectRequest,
}

#[derive(Deserialize)]
struct Repeat {
    times: usize,
    length: usize,
}

#[derive(Deserialize)]
struct ExpectRequest {
    status: u16,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    heard: Option<Value>,
}

#[tokio::test]
async fn it_lets_in_what_every_client_lets_in_and_nothing_else() {
    let requests: Requests = serde_json::from_str(REQUESTS).unwrap();
    let at = SocketAddrV4::new(requests.address, requests.port);
    for case in requests.cases {
        let name = &case.name;
        let mut fx = fixture();
        fx.servers
            .keys
            .set(json!({ "app1": { "key": requests.key } }));
        let heard = fx.answers();
        let (open, closing) = watch::channel(());
        {
            let mut state = fx.server.state();
            state.wish = Some(Wish {
                access: Access::read(case.access.as_deref().unwrap_or("link")).unwrap(),
                ..LINK
            });
            state.listening = Some(Listening {
                places: vec![],
                port: at.port(),
                accepts: vec![],
                _open: open,
            });
        }
        let mut sent: Vec<u8> = Vec::new();
        let pads = case.repeat.map(|repeat| {
            let value = "a".repeat(repeat.length);
            (0..repeat.times)
                .map(|n| format!("X-Pad-{n}: {value}"))
                .collect::<Vec<_>>()
        });
        for line in case.head.iter().chain(pads.iter().flatten()) {
            sent.extend(line.as_bytes());
            sent.extend(b"\r\n");
        }
        sent.extend(b"\r\n");
        match &case.body {
            None => {}
            Some(Value::String(body)) => sent.extend(body.as_bytes()),
            Some(body) => sent.extend(STANDARD.decode(body["base64"].as_str().unwrap()).unwrap()),
        }
        let (mut client, stream) = tokio::io::duplex(1024 * 1024);
        let from = Ipv4Addr::new(192, 168, 1, 40);
        let serving = tokio::spawn(serve::connection(
            fx.server.clone(),
            stream,
            from,
            at,
            closing,
        ));
        client.write_all(&sent).await.unwrap();
        let mut answer = Vec::new();
        let (status, headers) = loop {
            let mut part = [0; 4096];
            let read = client.read(&mut part).await.unwrap();
            answer.extend(&part[..read]);
            if let Some((status, headers, _)) = parse(&answer) {
                break (status, headers);
            }
            assert_ne!(read, 0, "{name}: no answer");
        };
        assert_eq!(status, case.expect.status, "{name}");
        for (header, value) in &case.expect.headers {
            assert_eq!(headers.get(header), Some(value), "{name}: {header}");
        }
        let mut heard = std::mem::take(&mut *heard.lock().unwrap());
        for request in &mut heard {
            assert_eq!(request["from"], json!(from.to_string()), "{name}");
            let request = request.as_object_mut().unwrap();
            let access = case.access.as_deref().unwrap_or("link");
            assert_eq!(request.remove("access"), Some(json!(access)), "{name}");
            request.remove("requestId");
            request.remove("from");
        }
        assert_eq!(heard, Vec::from_iter(case.expect.heard), "{name}");
        serving.abort();
    }
}

#[derive(Deserialize)]
struct Answers {
    cases: Vec<AnswerCase>,
}

#[derive(Deserialize)]
struct AnswerCase {
    name: String,
    given: Value,
    expect: ExpectAnswer,
}

#[derive(Deserialize)]
struct ExpectAnswer {
    #[serde(default)]
    refused: bool,
    status: Option<u16>,
    #[serde(default)]
    headers: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    without: Vec<String>,
    body: Option<String>,
}

#[test]
fn it_lets_out_of_an_answer_what_every_client_lets_out() {
    let answers: Answers = serde_json::from_str(ANSWERS).unwrap();
    for case in answers.cases {
        let (name, expect) = (&case.name, case.expect);
        let read = DeviceAnswer::read(case.given.as_object().unwrap());
        assert_eq!(read.is_err(), expect.refused, "{name}");
        let Ok(answer) = read else { continue };
        assert_eq!(Some(answer.status.as_u16()), expect.status, "{name}");
        for (header, values) in &expect.headers {
            let found: Vec<_> = answer.headers.get_all(header).iter().collect();
            assert_eq!(found, Vec::from_iter(values), "{name}: {header}");
        }
        for header in &expect.without {
            assert!(!answer.headers.contains_key(header), "{name}: {header}");
        }
        assert_eq!(Some(STANDARD.encode(answer.body)), expect.body, "{name}");
    }
    let long = json!({ "status": 200, "body": "a".repeat(check::MAX_ANSWER + 1) });
    assert!(DeviceAnswer::read(long.as_object().unwrap()).is_err());
}

#[tokio::test]
async fn a_server_ends_at_once_and_comes_back_on_its_port_with_its_key() {
    let mut fx = fixture();
    let state = fx.server.start(LINK).await.unwrap();
    let port = port(&state);
    let link = state["link"].as_str().unwrap().to_owned();
    let path = link
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .unwrap();
    assert_eq!(
        state["addresses"],
        json!([format!("http://127.0.0.1:{port}")])
    );
    fx.answers();
    assert_eq!(get(port, path).await, 200);
    assert_eq!(get(port, "/").await, 401);

    fx.server.stop();
    assert_eq!(fx.server.said()["running"], json!(false));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(TcpStream::connect((HERE, port)).await.is_err());

    // Though the system still waits for the connections of before.
    let again = fx.server.start(LINK).await.unwrap();
    assert_eq!(again["link"], json!(link));

    // A new key: the link given away is worth nothing.
    let renewed = fx.server.renew().unwrap();
    assert_ne!(renewed["link"], json!(link));
    assert_eq!(get(port, path).await, 401);
    // Nor is the cookie a browser got for it, which others may have seen.
    let with_cookie = async |link: &Value| {
        let (_, key) = link.as_str().unwrap().split_once("key=").unwrap();
        let cookie = format!("Cookie: hatch-{port}={key}\r\n");
        let head = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{cookie}");
        let head = format!("{head}Connection: close\r\n\r\n");
        parse(&send(port, &head).await).unwrap().0
    };
    assert_eq!(with_cookie(&json!(link)).await, 401);
    assert_eq!(with_cookie(&renewed["link"]).await, 200);
}

#[tokio::test]
async fn it_takes_no_port_from_a_program_that_listens() {
    let fx = fixture();
    let other = std::net::TcpListener::bind((HERE, 0)).unwrap();
    let taken = other.local_addr().unwrap().port();
    let state = fx
        .server
        .start(Wish {
            port: Some(taken),
            ..LINK
        })
        .await
        .unwrap();
    assert_ne!(port(&state), taken);
}

/// Only here does a taken port take a while: elsewhere it is given up at
/// once, and no other start can come between.
#[cfg(unix)]
#[tokio::test]
async fn the_port_asked_for_last_is_the_one() {
    let fx = fixture();
    // The first one takes a while: a program that listens has its port.
    let other = std::net::TcpListener::bind((HERE, 0)).unwrap();
    let taken = other.local_addr().unwrap().port();
    let free = std::net::TcpListener::bind((HERE, 0)).unwrap();
    let wanted = free.local_addr().unwrap().port();
    drop(free);
    let on = |port| Wish {
        port: Some(port),
        ..LINK
    };
    fx.server.begin(on(taken)).unwrap();
    let server = fx.server.clone();
    let first = tokio::spawn(async move { server.settled().await });
    tokio::task::yield_now().await;
    let state = fx.server.start(on(wanted)).await.unwrap();
    assert_eq!(port(&state), wanted);
    assert_eq!(port(&first.await.unwrap().unwrap()), wanted);
}

/// What was let in without a key is not handed over once one is needed, nor
/// what came by a key that is none any more.
#[tokio::test]
async fn a_request_under_way_ends_with_what_let_it_in() {
    for renewed in [false, true] {
        let mut fx = fixture();
        let state = fx.server.start(if renewed { LINK } else { OPEN }).await;
        let state = state.unwrap();
        let (port, link) = (port(&state), state["link"].as_str().unwrap_or_default());
        let path = link
            .split_once("/?")
            .map_or("/".into(), |(_, key)| format!("/?{key}"));
        let mut stream = TcpStream::connect((HERE, port)).await.unwrap();
        let head = format!("POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}");
        let head = format!("{head}\r\nContent-Length: 6\r\n\r\nabc");
        stream.write_all(head.as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        if renewed {
            fx.server.renew().unwrap();
        } else {
            fx.server.start(LINK).await.unwrap();
        }
        let heard = fx.answers();
        let _ = stream.write_all(b"def").await;
        let mut read = Vec::new();
        let _ = stream.read_to_end(&mut read).await;
        let status = parse(&read).map(|(status, ..)| status);
        assert_ne!(status, Some(200), "renewed: {renewed}");
        assert!(!renewed || status == Some(401), "{status:?}");
        assert!(heard.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn it_waits_off_screen_unless_it_may_go_on() {
    let mut fx = fixture();
    let first = port(&fx.server.start(LINK).await.unwrap());
    fx.server.set_on_screen(false);
    loop {
        let state = fx.changed().await;
        if state["reason"] == json!("off-screen") {
            assert_eq!(state["link"], Value::Null);
            assert_eq!(state["running"], json!(true));
            break;
        }
    }
    fx.server.set_on_screen(true);
    assert_eq!(port(&fx.changed().await), first);

    let background = Wish {
        background: true,
        ..LINK
    };
    fx.server.start(background).await.unwrap();
    fx.server.set_on_screen(false);
    assert_eq!(fx.server.said()["reason"], Value::Null);
    assert_eq!(get(first, "/").await, 401);
}

#[tokio::test]
async fn one_everyone_may_ask_waits_for_the_user_in_a_network_they_did_not_see() {
    let mut fx = fixture();
    let background = Wish {
        background: true,
        ..OPEN
    };
    fx.server.start(background).await.unwrap();
    fx.server.set_on_screen(false);
    // The next network gives the same address.
    fx.server.network_changed(true);
    while fx.changed().await["reason"] != json!("network-changed") {}
    assert!(fx.server.state().listening.is_none());
    fx.server.set_on_screen(true);
    assert_eq!(fx.changed().await["reason"], Value::Null);

    // So does one the device goes to without being without any between them.
    let there = |network| vec![Place::new(HERE, Ipv4Addr::BROADCAST).in_network(network)];
    let go = |network| {
        *fx.places.lock().unwrap() = there(network);
        fx.server.network_changed(false);
    };
    fx.server.set_on_screen(false);
    // Which one it is may be known only later, and the same one is no other.
    go(Some(1));
    go(Some(1));
    assert_eq!(fx.server.said()["reason"], Value::Null);
    assert!(fx.server.is_open());
    go(Some(2));
    assert_eq!(fx.server.said()["reason"], "network-changed");
    assert!(!fx.server.is_open());
    fx.server.set_on_screen(true);
    fx.server.settled().await.unwrap();
    fx.server.set_on_screen(false);
    go(None);
    assert_eq!(fx.server.said()["reason"], "network-changed");
    fx.server.set_on_screen(true);
    fx.server.settled().await.unwrap();
    // Nor does the App's own next start hide it, heard of before the change.
    fx.server.network_changed(false);
    fx.server.set_on_screen(false);
    *fx.places.lock().unwrap() = there(Some(3));
    assert_eq!(
        fx.server.start(background).await.unwrap()["reason"],
        Value::Null
    );
    *fx.places.lock().unwrap() = there(Some(4));
    let state = fx.server.start(background).await.unwrap();
    assert_eq!(state["reason"], "network-changed");
    fx.server.set_on_screen(true);
    fx.server.settled().await.unwrap();

    // One with a key goes on there, after a while without any network.
    let background = Wish {
        background: true,
        ..LINK
    };
    fx.server.start(background).await.unwrap();
    fx.server.set_on_screen(false);
    let places = std::mem::take(&mut *fx.places.lock().unwrap());
    fx.server.network_changed(true);
    while fx.changed().await["reason"] != json!("no-network") {}
    *fx.places.lock().unwrap() = places;
    fx.server.network_changed(false);
    let state = fx.changed().await;
    assert_eq!(state["reason"], Value::Null);
    assert!(state["link"].is_string());
}

#[tokio::test]
async fn a_sender_from_elsewhere_gets_no_answer() {
    let fx = fixture();
    *fx.places.lock().unwrap() = vec![Place::far(HERE)];
    let port = port(&fx.server.start(OPEN).await.unwrap());
    let request = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    assert_eq!(send(port, &request).await, b"");
}

#[tokio::test]
async fn it_hands_the_app_only_so_many_requests_and_answers_those_left_as_it_ends() {
    let mut fx = fixture();
    let port = port(&fx.server.start(OPEN).await.unwrap());
    let mut waiting = Vec::new();
    for _ in 0..MAX_WAITING {
        waiting.push(tokio::spawn(get(port, "/")));
        fx.request().await;
    }
    assert_eq!(get(port, "/").await, 503);
    fx.server.stop();
    for request in waiting {
        assert_eq!(request.await.unwrap(), 503);
    }
}

/// The App goes on with a request whose sender left: it still counts. One that
/// closes only its sending side left too.
#[tokio::test]
async fn a_sender_who_left_makes_no_room_for_another_request() {
    let mut fx = fixture();
    fx.server.start(OPEN).await.unwrap();
    tokio::time::pause();
    let mut handed = Vec::new();
    let mut half = Vec::new();
    for count in 0..MAX_WAITING {
        let (mut client, at, _open) = pipe(&fx);
        let request = format!("GET / HTTP/1.1\r\nHost: {at}\r\n\r\n");
        client.write_all(request.as_bytes()).await.unwrap();
        let id = fx.request().await["requestId"].clone();
        if count % 2 == 0 {
            client.shutdown().await.unwrap();
            half.push(client);
        } else {
            drop(client);
        }
        // It hears that nobody waits.
        assert_eq!(fx.next().await, Heard::Left(id.as_str().unwrap().into()));
        handed.push(id);
    }
    let asks = async |fx: &Fixture| {
        let (mut client, at, open) = pipe(fx);
        let request = format!("GET / HTTP/1.1\r\nHost: {at}\r\n\r\n");
        client.write_all(request.as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        (client, open)
    };
    let refused = async |fx: &Fixture| {
        let (mut client, _open) = asks(fx).await;
        let mut read = vec![0; 1024];
        let read = tokio::time::timeout(Duration::from_secs(1), client.read(&mut read)).await;
        read.is_ok()
    };
    assert!(refused(&fx).await);

    // Not once the App is done with one, though nobody waits for that.
    let done = answer(json!({ "status": 200 }));
    assert!(!fx.server.respond(handed[0].as_str().unwrap(), done));
    let _asking = asks(&fx).await;
    fx.request().await;
    assert!(refused(&fx).await);

    // Nor for ever after an App that is never done.
    tokio::time::sleep(Duration::from_secs(120)).await;
    let _asking = asks(&fx).await;
    fx.request().await;
}

/// A slow App says something once nobody waits; one whose engine stopped says
/// nothing at all.
#[tokio::test]
async fn an_app_that_says_nothing_is_told_from_a_slow_one() {
    /// Why nobody waits any more.
    enum Gone {
        TimeUp,
        NetworkLeft,
        OtherAccess,
    }
    let ways = [Gone::TimeUp, Gone::NetworkLeft, Gone::OtherAccess];
    for (gone, speaks) in ways.iter().flat_map(|gone| [(gone, true), (gone, false)]) {
        let mut fx = fixture();
        fx.server.start(OPEN).await.unwrap();
        tokio::time::pause();
        let (mut client, at, _open) = pipe(&fx);
        let request = format!("GET / HTTP/1.1\r\nHost: {at}\r\n\r\n");
        client.write_all(request.as_bytes()).await.unwrap();
        fx.request().await;
        match gone {
            Gone::TimeUp => {}
            Gone::NetworkLeft => {
                fx.places.lock().unwrap().clear();
                fx.server.network_changed(true);
            }
            Gone::OtherAccess => fx.server.begin(LINK).unwrap(),
        }
        client.read_to_end(&mut Vec::new()).await.unwrap();
        if speaks {
            fx.server.heard();
        }
        tokio::time::sleep(Duration::from_secs(15)).await;
        let mut heard = Vec::new();
        while let Ok(next) = fx.heard.try_recv() {
            heard.push(next);
        }
        let count = |is: fn(&Heard) -> bool| heard.iter().filter(|&heard| is(heard)).count();
        assert_eq!(count(|it| matches!(it, Heard::Left(_))), 1);
        assert_eq!(count(|it| *it == Heard::Silent), usize::from(!speaks));
        tokio::time::resume();
    }
}

#[tokio::test]
async fn one_sender_has_only_so_many_connections() {
    let fx = fixture();
    let port = port(&fx.server.start(OPEN).await.unwrap());
    let mut open = Vec::new();
    for _ in 0..32 {
        open.push(TcpStream::connect((HERE, port)).await.unwrap());
    }
    assert_eq!(parse(&send(port, "").await).unwrap().0, 503);
    // Not of each App.
    let (sender, _heard) = mpsc::unbounded_channel();
    let other = Server::new("app2", fx.servers.clone(), true, Box::new(Hears(sender)));
    let other = self::port(&other.start(OPEN).await.unwrap());
    assert_eq!(parse(&send(other, "").await).unwrap().0, 503);
    drop(open);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut fx = fx;
    fx.answers();
    assert_eq!(get(port, "/").await, 200);
}

/// A connection over a pipe, in a time that passes by itself.
fn pipe(fx: &Fixture) -> (tokio::io::DuplexStream, SocketAddrV4, watch::Sender<()>) {
    let (client, stream) = tokio::io::duplex(1024);
    let at = SocketAddrV4::new(HERE, port(&fx.server.said()));
    let (open, closing) = watch::channel(());
    tokio::spawn(serve::connection(
        fx.server.clone(),
        stream,
        HERE,
        at,
        closing,
    ));
    (client, at, open)
}

#[tokio::test]
async fn nobody_waits_for_an_app_or_a_sender_for_ever() {
    let mut fx = fixture();
    fx.server.start(OPEN).await.unwrap();
    tokio::time::pause();

    // An App that never answers, and one whose answer comes too late.
    let (mut client, at, _open) = pipe(&fx);
    let request = format!("GET / HTTP/1.1\r\nHost: {at}\r\n\r\n");
    client.write_all(request.as_bytes()).await.unwrap();
    let id = fx.request().await["requestId"].clone();
    let began = tokio::time::Instant::now();
    let mut read = Vec::new();
    client.read_to_end(&mut read).await.unwrap();
    assert_eq!(parse(&read).unwrap().0, 504);
    assert!(began.elapsed() < Duration::from_secs(27));
    let late = answer(json!({ "status": 200 }));
    assert!(!fx.server.respond(id.as_str().unwrap(), late));

    // A sender that says nothing, half a request, or half a body.
    for said in [
        String::new(),
        "GET / HT".into(),
        format!("POST / HTTP/1.1\r\nHost: {at}\r\nContent-Length: 9\r\n\r\nabc"),
    ] {
        let (mut client, _, _open) = pipe(&fx);
        client.write_all(said.as_bytes()).await.unwrap();
        let began = tokio::time::Instant::now();
        let mut read = Vec::new();
        client.read_to_end(&mut read).await.unwrap();
        assert!(began.elapsed() < Duration::from_secs(27), "{said}");
        assert_ne!(parse(&read).map(|(status, ..)| status), Some(200), "{said}");
    }

    // One that hangs up: the App's answer goes nowhere.
    let (mut client, _, _open) = pipe(&fx);
    client.write_all(request.as_bytes()).await.unwrap();
    let id = fx.request().await["requestId"].clone();
    drop(client);
    tokio::time::sleep(Duration::from_secs(1)).await;
    let late = answer(json!({ "status": 200 }));
    assert!(!fx.server.respond(id.as_str().unwrap(), late));

    // One that does not take a long answer.
    let (mut client, _, _open) = pipe(&fx);
    client.write_all(request.as_bytes()).await.unwrap();
    let id = fx.request().await["requestId"].clone();
    let long = answer(json!({ "status": 200, "body": "a".repeat(1024 * 1024) }));
    assert!(fx.server.respond(id.as_str().unwrap(), long));
    tokio::time::sleep(Duration::from_secs(20)).await;
    let mut read = Vec::new();
    client.read_to_end(&mut read).await.unwrap();
    assert!(read.len() < 10 * 1024, "{}", read.len());
}
