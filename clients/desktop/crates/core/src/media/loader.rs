//! Loads one item for the device's player, which has no public way to send a
//! header: it asks here for the item's bytes, and each request is made under
//! the rules of [`MediaAddresses`], every redirect included. The bytes are
//! handed on as they come.

use super::Failure;
use super::addresses::{MediaAddresses, MediaRequest};
use crate::instance::body_up_to;
use crate::origin::is_loopback;
use reqwest::header::{self, HeaderMap};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::task::AbortHandle;

/// How long an answer may stand still.
const STALL: Duration = Duration::from_secs(30);
/// The largest artwork, in bytes.
const MAX_ARTWORK: usize = 2 * 1024 * 1024;

/// How long the loader waits before it asks again.
#[derive(Debug, Clone, Copy)]
pub struct Waits {
    /// After a request without an answer.
    pub retry: Duration,
    /// Since the last bytes of an answer whose rest can be asked for alone.
    /// The system may not tell that the connection is gone.
    pub still: Duration,
}

impl Default for Waits {
    fn default() -> Self {
        Self {
            retry: Duration::from_secs(1),
            still: Duration::from_secs(10),
        }
    }
}

/// What the device's player loads, and from where.
#[derive(Debug, Clone, PartialEq)]
pub struct Load {
    /// Named by the device's reports of it.
    pub id: u64,
    pub request: MediaRequest,
    pub addresses: MediaAddresses,
    /// Sent with the requests that may have it, and with no other.
    pub token: String,
    pub seconds: f64,
    pub rate: f64,
    pub plays: bool,
}

/// The HTTP clients of the player. They follow no redirect, which would copy
/// the token, and a loopback address is reached without a proxy, as an
/// instance is ([`crate::instance::Instances`]).
#[derive(Clone)]
pub struct Clients {
    remote: reqwest::Client,
    direct: reqwest::Client,
}

impl Clients {
    pub fn new(user_agent: &str) -> Self {
        let client = |direct: bool| {
            let builder = reqwest::Client::builder()
                .user_agent(user_agent)
                .connect_timeout(STALL)
                .read_timeout(STALL)
                .redirect(reqwest::redirect::Policy::none());
            let builder = if direct { builder.no_proxy() } else { builder };
            builder.build().expect("the HTTP client builds")
        };
        Self {
            remote: client(false),
            direct: client(true),
        }
    }

    fn get(&self, request: &MediaRequest, token: &str) -> reqwest::RequestBuilder {
        let near = is_loopback(&request.url.origin().ascii_serialization());
        let client = if near { &self.direct } else { &self.remote };
        // The URL that was checked, as it was.
        let builder = client.get(request.url.clone());
        if request.token {
            builder.bearer_auth(token)
        } else {
            builder
        }
    }

    /// An item's artwork; `None` for one that cannot be loaded.
    pub async fn artwork(
        &self,
        request: MediaRequest,
        addresses: &MediaAddresses,
        token: &str,
    ) -> Option<Vec<u8>> {
        let mut request = request;
        loop {
            let answer = self.get(&request, token).send().await.ok()?;
            match answer.status().as_u16() {
                200 => return body_up_to(answer, MAX_ARTWORK).await.ok(),
                300..400 => {
                    let location = text(answer.headers(), header::LOCATION)?;
                    request = addresses.redirect(&request, location)?;
                }
                _ => return None,
            }
        }
    }
}

fn text(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    headers.get(name)?.to_str().ok()
}

/// What an answer says of the file, for a device that asks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct About {
    /// The server's word, without its parameters.
    pub mime: Option<String>,
    /// The endings of its names: of the address it came from, then of the one
    /// asked for.
    pub endings: Vec<String>,
    pub length: Option<u64>,
    /// It comes in ranges.
    pub ranges: bool,
}

/// One request of the device's player. It ends when it is dropped, if it has
/// not [`finished`](Self::finished).
pub trait Loading: Send + 'static {
    /// The device asks what the file is. `false` when it plays no such file.
    fn describe(&mut self, about: &About) -> bool;
    /// Whether it asks for bytes, too.
    fn wants_bytes(&self) -> bool;
    fn bytes(&mut self, bytes: &[u8]);
    fn finished(&mut self, whole: bool);
}

/// Why a request failed for good.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lost {
    pub failure: Failure,
    /// A 401 to a request that had the session's token.
    pub token_refused: bool,
}

impl From<Failure> for Lost {
    fn from(failure: Failure) -> Self {
        Self {
            failure,
            token_refused: false,
        }
    }
}

/// What the answers say of the file they are bytes of.
#[derive(Default)]
struct File {
    /// A strong `ETag`.
    tag: Option<String>,
    modified: Option<String>,
    length: Option<u64>,
    /// It came in ranges.
    ranges: bool,
    /// The type and the endings the first answer gave: a later part need not
    /// name the type again.
    named: Option<(Option<String>, Vec<String>)>,
}

#[derive(Default)]
struct State {
    file: File,
    /// The file is another one now: no byte of it follows those of the first.
    changed: bool,
    last: Option<Lost>,
    reads: HashMap<u64, AbortHandle>,
    closed: bool,
}

