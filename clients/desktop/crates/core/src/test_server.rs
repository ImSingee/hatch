//! A stub instance for tests: a plain HTTP/1.1 server on loopback that
//! answers routes the test sets and records every request.

use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// Holds a reply until the test lets it go: the test knows the request
/// arrived (`wait_reached`) and decides when its answer leaves (`open`).
#[derive(Default)]
pub struct Gate {
    /// (a request reached it, it is open)
    state: Mutex<(bool, bool)>,
    changed: Condvar,
}

impl Gate {
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    /// Waits until a request reached the gate.
    pub fn wait_reached(&self) {
        let state = self.state.lock().unwrap();
        let (state, timeout) = self
            .changed
            .wait_timeout_while(state, Duration::from_secs(20), |(reached, _)| !*reached)
            .unwrap();
        drop(state);
        assert!(!timeout.timed_out(), "no request reached the gate");
    }

    pub fn open(&self) {
        self.state.lock().unwrap().1 = true;
        self.changed.notify_all();
    }

    /// Waits for the test to open the gate; false, and no reply is sent,
    /// when it never does.
    fn pass(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.0 = true;
        self.changed.notify_all();
        let (state, timeout) = self
            .changed
            .wait_timeout_while(state, Duration::from_secs(20), |(_, open)| !*open)
            .unwrap();
        drop(state);
        !timeout.timed_out()
    }
}

/// What a [`Reply::fed`] sends after its body, as the test pushes it, to
/// the connections open then.
#[derive(Default)]
pub struct Feed {
    /// (sent so far, connections begun, ended by the test)
    state: Mutex<(Vec<Vec<u8>>, usize, usize)>,
}

impl Feed {
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    pub fn push(&self, bytes: &str) {
        self.state.lock().unwrap().0.push(bytes.into());
    }

    /// Ends the connections open now.
    pub fn hang_up(&self) {
        let mut state = self.state.lock().unwrap();
        state.2 = state.1;
    }

    /// A connection begins: what was sent before it, and which it is.
    fn begin(&self) -> (usize, usize) {
        let mut state = self.state.lock().unwrap();
        state.1 += 1;
        (state.0.len(), state.1)
    }

