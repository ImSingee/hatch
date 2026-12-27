use super::super::addresses::Use;
use super::super::cases;
use super::super::test_server::{Answer, MediaServer, Request, silence};
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};

const HOOK: &str = "/api/app/podcasts/hook";
const ALL: Part = Part { from: 0, to: None };

/// What one request of the device got.
#[derive(Debug, Default)]
struct Got {
    bytes: Vec<u8>,
    about: Option<About>,
    whole: bool,
}

struct Asks {
    got: Option<Got>,
    done: Sender<Got>,
    plays: bool,
}

impl Loading for Asks {
    fn describe(&mut self, about: &About) -> bool {
        self.got.as_mut().unwrap().about = Some(about.clone());
        self.plays
    }
    fn wants_bytes(&self) -> bool {
        true
    }
    fn bytes(&mut self, bytes: &[u8]) {
        self.got.as_mut().unwrap().bytes.extend(bytes);
    }
    fn finished(&mut self, whole: bool) {
        let mut got = self.got.take().unwrap();
        got.whole = whole;
        let _ = self.done.send(got);
    }
}

struct Test {
    server: MediaServer,
    runtime: tokio::runtime::Runtime,
    plays: bool,
    waits: Waits,
}

/// One item the device loads.
struct Item {
    loader: Loader,
    lost: Receiver<Lost>,
    plays: bool,
}

impl Test {
    fn new(answer: impl Fn(&Request) -> Answer + Send + Sync + 'static) -> Self {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        Self {
            server: MediaServer::start(answer),
            runtime,
            plays: true,
            waits: Waits {
                retry: Duration::from_millis(5),
                ..Waits::default()
            },
        }
    }

    fn item(&self, path: &str) -> Item {
        let addresses = MediaAddresses::new(&self.server.origin(), "podcasts").unwrap();
        let load = Load {
            id: 1,
            request: addresses.request(path, Use::Path).unwrap(),
            addresses,
            token: "t1".into(),
            seconds: 0.0,
            rate: 1.0,
            plays: true,
        };
        let (tell, lost) = channel();
        let loader = Loader::waiting(
            &load,
            Clients::new("HatchDesktopTest/0"),
            self.runtime.handle().clone(),
            self.waits,
            move |why| {
                let _ = tell.send(why);
            },
        );
        let plays = self.plays;
        Item {
            loader,
            lost,
            plays,
        }
    }

    /// The paths, tokens and ranges the server was asked for.
    fn asked(&self) -> Vec<(String, Option<String>, String)> {
        let of = |request: &Request| {
            (
                request.path.replace(HOOK, ""),
                request.header("authorization").map(str::to_owned),
                request.header("range").unwrap_or_default().to_owned(),
            )
        };
        self.server.requests().iter().map(of).collect()
    }

    fn ranges(&self) -> Vec<String> {
        self.asked().into_iter().map(|(.., range)| range).collect()
    }
}

impl Item {
    fn begin(&self, id: u64, part: Part) -> Receiver<Got> {
        let (done, got) = channel();
        let asks = Asks {
            got: Some(Got::default()),
            done,
            plays: self.plays,
        };
        self.loader.read(id, part, Box::new(asks));
        got
    }