struct Shared {
    first: MediaRequest,
    addresses: MediaAddresses,
    token: String,
    clients: Clients,
    waits: Waits,
    lost: Box<dyn Fn(Lost) + Send + Sync>,
    state: Mutex<State>,
}

/// One item. Its requests end with it.
pub struct Loader {
    shared: Arc<Shared>,
    runtime: tokio::runtime::Handle,
}

/// The part of the file one request asks for.
#[derive(Debug, Clone, Copy)]
pub struct Part {
    pub from: u64,
    /// The last byte; `None` for all that follows.
    pub to: Option<u64>,
}

impl Loader {
    /// `lost` is called for every request that failed for good, on any
    /// thread. What was loaded before may still play.
    pub fn new(
        load: &Load,
        clients: Clients,
        runtime: tokio::runtime::Handle,
        lost: impl Fn(Lost) + Send + Sync + 'static,
    ) -> Self {
        Self::waiting(load, clients, runtime, Waits::default(), lost)
    }

    /// [`Self::new`] with other waits.
    pub fn waiting(
        load: &Load,
        clients: Clients,
        runtime: tokio::runtime::Handle,
        waits: Waits,
        lost: impl Fn(Lost) + Send + Sync + 'static,
    ) -> Self {
        let shared = Arc::new(Shared {
            first: load.request.clone(),
            addresses: load.addresses.clone(),
            token: load.token.clone(),
            clients,
            waits,
            lost: Box::new(lost),
            state: Mutex::default(),
        });
        Self { shared, runtime }
    }

    /// Why the last request failed; `None` once bytes come again.
    pub fn failure(&self) -> Option<Lost> {
        let state = self.shared.state();
        if state.changed {
            return Some(Failure::Failed.into());
        }
        state.last
    }

    /// Serves request `id` of the device, each with a number of its own.
    pub fn read(&self, id: u64, part: Part, mut loading: Box<dyn Loading>) {
        // Held until it is listed: it takes itself off the list.
        let mut state = self.shared.state();
        if state.closed || state.changed {
            drop(state);
            return loading.finished(false);
        }
        // Asked for anew: what failed before may come now.
        state.last = None;
        let shared = self.shared.clone();
        let read = self.runtime.spawn(async move {
            let whole = shared.serve(part, &mut *loading).await;
            shared.state().reads.remove(&id);
            loading.finished(whole.is_ok());
            if let Err(why) = whole {
                (shared.lost)(why);
            }
        });
        state.reads.insert(id, read.abort_handle());
    }

    /// Ends every request, and serves none any more.
    pub fn close(&self) {
        let mut state = self.shared.state();
        state.closed = true;
        for (_, read) in state.reads.drain() {
            read.abort();
        }
    }

    /// The device asks no more for `id`.
    pub fn cancel(&self, id: u64) {
        if let Some(read) = self.shared.state().reads.remove(&id) {
            read.abort();
        }
    }
}

impl Drop for Loader {
    fn drop(&mut self) {
        self.close();
    }
}

/// How an answer went on.
enum Came {
    /// All that was asked for.
    Whole,
    /// It ended before that, as a server may that sends a part of a range, or
    /// it stands still.
    Short,
    /// The connection broke off.
    Broken,
    /// Elsewhere.
    Sent(MediaRequest),
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn serve(&self, part: Part, loading: &mut dyn Loading) -> Result<(), Lost> {
        let mut request = self.first.clone();
        let mut from = part.from;
        // No answer once already since the last byte.
        let mut retried = false;
        loop {
            let begun = from;
            let came = self
                .answer(&request, &mut from, part.to, loading)
                .await
                .inspect_err(|why| self.state().last = Some(*why))?;
            retried &= from == begun;
            // Once more, from the first byte it has not.
            request = match came {
                Came::Whole => return Ok(()),
                Came::Sent(next) => {
                    request = next;
                    continue;
                }
                Came::Short if from > begun => self.first.clone(),
                Came::Short | Came::Broken if !retried => {
                    retried = true;
                    tokio::time::sleep(self.waits.retry).await;
                    self.first.clone()
                }
                Came::Short | Came::Broken => {
                    let why = Lost::from(Failure::Network);
                    self.state().last = Some(why);
                    return Err(why);
                }
            };
        }
    }