    fn serve(&self, stream: &mut TcpStream, (mut sent, me): (usize, usize)) {
        let started = std::time::Instant::now();
        while started.elapsed() < Duration::from_secs(30) {
            let more = {
                let state = self.state.lock().unwrap();
                if state.2 >= me {
                    return;
                }
                let more = state.0[sent..].concat();
                sent = state.0.len();
                more
            };
            if stream.write_all(&more).is_err() {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

#[derive(Clone)]
pub struct Reply {
    status: u16,
    content_type: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    /// Sends no length and keeps sending after `body` until the client
    /// hangs up (at most 10 s): an answer with no end in sight.
    endless: bool,
    /// Announces more than `body` and hangs up after it.
    cut_short: bool,
    gate: Option<Arc<Gate>>,
    /// Sends no length and stays open for what the feed sends.
    feed: Option<Arc<Feed>>,
}

impl Reply {
    pub fn json(status: u16, value: Value) -> Self {
        Self::bytes(
            status,
            "application/json",
            serde_json::to_vec(&value).unwrap(),
        )
    }

    pub fn bytes(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        Self {
            status,
            content_type: content_type.into(),
            headers: Vec::new(),
            body,
            endless: false,
            cut_short: false,
            gate: None,
            feed: None,
        }
    }

    pub fn redirect(location: &str) -> Self {
        let mut reply = Self::bytes(302, "text/plain", Vec::new());
        reply.headers.push(("location".into(), location.into()));
        reply
    }

    pub fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// Answers once `gate` opens.
    pub fn gated(mut self, gate: &Arc<Gate>) -> Self {
        self.gate = Some(gate.clone());
        self
    }

    pub fn fed(mut self, feed: &Arc<Feed>) -> Self {
        self.feed = Some(feed.clone());
        self
    }

    pub fn endless(mut self) -> Self {
        self.endless = true;
        self
    }

    pub fn cut_short(mut self) -> Self {
        self.cut_short = true;
        self
    }
}

#[derive(Clone)]
pub struct Request {
    /// `METHOD /path`.
    pub key: String,
    /// What follows the `?`.
    pub query: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

#[derive(Default)]
struct Shared {
    routes: HashMap<String, Reply>,
    requests: Vec<Request>,
}

pub struct StubInstance {
    port: u16,
    shared: Arc<Mutex<Shared>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl StubInstance {
    pub fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let shared = Arc::new(Mutex::new(Shared::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let thread = {
            let shared = shared.clone();
            let stop = stop.clone();
            std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let shared = shared.clone();
                            std::thread::spawn(move || serve(stream, &shared));
                        }
                        Err(_) => std::thread::sleep(Duration::from_millis(5)),
                    }
                }
            })
        };
        Self {
            port,
            shared,
            stop,
            thread: Some(thread),
        }
    }

    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Answers `key` (`METHOD /path`) with `reply` from now on.
    /// Answers `METHOD /path`; with a `?query`, only that query, before the
    /// path's own.
    pub fn route(&self, key: &str, reply: Reply) {
        self.shared.lock().unwrap().routes.insert(key.into(), reply);
    }

    pub fn requests(&self) -> Vec<String> {
        self.shared
            .lock()
            .unwrap()
            .requests
            .iter()
            .map(|r| r.key.clone())
            .collect()
    }

    /// What each request to `key` had after its `?`.
    pub fn queries(&self, key: &str) -> Vec<String> {
        let shared = self.shared.lock().unwrap();
        let asked = shared.requests.iter().filter(|r| r.key == key);
        asked.map(|r| r.query.clone()).collect()
    }

    pub fn last(&self, key: &str) -> Option<Request> {
        self.shared
            .lock()
            .unwrap()
            .requests
            .iter()
            .rev()
            .find(|r| r.key == key)
            .cloned()
    }

    pub fn body_of(&self, key: &str) -> Option<Value> {
        serde_json::from_slice(&self.last(key)?.body).ok()
    }

    pub fn header_of(&self, key: &str, name: &str) -> Option<String> {
        self.last(key)?
            .headers
            .into_iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v)
    }
}

impl Drop for StubInstance {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn serve(mut stream: TcpStream, shared: &Mutex<Shared>) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        if let Some(at) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => buffer.extend_from_slice(&chunk[..n]),
        }
    };
    let head = String::from_utf8_lossy(&buffer[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let method = first.next().unwrap_or_default().to_owned();
    let target = first.next().unwrap_or_default();
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let (path, query) = (path.to_owned(), query.to_owned());
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(n, v)| (n.trim().to_ascii_lowercase(), v.trim().to_owned()))
        .collect();
    let length = headers
        .iter()
        .find(|(n, _)| n == "content-length")
        .and_then(|(_, v)| v.parse::<usize>().ok())
        .unwrap_or(0);
    let mut body = buffer[head_end..].to_vec();
    while body.len() < length {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
        }
    }
    let key = format!("{method} {path}");
    let (reply, begun) = {
        let mut shared = shared.lock().unwrap();
        let asked = format!("{key}?{query}");
        shared.requests.push(Request {
            key: key.clone(),
            query,
            headers,
            body,
        });
        let routes = &shared.routes;
        let reply = routes.get(&asked).or_else(|| routes.get(&key)).cloned();
        // Once a test sees the request, all it pushes gets there.
        let feed = reply.as_ref().and_then(|it| it.feed.as_ref());
        let begun = feed.map(|it| it.begin());
        (reply, begun)
    };
    let reply = reply.unwrap_or_else(|| Reply::bytes(404, "text/plain", b"no route".to_vec()));
    if let Some(gate) = &reply.gate
        && !gate.pass()
    {
        // Closed past the test's patience: the connection ends unanswered.
        return;
    }
    let mut response = format!(
        "HTTP/1.1 {} X\r\ncontent-type: {}\r\nconnection: close\r\n",
        reply.status, reply.content_type,
    );
    if !reply.endless && reply.feed.is_none() {
        let length = reply.body.len() + usize::from(reply.cut_short);
        response.push_str(&format!("content-length: {length}\r\n"));
    }
    for (name, value) in &reply.headers {
        response.push_str(&format!("{name}: {value}\r\n"));
    }
    response.push_str("\r\n");
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.write_all(&reply.body);
    if let (Some(feed), Some(begun)) = (&reply.feed, begun) {
        feed.serve(&mut stream, begun);
    }
    if reply.endless {
        let started = std::time::Instant::now();
        let more = vec![b' '; 64 * 1024];
        while started.elapsed() < Duration::from_secs(10) && stream.write_all(&more).is_ok() {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