    fn read(&self, id: u64, part: Part) -> Got {
        let got = self.begin(id, part);
        got.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    fn lost(&self) -> Lost {
        self.lost.recv_timeout(Duration::from_secs(20)).unwrap()
    }
}

#[test]
fn a_part_of_a_file_comes_with_what_the_file_is() {
    let file = silence(1.0);
    let served = file.clone();
    let test = Test::new(move |request| Answer::ranged(&served, request));
    let item = test.item("/a.wav");
    let first = item.read(
        1,
        Part {
            from: 0,
            to: Some(1),
        },
    );
    assert!(first.whole);
    assert_eq!(first.bytes, file[..2]);
    let about = About {
        mime: Some("audio/wav".into()),
        endings: vec!["wav".into(), "wav".into()],
        length: Some(file.len() as u64),
        ranges: true,
    };
    assert_eq!(first.about, Some(about));
    let rest = item.read(
        2,
        Part {
            from: 1000,
            to: None,
        },
    );
    assert_eq!(rest.bytes, file[1000..]);
    let bearer = Some("Bearer t1".to_owned());
    let asked = |range: &str| ("/a.wav".to_owned(), bearer.clone(), range.to_owned());
    assert_eq!(test.asked(), [asked("bytes=0-1"), asked("bytes=1000-")]);
    assert_eq!(item.loader.failure(), None);
}

#[test]
fn a_server_without_ranges_sends_the_part_after_what_is_before_it() {
    let file = silence(1.0);
    let served = file.clone();
    let test = Test::new(move |_| Answer::whole(&served));
    let item = test.item("/a.wav");
    let part = Part {
        from: 40,
        to: Some(99),
    };
    let got = item.read(1, part);
    assert!(got.whole);
    assert_eq!(got.bytes, file[40..100]);
    assert!(!got.about.unwrap().ranges);
}

#[test]
fn a_lost_connection_goes_on_from_the_last_byte() {
    let file = silence(4.0);
    let (served, lost) = (file.clone(), AtomicBool::new(false));
    let test = Test::new(move |request| {
        let answer = Answer::ranged(&served, request);
        if lost.swap(true, Ordering::SeqCst) {
            answer
        } else {
            answer.drops_after(30_000)
        }
    });
    let got = test.item("/a.wav").read(1, ALL);
    assert!(got.whole);
    assert_eq!(got.bytes, file);
    assert_eq!(test.ranges(), ["bytes=0-", "bytes=30000-"]);
}

/// The system may not tell that the connection is gone.
#[test]
fn an_answer_that_stands_still_goes_on_from_the_last_byte() {
    let stands = |answer: Answer| Answer {
        stands: true,
        ..answer.drops_after(30_000)
    };
    let file = silence(4.0);
    let (served, stood) = (file.clone(), AtomicBool::new(false));
    let mut test = Test::new(move |request| {
        let answer = Answer::ranged(&served, request);
        if stood.swap(true, Ordering::SeqCst) {
            answer
        } else {
            stands(answer)
        }
    });
    test.waits.still = Duration::from_secs(1);
    let got = test.item("/a.wav").read(1, ALL);
    assert!(got.whole);
    assert_eq!(got.bytes, file);
    assert_eq!(test.ranges(), ["bytes=0-", "bytes=30000-"]);

    // Without ranges all of it would come again.
    let mut test = Test::new(move |_| stands(Answer::whole(&file)));
    test.waits.still = Duration::from_millis(50);
    let item = test.item("/a.wav");
    let got = item.begin(1, ALL);
    let waited = got.recv_timeout(Duration::from_millis(500));
    assert_eq!(waited.unwrap_err(), RecvTimeoutError::Timeout);
    assert_eq!(test.ranges(), ["bytes=0-"]);
}

/// A server may answer less than the range it was asked for, and say how
/// long the file is only once.
#[test]
fn a_server_that_sends_ranges_in_parts_is_asked_for_the_rest() {
    let file = silence(4.0);
    for says_once in [false, true] {
        let served = file.clone();
        let test = Test::new(move |request| {
            let mut answer = Answer::ranged(&served, request);
            answer.body.truncate(20_000);
            let from = request.from();
            let length = if from == 0 || !says_once {
                served.len().to_string()
            } else {
                "*".into()
            };
            let to = from + answer.body.len() - 1;
            answer.with("content-range", format!("bytes {from}-{to}/{length}"))
        });
        let got = test.item("/a.wav").read(1, ALL);
        assert!(got.whole);
        assert_eq!(got.bytes, file);
        assert_eq!(
            test.ranges(),
            ["bytes=0-", "bytes=20000-", "bytes=40000-", "bytes=60000-"]
        );
    }
}

/// A part asked for with `If-Range` need not name the type again.
#[test]
fn the_first_answer_says_what_the_file_is() {
    let file = silence(4.0);
    let test = Test::new(move |request| {
        let mut answer = Answer::ranged(&file, request).with("etag", "\"a\"");
        if request.from() > 0 {
            answer.headers.retain(|(name, _)| *name != "content-type");
        }
        answer
    });
    let item = test.item("/episode");
    let about = |from| {
        let part = Part {
            from,
            to: Some(from + 99),
        };
        item.read(from, part).about.unwrap()
    };
    let first = about(0);
    assert_eq!(first.mime.as_deref(), Some("audio/wav"));
    assert_eq!(about(20_000), first);
}

/// Bytes of two files make no sound: the rest is asked for with the first
/// one's version, and the item fails when it is another file.
#[test]
fn a_file_that_changes_while_it_loads_fails() {
    type Headers = &'static [(&'static str, [&'static str; 2])];
    let cases: [(&str, bool, Headers, f64, Option<&str>); 4] = [
        (
            "a server that checks",
            true,
            &[("etag", ["\"a\"", "\"b\""])],
            4.0,
            Some("\"a\""),
        ),
        (
            "another ETag",
            false,
            &[("etag", ["\"a\"", "\"b\""])],
            4.0,
            Some("\"a\""),
        ),
        (
            "another date",
            false,
            &[
                ("etag", ["W/\"a\"", "W/\"a\""]),
                ("last-modified", ["yesterday", "today"]),
            ],
            4.0,
            Some("yesterday"),
        ),
        ("another length", false, &[], 5.0, None),
    ];
    for (name, checks, headers, seconds, version) in cases {
        let (old, new) = (silence(4.0), silence(seconds));
        let changed = AtomicBool::new(false);
        let test = Test::new(move |request| {
            let is_new = changed.swap(true, Ordering::SeqCst);
            let mut answer = match is_new {
                true if checks && request.header("if-range").is_some() => Answer::whole(&new),
                true => Answer::ranged(&new, request),
                false => Answer::ranged(&old, request).drops_after(30_000),
            };
            for (header, values) in headers {
                answer = answer.with(header, values[usize::from(is_new)]);
            }
            answer
        });
        let item = test.item("/a.wav");
        let got = item.read(1, ALL);
        assert!(!got.whole, "{name}");
        assert_eq!(got.bytes.len(), 30_000, "{name}: no byte of the other file");
        assert_eq!(item.lost(), Failure::Failed.into(), "{name}");
        let requests = test.server.requests();
        assert_eq!(requests[1].header("if-range"), version, "{name}");
        // It serves nothing of the new file, and still says why.
        assert!(!item.read(2, ALL).whole, "{name}");
        assert_eq!(test.server.requests().len(), 2, "{name}");
        assert_eq!(
            item.loader.failure(),
            Some(Failure::Failed.into()),
            "{name}"
        );
        // Tried again it is the new file.
        assert!(test.item("/a.wav").read(1, ALL).whole, "{name}");
    }
}

/// Without ranges a retry gets the same beginning again, which is no reason
/// to try once more.
#[test]
fn a_server_that_keeps_breaking_off_is_given_up() {
    let file = silence(60.0);
    let test = Test::new(move |_| Answer::whole(&file).drops_after(30_000));
    let item = test.item("/a.wav");
    assert!(!item.read(1, ALL).whole);
    assert_eq!(item.lost(), Failure::Network.into());
    assert!(test.server.requests().len() <= 3);
}

#[test]
fn what_failed_before_may_come_now() {
    let test = Test::new(|_| Answer::status(503));
    let item = test.item("/a.wav");
    assert!(!item.read(1, ALL).whole);
    assert_eq!(item.loader.failure(), Some(Failure::Unavailable.into()));
    let file = silence(1.0);
    test.server
        .answer(move |request| Answer::ranged(&file, request));
    assert!(item.read(2, ALL).whole);
    assert_eq!(item.loader.failure(), None);
}

/// `ends` of the shared cases: what a file is answered with.
#[test]
fn what_a_file_is_answered_with() {
    let mut ran = 0;
    for case in cases("player.json")["ends"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (event, expected) = (&case["event"], &case["expected"]);
        if event.get("instance").is_some() {
            continue;
        }
        ran += 1;
        let status = event["status"].as_u64().unwrap_or(200) as u16;
        let mut test = match event["kind"].as_str().unwrap() {
            "answered" => Test::new(move |_| Answer::status(status)),
            "redirectRefused" => {
                Test::new(|_| Answer::status(302).with("location", "http://elsewhere.example/a"))
            }
            "noAnswer" => Test::new(|_| Answer::whole(&[0; 10]).drops_after(0)),
            "notPlayable" => Test::new(|request| Answer::ranged(&[7; 5000], request)),
            kind => panic!("{name}: an unknown event {kind}"),
        };
        test.plays = event["kind"] != "notPlayable";
        let item = test.item("/a.wav");
        assert!(!item.read(1, ALL).whole, "{name}");
        let lost = item.lost();
        assert_eq!(lost.failure.as_str(), expected["error"], "{name}");
        assert_eq!(
            lost.token_refused,
            expected["checksSession"] == true,
            "{name}"
        );
        let tries = if event["kind"] == "noAnswer" { 2 } else { 1 };
        assert_eq!(test.server.requests().len(), tries, "{name}");
    }
    assert_eq!(ran, 9);
}

/// The token stays with this App's webhook, also for a hop on the same
/// server; elsewhere only `https:` is followed.
#[test]
fn a_redirect_is_followed_where_it_may_go() {
    let file = silence(0.1);
    let test = Test::new(move |request| match request.path.strip_prefix(HOOK) {
        Some("/latest") => Answer::status(307).with("location", format!("{HOOK}/episode.wav")),
        Some("/episode.wav") => Answer::ranged(&file, request),
        _ => Answer::status(302).with("location", "/api/rpc/x"),
    });
    let got = test.item("/latest").read(1, ALL);
    assert!(got.whole);
    // The address it came from says its type.
    assert_eq!(got.about.unwrap().endings, ["wav"]);
    let tokens = |test: &Test| -> Vec<bool> {
        let asked = test.asked();
        asked.iter().map(|(_, token, _)| token.is_some()).collect()
    };
    assert_eq!(tokens(&test), [true, true]);
    let item = test.item("/c.wav");
    assert!(!item.read(1, ALL).whole);
    assert_eq!(item.lost(), Failure::NotAllowed.into());
    let paths: Vec<_> = test.asked().into_iter().map(|(path, ..)| path).collect();
    assert_eq!(paths, ["/latest", "/episode.wav", "/c.wav"]);
}

#[test]
fn a_closed_loader_ends_its_requests() {
    let file = silence(60.0);
    let test = Test::new(move |request| Answer::ranged(&file, request).pace(16_000));
    let item = test.item("/a.wav");
    let got = item.begin(1, ALL);
    item.loader.close();
    // Dropped, without a word: the device is told by what drops it.
    let why = got.recv_timeout(Duration::from_secs(20)).unwrap_err();
    assert_eq!(why, RecvTimeoutError::Disconnected);
    assert!(!item.read(2, ALL).whole);
    assert!(item.lost.try_recv().is_err());
}