    /// Asks for what follows `from`, which it moves on with each byte.
    async fn answer(
        &self,
        request: &MediaRequest,
        from: &mut u64,
        to: Option<u64>,
        loading: &mut dyn Loading,
    ) -> Result<Came, Lost> {
        let version = {
            let state = self.state();
            let file = &state.file;
            file.tag.clone().or_else(|| file.modified.clone())
        };
        let to_text = to.map(|to| to.to_string()).unwrap_or_default();
        let mut builder = self
            .clients
            .get(request, &self.token)
            .header(header::RANGE, format!("bytes={from}-{to_text}"))
            // A compressed answer has other bytes than the ranges count.
            .header(header::ACCEPT_ENCODING, "identity");
        let checked = version.is_some();
        if let Some(version) = version {
            builder = builder.header(header::IF_RANGE, version);
        }
        let Ok(mut answer) = builder.send().await else {
            return Ok(Came::Broken);
        };
        let status = answer.status().as_u16();
        let headers = answer.headers();
        let (length, mut skip) = match status {
            200 => (answer.content_length(), *from),
            206 => match range(headers) {
                Some((begins, length)) if begins == *from => (length, 0),
                _ => return Err(Failure::Failed.into()),
            },
            300..400 => {
                let next = text(headers, header::LOCATION)
                    .and_then(|location| self.addresses.redirect(request, location));
                return next.map(Came::Sent).ok_or(Failure::NotAllowed.into());
            }
            _ => {
                return Err(Lost {
                    failure: Failure::of_status(status),
                    token_refused: status == 401 && request.token,
                });
            }
        };
        let named = || {
            let mime = text(headers, header::CONTENT_TYPE).map(|value| {
                let mime = value.split(';').next().unwrap_or_default();
                mime.trim().to_ascii_lowercase()
            });
            let endings = [request, &self.first].into_iter().filter_map(ending);
            (mime, endings.collect())
        };
        let (ends, (mime, endings)) = {
            let mut state = self.state();
            if !state.file.is_same(headers, status, length, checked) {
                state.changed = true;
                return Err(Failure::Failed.into());
            }
            // A part may leave the length out (`bytes 0-999/*`).
            let ends = (status == 206).then_some(state.file.length).flatten();
            (ends, state.file.named.get_or_insert_with(named).clone())
        };
        let about = About {
            mime,
            endings,
            length,
            ranges: status == 206,
        };
        if !loading.describe(&about) {
            return Err(Failure::UnsupportedSource.into());
        }
        if !loading.wants_bytes() {
            return Ok(Came::Whole);
        }
        let begun = *from;
        loop {
            let next = answer.chunk();
            let next = if about.ranges && *from > begun {
                match tokio::time::timeout(self.waits.still, next).await {
                    Ok(next) => next,
                    Err(_) => return Ok(Came::Short),
                }
            } else {
                next.await
            };
            let chunk = match next {
                Ok(Some(chunk)) => chunk,
                Ok(None) => {
                    let wanted = ends.map(|length| to.map_or(length, |to| length.min(to + 1)));
                    let short = wanted.is_some_and(|wanted| *from < wanted);
                    return Ok(if short { Came::Short } else { Came::Whole });
                }
                Err(_) => return Ok(Came::Broken),
            };
            // A server without ranges begins at the start.
            let skipped = skip.min(chunk.len() as u64);
            skip -= skipped;
            let mut bytes = &chunk[skipped as usize..];
            if let Some(to) = to {
                let left = (to + 1).saturating_sub(*from);
                bytes = &bytes[..bytes.len().min(usize::try_from(left).unwrap_or(usize::MAX))];
            }
            if !bytes.is_empty() {
                self.state().last = None;
                *from += bytes.len() as u64;
                loading.bytes(bytes);
            }
            if to.is_some_and(|to| *from > to) {
                return Ok(Came::Whole);
            }
        }
    }
}

impl File {
    /// Whether an answer is of the file the first one was of. It adds what
    /// that says of it.
    fn is_same(
        &mut self,
        headers: &HeaderMap,
        status: u16,
        length: Option<u64>,
        checked: bool,
    ) -> bool {
        let tag = text(headers, header::ETAG).filter(|tag| tag.starts_with('"'));
        // A date of this very second names no version: the file may change
        // within it, or the server says "now" each time.
        let modified = text(headers, header::LAST_MODIFIED)
            .filter(|modified| Some(*modified) != text(headers, header::DATE));
        let same = match (&self.tag, tag, &self.modified, modified) {
            (Some(known), Some(tag), ..) => known == tag,
            (_, _, Some(known), Some(modified)) => known == modified,
            // The whole file, asked for a part of the one it had.
            _ => !(status == 200 && checked && self.ranges),
        };
        if !same || self.length.zip(length).is_some_and(|(a, b)| a != b) {
            return false;
        }
        let keep = |known: &mut Option<String>, said: Option<&str>| {
            if known.is_none() {
                *known = said.map(str::to_owned);
            }
        };
        keep(&mut self.tag, tag);
        keep(&mut self.modified, modified);
        self.length = self.length.or(length);
        self.ranges |= status == 206;
        true
    }
}

/// `bytes 0-1/2048`: where it begins, and how long the file is.
fn range(headers: &HeaderMap) -> Option<(u64, Option<u64>)> {
    let value = text(headers, header::CONTENT_RANGE)?.to_ascii_lowercase();
    let (part, length) = value.strip_prefix("bytes ")?.split_once('/')?;
    let begins = part.split('-').next()?.trim().parse().ok()?;
    Some((begins, length.trim().parse().ok()))
}

/// The ending of the name in a request's address.
fn ending(request: &MediaRequest) -> Option<String> {
    let name = request.url.path_segments()?.next_back()?;
    let (_, ending) = name.rsplit_once('.')?;
    (!ending.is_empty()).then(|| ending.to_ascii_lowercase())
}

#[cfg(test)]
mod tests;
