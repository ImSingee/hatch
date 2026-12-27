//! The connections of a server: `hyper` reads the requests, [`check`] judges
//! them, the App answers what it let in. Every wait here has an end, since
//! whoever is on the network may open a connection.

use super::check::{Access, Judged, Let, MAX_BODY, judge};
use super::net::Place;
use super::{COOKIES, DeviceAnswer, Handed, MAX_WAITING, Server, WORK};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{CACHE_CONTROL, CONNECTION, HeaderValue, LOCATION, SET_COOKIE};
use hyper::http::request::Parts;
use hyper::service::service_fn;
use hyper::{HeaderMap, Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::json;
use std::collections::HashMap;
use std::convert::Infallible;
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddrV4};
use std::pin::{Pin, pin};
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch};
use tokio::time::Instant;

/// Connections of one sender.
const MAX_OF_ONE: usize = 32;
/// The first line and the headers of a request, and how many headers.
const MAX_HEAD: usize = 32 * 1024;
const MAX_HEADERS: usize = 100;
/// A connection on which nothing moves.
const IDLE: Duration = Duration::from_secs(15);
/// A body on its way in, and the App's work on an answer.
const REQUEST: Duration = Duration::from_secs(25);
/// An answer on its way out, however slowly it is taken.
const ANSWER: Duration = Duration::from_secs(120);
/// What a server that ends lets its last answers take.
const LAST: Duration = Duration::from_secs(1);

type Answer = Response<Full<Bytes>>;
/// How many connections each sender has.
pub(super) type Senders = Arc<Mutex<HashMap<Ipv4Addr, usize>>>;

