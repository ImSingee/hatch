//! A web server on this machine for the player: it answers each request as
//! the test says, slowly or in part. `hatch-desktop`'s tests use it too.

use std::io::{BufRead, BufReader, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

#[derive(Clone)]
pub struct Request {
    pub path: String,
    headers: Vec<(String, String)>,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        let found = self.headers.iter().find(|(it, _)| it == name);
        found.map(|(_, value)| value.as_str())
    }

    /// Where the range it asks for begins.
    pub fn from(&self) -> usize {
        let range = self
            .header("range")
            .and_then(|it| it.strip_prefix("bytes="));
        let from = range.and_then(|it| it.split('-').next());
        from.and_then(|it| it.parse().ok()).unwrap_or(0)
    }
}

#[derive(Clone, Default)]
pub struct Answer {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
    /// Ends the connection once this many bytes of the body are sent; none:
    /// before it says anything.
    pub drops_after: Option<usize>,
    /// After its last byte the connection stays, instead, and says nothing.
    pub stands: bool,
    /// Bytes a second; as fast as it goes when `None`.
    pub pace: Option<usize>,
}

impl Answer {
    pub fn status(status: u16) -> Self {
        Self {
            status,
            ..Self::default()
        }
    }

    /// The whole file.
    pub fn whole(file: &[u8]) -> Self {
        Self {
            body: file.to_vec(),
            ..Self::status(200)
        }
        .with("content-type", "audio/wav")
    }

    /// The part of `file` that `request` asks for.
    pub fn ranged(file: &[u8], request: &Request) -> Self {
        let from = request.from();
        if from >= file.len() {
            return Self::status(416);
        }
        let range = request.header("range").unwrap_or_default();
        let to = range.split('-').nth(1).and_then(|to| to.parse().ok());
        let to = to.map_or(file.len(), |to: usize| file.len().min(to + 1));
        Self {
            body: file[from..to].to_vec(),
            ..Self::status(206)
        }
        .with("content-type", "audio/wav")
        .with(
            "content-range",
            format!("bytes {from}-{}/{}", to - 1, file.len()),
        )
    }

    pub fn with(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.retain(|(it, _)| *it != name);
        self.headers.push((name, value.into()));
        self
    }

    pub fn drops_after(mut self, bytes: usize) -> Self {
        self.drops_after = Some(bytes);
        self
    }

    pub fn pace(mut self, pace: usize) -> Self {
        self.pace = Some(pace);
        self
    }
}

type Answers = Arc<dyn Fn(&Request) -> Answer + Send + Sync>;

struct Shared {
    answer: Answers,
    requests: Vec<Request>,
    connections: Vec<TcpStream>,
}

pub struct MediaServer {
    port: u16,
    shared: Arc<Mutex<Shared>>,
}

fn locked(shared: &Mutex<Shared>) -> MutexGuard<'_, Shared> {
    shared.lock().unwrap_or_else(|e| e.into_inner())
}

impl MediaServer {
    pub fn start(answer: impl Fn(&Request) -> Answer + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let shared = Arc::new(Mutex::new(Shared {
            answer: Arc::new(answer),
            requests: Vec::new(),
            connections: Vec::new(),
        }));
        let served = Arc::downgrade(&shared);
        // It ends with the first connection after the server is gone.
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let Some(shared) = served.upgrade() else {
                    return;
                };
                std::thread::spawn(move || serve(stream, &shared));
            }
        });
        Self { port, shared }
    }

    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn answer(&self, answer: impl Fn(&Request) -> Answer + Send + Sync + 'static) {
        locked(&self.shared).answer = Arc::new(answer);
    }

    pub fn requests(&self) -> Vec<Request> {
        locked(&self.shared).requests.clone()
    }

    /// Ends every connection at once.
    pub fn drop_all(&self) {
        for connection in locked(&self.shared).connections.drain(..) {
            let _ = connection.shutdown(Shutdown::Both);
        }
    }
}

impl Drop for MediaServer {
    fn drop(&mut self) {
        self.drop_all();
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn serve(mut stream: TcpStream, shared: &Mutex<Shared>) {
    let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
    let Some(Ok(first)) = lines.next() else {
        return;
    };
    let headers = lines
        .map_while(Result::ok)
        .take_while(|line| !line.is_empty())
        .filter_map(|line| {
            let (name, value) = line.split_once(':')?;
            Some((name.to_ascii_lowercase(), value.trim().to_owned()))
        })
        .collect();
    let path = first.split(' ').nth(1).unwrap_or_default().to_owned();
    let request = Request { path, headers };
    let answer = {
        let mut shared = locked(shared);
        shared.requests.push(request.clone());
        shared.connections.extend(stream.try_clone());
        shared.answer.clone()
    };
    let answer = answer(&request);
    if answer.drops_after == Some(0) {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }
    let mut head = format!(
        "HTTP/1.1 {} X\r\ncontent-length: {}\r\nconnection: close\r\n",
        answer.status,
        answer.body.len(),
    );
    for (name, value) in &answer.headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    let sent = answer.drops_after.unwrap_or(usize::MAX);
    let body = &answer.body[..answer.body.len().min(sent)];
    if stream.write_all(head.as_bytes()).is_err() {
        return;
    }
    // Twenty pieces a second.
    let piece = answer.pace.map_or(body.len(), |pace| pace / 20).max(1);
    for piece in body.chunks(piece) {
        if stream.write_all(piece).is_err() {
            return;
        }
        if answer.pace.is_some() {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    if !answer.stands {
        let _ = stream.shutdown(Shutdown::Write);
    }
}

/// `seconds` of a silent sound: 16000 bytes each, after a head of 44.
pub fn silence(seconds: f64) -> Vec<u8> {
    let length = (seconds * 8000.0) as u32 * 2;
    let mut file = Vec::with_capacity(length as usize + 44);
    file.extend(b"RIFF");
    file.extend((36 + length).to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16u32.to_le_bytes());
    file.extend([1u16, 1].map(u16::to_le_bytes).concat());
    file.extend([8000u32, 16000].map(u32::to_le_bytes).concat());
    file.extend([2u16, 16].map(u16::to_le_bytes).concat());
    file.extend(b"data");
    file.extend(length.to_le_bytes());
    file.resize(length as usize + 44, 0);
    file
}