/// Takes the connections to `place` until the server ends.
pub(super) async fn accept(
    server: Arc<Server>,
    place: Place,
    port: u16,
    socket: TcpListener,
    mut closing: watch::Receiver<()>,
) {
    let at = SocketAddrV4::new(place.address, port);
    loop {
        let accepted = tokio::select! {
            // Nothing is ever sent: it ends with the server.
            _ = closing.changed() => return,
            accepted = socket.accept() => accepted,
        };
        let (mut stream, from) = match accepted {
            Ok((stream, from)) => match from.ip() {
                // Near only. Who is not gets no answer at all.
                IpAddr::V4(from) if place.is_near(from) => (stream, from),
                _ => continue,
            },
            Err(_) => {
                // The process has no file left, or the sender is gone.
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let of_one = Counted::new(&server.servers.senders, from);
        let place_free = server.servers.connections.clone().try_acquire_owned();
        let (Some(of_one), Ok(permit)) = (of_one, place_free) else {
            const FULL: &[u8] =
                b"HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n";
            // It fits the socket's buffer: nobody is waited for.
            let _ = tokio::time::timeout(Duration::from_millis(100), stream.write_all(FULL)).await;
            continue;
        };
        let serve = connection(server.clone(), stream, from, at, closing.clone());
        server.servers.runtime.spawn(async move {
            let _held = (of_one, permit);
            serve.await;
        });
    }
}

/// One of a sender's connections, as long as it stands.
struct Counted {
    open: Senders,
    from: Ipv4Addr,
}

impl Counted {
    fn new(open: &Senders, from: Ipv4Addr) -> Option<Self> {
        let mut counts = open.lock().unwrap_or_else(|e| e.into_inner());
        let count = counts.entry(from).or_default();
        if *count >= MAX_OF_ONE {
            return None;
        }
        *count += 1;
        Some(Self {
            open: open.clone(),
            from,
        })
    }
}

impl Drop for Counted {
    fn drop(&mut self) {
        let mut counts = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(count) = counts.get_mut(&self.from) {
            *count -= 1;
            if *count == 0 {
                counts.remove(&self.from);
            }
        }
    }
}

/// Answers the requests of one connection.
pub(super) async fn connection(
    server: Arc<Server>,
    stream: impl AsyncRead + AsyncWrite + Unpin,
    from: Ipv4Addr,
    at: SocketAddrV4,
    mut closing: watch::Receiver<()>,
) {
    let pace = Arc::new(Pace::new());
    let stream = Paced {
        stream,
        pace: pace.clone(),
    };
    let of_service = (pace.clone(), closing.clone());
    let service = service_fn(move |request| {
        let (server, (pace, closing)) = (server.clone(), of_service.clone());
        async move {
            let working = pace.work();
            let method = request.method().clone();
            let answer = server.answer(request, from, at, &closing).await;
            drop(working);
            // What was asked, and by which way in, is nobody's here.
            log::info!(
                "hatch: the server of an App answered {} from {from} with {}",
                known(&method),
                answer.status().as_u16()
            );
            Ok::<_, Infallible>(answer)
        }
    });
    let connection = hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(IDLE)
        .max_headers(MAX_HEADERS)
        .max_header_size(MAX_HEAD)
        .serve_connection(TokioIo::new(stream), service);
    let mut connection = pin!(connection);
    tokio::select! {
        _ = connection.as_mut() => return,
        () = pace.stalled() => return,
        _ = closing.changed() => {}
    }
    connection.as_mut().graceful_shutdown();
    let _ = tokio::time::timeout(LAST, connection).await;
}

/// The method as the log may have it: the sender writes what they like.
fn known(method: &Method) -> &str {
    match *method {
        Method::GET
        | Method::HEAD
        | Method::POST
        | Method::PUT
        | Method::PATCH
        | Method::DELETE
        | Method::OPTIONS => method.as_str(),
        _ => "a request",
    }
}

impl Server {
    async fn answer(
        self: &Arc<Self>,
        request: Request<Incoming>,
        from: Ipv4Addr,
        at: SocketAddrV4,
        closing: &watch::Receiver<()>,
    ) -> Answer {
        let (parts, body) = request.into_parts();
        let access = self.state().wish.map(|wish| wish.access);
        let (Some(access), Some(key)) = (access, self.servers.keys.known(&self.app)) else {
            return refusal(StatusCode::SERVICE_UNAVAILABLE);
        };
        let heard = match judge(&parts, at, access, &key) {
            Ok(Judged::In(heard)) => heard,
            Ok(Judged::Remember { location, cookie }) => return remember(&location, &cookie),
            Err(status) => return refusal(status),
        };
        let body = match read(body, &heard).await {
            Ok(body) => body,
            Err(status) => return refusal(status),
        };
        let by = LetInBy { access, key };
        self.ask(parts, heard, by, body, from, closing).await
    }

    /// Hands the App a request that was let in, and waits for its answer.
    async fn ask(
        self: &Arc<Self>,
        parts: Parts,
        heard: Let,
        by: LetInBy,
        body: Bytes,
        from: Ipv4Addr,
        closing: &watch::Receiver<()>,
    ) -> Answer {
        let id = crate::host::random_id();
        let (body, encoding) = match std::str::from_utf8(&body) {
            Ok(text) => (text.to_owned(), "utf8"),
            Err(_) => (STANDARD.encode(&body), "base64"),
        };
        let request = json!({
            "requestId": id,
            "method": parts.method.as_str(),
            "path": parts.uri.path(),
            "query": heard.query,
            "headers": heard.headers,
            "body": body,
            "encoding": encoding,
            "from": from.to_string(),
            "access": by.access.as_str(),
        });
        let (sender, answered) = oneshot::channel();
        {
            let mut state = self.state();
            // What let it in ended while the body came in, though the server
            // may listen again by other rules.
            let ended = closing.has_changed().is_err();
            // Or the link was renewed: `renew` says so only after it had this
            // lock, so nothing is handed over by the old key from then on.
            let known = || self.servers.keys.known(&self.app);
            if by.access == Access::Link && known().as_ref() != Some(&by.key) {
                return refusal(StatusCode::UNAUTHORIZED);
            }
            state.handed.retain(|_, handed| handed.at.elapsed() < WORK);
            if ended || state.handed.len() >= MAX_WAITING {
                return refusal(StatusCode::SERVICE_UNAVAILABLE);
            }
            let (sender, at) = (Some(sender), Instant::now());
            state.handed.insert(id.clone(), Handed { sender, at });
            // Before anyone can say that its sender left.
            self.outside.request(request);
        }
        // Also when the sender hangs up, which drops this.
        let _waits = Waits {
            server: self,
            id: &id,
        };
        match tokio::time::timeout(REQUEST, answered).await {
            Ok(Ok(answer)) => answer.into(),
            // The App or its server is gone.
            Ok(Err(_)) => refusal(StatusCode::SERVICE_UNAVAILABLE),
            Err(_) => refusal(StatusCode::GATEWAY_TIMEOUT),
        }
    }
}

/// What a request was let in by.
struct LetInBy {
    access: Access,
    /// The App's key then.
    key: String,
}

struct Waits<'a> {
    server: &'a Arc<Server>,
    id: &'a str,
}

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        self.server.leave(self.id);
    }
}

async fn read(body: Incoming, heard: &Let) -> Result<Bytes, StatusCode> {
    if heard.body == 0 {
        return Ok(Bytes::new());
    }
    let most = usize::try_from(MAX_BODY).expect("a mebibyte fits");
    match tokio::time::timeout(REQUEST, Limited::new(body, most).collect()).await {
        Ok(Ok(body)) => Ok(body.to_bytes()),
        Ok(Err(_)) => Err(StatusCode::BAD_REQUEST),
        Err(_) => Err(StatusCode::REQUEST_TIMEOUT),
    }
}

impl From<DeviceAnswer> for Answer {
    fn from(answer: DeviceAnswer) -> Self {
        let mut response = Response::new(Full::new(answer.body.into()));
        *response.status_mut() = answer.status;
        *response.headers_mut() = answer.headers;
        response
    }
}

/// An answer of Hatch's own, with a word for whoever sees it in a browser.
fn refusal(status: StatusCode) -> Answer {
    let word = match status {
        StatusCode::UNAUTHORIZED => "This link is not valid, or no longer. Ask for a new one.",
        StatusCode::SERVICE_UNAVAILABLE => "Not available now. Try again in a moment.",
        _ => status.canonical_reason().unwrap_or_default(),
    };
    let mut headers = HeaderMap::new();
    let text = HeaderValue::from_static("text/plain; charset=utf-8");
    headers.insert(hyper::header::CONTENT_TYPE, text);
    // What came after may be the rest of a body nobody read.
    headers.insert(CONNECTION, HeaderValue::from_static("close"));
    own(status, headers, word)
}

fn remember(location: &str, cookie: &str) -> Answer {
    debug_assert!(cookie.starts_with(COOKIES));
    let mut headers = HeaderMap::new();
    for (name, value) in [(LOCATION, location), (SET_COOKIE, cookie)] {
        match HeaderValue::from_str(value) {
            Ok(value) => headers.insert(name, value),
            Err(_) => return refusal(StatusCode::BAD_REQUEST),
        };
    }
    own(StatusCode::SEE_OTHER, headers, "")
}

fn own(status: StatusCode, mut headers: HeaderMap, word: &str) -> Answer {
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    let same = HeaderValue::from_static("same-origin");
    headers.insert(hyper::header::REFERRER_POLICY, same);
    let mut answer = Response::new(Full::new(Bytes::copy_from_slice(word.as_bytes())));
    *answer.status_mut() = status;
    *answer.headers_mut() = headers;
    answer
}

/// When something last moved on a connection.
struct Pace(Mutex<Moves>);

struct Moves {
    last: Instant,
    /// Requests being answered: hyper answers one after the other.
    working: bool,
    answered: Option<Instant>,
}

struct Working<'a>(&'a Pace);

impl Pace {
    fn new() -> Self {
        Self(Mutex::new(Moves {
            last: Instant::now(),
            working: false,
            answered: None,
        }))
    }

    fn moves(&self) -> MutexGuard<'_, Moves> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn work(&self) -> Working<'_> {
        self.moves().working = true;
        Working(self)
    }

    /// Returns once nothing moved for too long, or an answer takes too long.
    async fn stalled(&self) {
        loop {
            let now = Instant::now();
            let due = {
                let moves = self.moves();
                if moves.working {
                    // The App's time has a limit of its own.
                    now + IDLE
                } else {
                    let idle = moves.last + IDLE;
                    let answered = moves.answered.map(|at| at + ANSWER);
                    answered.map_or(idle, |answered| idle.min(answered))
                }
            };
            if due <= now {
                return;
            }
            tokio::time::sleep_until(due).await;
        }
    }
}

impl Drop for Working<'_> {
    fn drop(&mut self) {
        let now = Instant::now();
        *self.0.moves() = Moves {
            last: now,
            working: false,
            answered: Some(now),
        };
    }
}

/// A stream that says when it moves.
struct Paced<S> {
    stream: S,
    pace: Arc<Pace>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Paced<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let read = Pin::new(&mut self.stream).poll_read(cx, buffer);
        if read.is_ready() {
            self.pace.moves().last = Instant::now();
        }
        read
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Paced<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write(cx, bytes);
        if written.is_ready() {
            self.pace.moves().last = Instant::now();
        }
        written
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}
