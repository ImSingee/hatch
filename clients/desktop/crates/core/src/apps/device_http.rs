//! The HTTP server an App has on this device (`docs/device-http.md`): Hatch
//! listens, judges who asks ([`check`]) and hands the App what it let in.
//!
//! A [`Server`] is one App's. Whether it listens follows from what the App
//! asked for, whether the App is on screen, and the networks
//! ([`State::standing`]); everything else here carries that out.

pub mod check;
pub mod keys;
pub mod net;
pub mod restarts;
mod serve;

use check::Access;
use hyper::{HeaderMap, StatusCode};
use keys::Keys;
use net::{Place, Places};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::sync::{Semaphore, oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

/// What the name of the cookie with a server's key starts with; its port
/// follows.
const COOKIES: &str = "hatch-";
/// Requests an App works on at the same time.
const MAX_WAITING: usize = 8;
/// How long a request counts as worked on while the App does not say that it
/// is done with it.
const WORK: Duration = Duration::from_secs(120);
/// An App that hears that nobody waits any more says something in this time,
/// or its engine has stopped.
const SILENT: Duration = Duration::from_secs(10);
/// Connections of all servers together: a process may open only so many
/// files.
const MAX_CONNECTIONS: usize = 96;
/// The ports an App may wish for: those below are the system's.
const PORTS: std::ops::RangeInclusive<u64> = 1024..=65535;

/// The state of an App that has no server.
pub static NONE: LazyLock<Value> = LazyLock::new(|| {
    json!({
        "running": false,
        "link": null,
        "addresses": [],
        "port": null,
        "reason": null,
        "inBackground": false,
    })
});

/// What an App hears, and what the device does for a server.
pub trait Outside: Send + Sync {
    /// A request for the App, with the id it answers it by.
    fn request(&self, request: Value);
    /// Nobody waits for the answer to request `id` any more. The App says
    /// something then, whatever it is ([`Server::heard`]).
    fn left(&self, id: &str);
    /// The App said nothing: its engine has stopped, or hangs.
    fn silent(&self);
    /// The state changed ([`Server::state`]).
    fn changed(&self, state: Value);
    /// It listens now, or no longer does.
    fn listens(&self, listens: bool);
}

/// The App's answer to a request, checked.
#[derive(Debug, Clone, PartialEq)]
pub struct DeviceAnswer {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

/// What an App starts its server with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Wish {
    pub access: Access,
    pub background: bool,
    pub port: Option<u16>,
}

impl Wish {
    /// Reads `start`'s arguments; an error says what is wrong with them.
    pub fn read(input: &Map<String, Value>) -> Result<Self, String> {
        let given = |name: &str| input.get(name).filter(|value| !value.is_null());
        let access = match given("access") {
            None => Some(Access::Link),
            Some(access) => access.as_str().and_then(Access::read),
        };
        let background = match given("background") {
            None => Some(false),
            Some(background) => background.as_bool(),
        };
        let port = match given("port") {
            None => Some(None),
            Some(port) => port
                .as_u64()
                .filter(|port| PORTS.contains(port))
                .and_then(|port| u16::try_from(port).ok())
                .map(Some),
        };
        Ok(Self {
            access: access.ok_or("The access of a server is link or open.")?,
            background: background.ok_or("background is true or false.")?,
            port: port.ok_or("The port of a server is a number from 1024 to 65535.")?,
        })
    }
}

/// A request the App was handed and is not done with.
struct Handed {
    /// Who waits for the answer. Without one it still counts: the App goes on
    /// with what a sender left behind.
    sender: Option<oneshot::Sender<DeviceAnswer>>,
    at: Instant,
}

/// Whether a server listens, or why not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Standing {
    Listens,
    Waits(&'static str),
    Ended,
}

/// The sockets of a server, one for each network, all on the same port.
struct Listening {
    places: Vec<Place>,
    port: u16,
    accepts: Vec<JoinHandle<()>>,
    /// Dropped with it: its sockets close and its connections end.
    _open: watch::Sender<()>,
}

#[derive(Default)]
struct State {
    wish: Option<Wish>,
    on_screen: bool,
    /// The network changed under a server everyone may ask, and the user has
    /// not seen the App since.
    changed: bool,
    places: Vec<Place>,
    listening: Option<Listening>,
    /// The sockets closed last, until they are.
    closing: Vec<JoinHandle<()>>,
    /// No port could be had.
    failed: bool,
    ended: bool,
    /// Whether the App's grant stands could not be learned for a while.
    unconfirmed: bool,
    handed: HashMap<String, Handed>,
    /// How often the App said something.
    heard: u64,
    /// What the App was told last.
    told: Value,
}

impl State {
    fn standing(&self) -> Standing {
        let Some(wish) = self.wish else {
            return Standing::Ended;
        };
        if self.unconfirmed {
            Standing::Waits("unconfirmed")
        } else if self.places.is_empty() {
            Standing::Waits("no-network")
        } else if self.on_screen {
            Standing::Listens
        } else if !wish.background {
            Standing::Waits("off-screen")
        } else if wish.access == Access::Open && self.changed {
            Standing::Waits("network-changed")
        } else {
            Standing::Listens
        }
    }

    /// Why nobody can reach it, though it has not ended.
    fn reason(&self) -> Option<&'static str> {
        match self.standing() {
            Standing::Waits(reason) => Some(reason),
            Standing::Listens if self.failed => Some("no-port"),
            Standing::Listens | Standing::Ended => None,
        }
    }

    fn port_wished(&self) -> Option<u16> {
        self.wish?.port
    }

    /// The device is in `places` now; whether that may be elsewhere, which
    /// the user did not see if the App is off screen.
    fn goes_to(&mut self, places: Vec<Place>) -> bool {
        let elsewhere = net::is_elsewhere(&self.places, &places);
        self.places = places;
        self.changed |= elsewhere && !self.on_screen;
        elsewhere
    }

    /// Whether what listens is what should.
    fn is_settled(&self) -> bool {
        match (self.standing(), &self.listening) {
            (Standing::Listens, Some(listening)) => {
                net::same_addresses(&listening.places, &self.places)
            }
            (Standing::Listens, None) => self.failed,
            (_, listening) => listening.is_none(),
        }
    }
}

/// What the servers of an account's Apps share.
pub struct Servers {
    runtime: tokio::runtime::Handle,
    places: Places,
    keys: Keys,
    connections: Arc<Semaphore>,
    /// The connections of each sender, to whichever server.
    senders: serve::Senders,
}

impl Servers {
    pub fn new(runtime: tokio::runtime::Handle, places: Places, keys: Keys) -> Arc<Self> {
        Arc::new(Self {
            runtime,
            places,
            keys,
            connections: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
            senders: serve::Senders::default(),
        })
    }

    /// The App has no key any more: what was given away is worth nothing,
    /// also when it may have a server again.
    pub fn forget(&self, app: &str) -> Result<(), String> {
        self.keys.forget(app)
    }

    /// Another key for the App, which has no server now.
    pub fn renew(&self, app: &str) -> Result<Value, String> {
        self.keys.renew(app)?;
        Ok(NONE.clone())
    }

    /// Nothing is kept from now on: the account's sessions ended.
    pub fn end(&self) {
        self.keys.end();
    }
}

/// One App's server.
pub struct Server {
    app: String,
    servers: Arc<Servers>,
    outside: Box<dyn Outside>,
    /// One change of the sockets at a time.
    turn: tokio::sync::Mutex<()>,
    state: Mutex<State>,
}

impl Server {
    pub fn new(
        app: &str,
        servers: Arc<Servers>,
        on_screen: bool,
        outside: Box<dyn Outside>,
    ) -> Arc<Self> {
        Arc::new(Self {
            app: app.to_owned(),
            servers,
            outside,
            turn: tokio::sync::Mutex::default(),
            state: Mutex::new(State {
                on_screen,
                // The networks of before are not known to be the same.
                changed: !on_screen,
                told: NONE.clone(),
                ..State::default()
            }),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts it, or gives the running one other options; [`Self::settled`]
    /// says what came of it.
    pub fn begin(self: &Arc<Self>, wish: Wish) -> Result<(), String> {
        self.servers.keys.key(&self.app)?;
        {
            let mut state = self.state();
            if state.ended {
                return Err("The App's session ended.".into());
            }
            let before = state.wish.replace(wish);
            let places = (self.servers.places)();
            if !state.places.is_empty() {
                state.goes_to(places);
            } else {
                state.places = places;
            }
            state.failed = false;
            // Other rules, or another port: what is open is not what was
            // asked for.
            let same = |before: Wish| before.access == wish.access;
            let port = state.listening.as_ref().map(|listening| listening.port);
            if !before.is_some_and(same) || wish.port.is_some_and(|wish| port != Some(wish)) {
                self.paused(&mut state);
            }
        }
        Ok(())
    }

    /// Its state once it listens where it can.
    pub async fn settled(self: &Arc<Self>) -> Result<Value, String> {
        self.settle().await;
        if self.state().failed {
            self.stop();
            return Err("No port of this device is free.".into());
        }
        Ok(self.said())
    }

    /// Ends it at once, and tells the App.
    pub fn stop(&self) {
        let mut state = self.state();
        if state.wish.take().is_some() {
            self.closed(&mut state);
            self.tell(&mut state);
        }
    }

    /// The App's session is gone, and with it the server for good.
    pub fn end(&self) {
        let mut state = self.state();
        state.ended = true;
        state.wish = None;
        self.closed(&mut state);
    }

    /// Whose it is.
    pub fn app(&self) -> &str {
        &self.app
    }

    /// Whether others can reach it now.
    pub fn is_open(&self) -> bool {
        self.state().listening.is_some()
    }

    /// Why nobody can, though it has not ended.
    pub fn reason(&self) -> Option<&'static str> {
        self.state().reason()
    }

    /// Whether the App's grant is known to stand. Until it is, nobody is let
    /// in, but nothing has ended.
    pub fn set_confirmed(self: &Arc<Self>, confirmed: bool) {
        let mut state = self.state();
        if state.unconfirmed != confirmed {
            return;
        }
        state.unconfirmed = !confirmed;
        self.reconsider(state);
    }

    /// The App said something: its engine runs.
    pub fn heard(&self) {
        self.state().heard += 1;
    }

    /// The options it runs with.
    pub fn wish(&self) -> Option<Wish> {
        self.state().wish
    }

    /// A new key: who has the link of before is let in no more.
    pub fn renew(&self) -> Result<Value, String> {
        self.servers.keys.renew(&self.app)?;
        let mut state = self.state();
        let said = self.tells(&state);
        state.told = said.clone();
        Ok(said)
    }

    /// The App is on screen now, or left it.
    pub fn set_on_screen(self: &Arc<Self>, on_screen: bool) {
        let mut state = self.state();
        if state.on_screen == on_screen {
            return;
        }
        state.on_screen = on_screen;
        if on_screen {
            state.changed = false;
            state.failed = false;
        }
        self.reconsider(state);
    }

    /// This device may be in other networks now, or have been without one
    /// (`lost`): the next one may give it the same address.
    pub fn network_changed(self: &Arc<Self>, lost: bool) {
        let mut state = self.state();
        // Read in turn: this comes from several threads, and the last one
        // to write has to be the last one that looked.
        let places = (self.servers.places)();
        if !state.goes_to(places) && !lost {
            return;
        }
        state.changed = !state.on_screen;
        state.failed = false;
        self.reconsider(state);
    }

    /// The App's answer to request `id`, with which it is done; whether
    /// somebody still waited for it.
    pub fn respond(&self, id: &str, answer: DeviceAnswer) -> bool {
        let handed = self.state().handed.remove(id);
        let sender = handed.and_then(|handed| handed.sender);
        sender.is_some_and(|sender| sender.send(answer).is_ok())
    }

    /// Nobody waits for the answer to request `id` any more, if anyone did:
    /// the App hears it, and has to show that it runs.
    fn leave(self: &Arc<Self>, id: &str) {
        let before = {
            let mut state = self.state();
            let handed = state.handed.get_mut(id);
            if handed.and_then(|handed| handed.sender.take()).is_none() {
                return;
            }
            self.outside.left(id);
            state.heard
        };
        self.expect_word(before);
    }

    /// Whoever waited is gone, and the App knows: an engine that runs says
    /// something then, after the `before` it said until now.
    fn expect_word(self: &Arc<Self>, before: u64) {
        let server = Arc::downgrade(self);
        self.servers.runtime.spawn(async move {
            tokio::time::sleep(SILENT).await;
            let Some(server) = server.upgrade() else {
                return;
            };
            let silent = {
                let state = server.state();
                state.wish.is_some() && state.heard == before
            };
            if silent {
                server.outside.silent();
            }
        });
    }

    /// The App gave no answer that can be sent to request `id`.
    pub fn refuse(&self, id: &str) {
        let answer = DeviceAnswer {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            headers: HeaderMap::new(),
            body: Vec::new(),
        };
        self.respond(id, answer);
    }

    /// Its state, as the App hears it.
    pub fn said(&self) -> Value {
        self.tells(&self.state())
    }

    fn tells(&self, state: &State) -> Value {
        if state.standing() == Standing::Ended {
            return NONE.clone();
        }
        let reason = state.reason();
        let listening = state.listening.as_ref().filter(|_| reason.is_none());
        let addresses: Vec<String> = listening
            .into_iter()
            .flat_map(|listening| {
                let at = |place: &Place| SocketAddrV4::new(place.address, listening.port);
                listening.places.iter().map(at)
            })
            .map(|at| format!("http://{at}"))
            .collect();
        let key = match state.wish.map(|wish| wish.access) {
            Some(Access::Link) => self.servers.keys.known(&self.app),
            _ => None,
        };
        let link = addresses.first().map(|address| match &key {
            Some(key) => format!("{address}/?{}={key}", check::KEY),
            None => format!("{address}/"),
        });
        json!({
            "running": true,
            "link": link,
            "addresses": addresses,
            "port": listening.map(|listening| listening.port),
            "reason": reason,
            "inBackground": state.wish.is_some_and(|wish| wish.background),
        })
    }

    /// Nothing listens from now on, and nobody waits for an answer; whether
    /// anyone did.
    fn closed(&self, state: &mut State) -> bool {
        let mut waited = false;
        for (id, handed) in &mut state.handed {
            if handed.sender.take().is_some() {
                self.outside.left(id);
                waited = true;
            }
        }
        if let Some(listening) = state.listening.take() {
            state.closing.extend(listening.accepts);
            self.outside.listens(false);
        }
        waited
    }

    /// [`Self::closed`] for a server that goes on, if the App still runs.
    fn paused(self: &Arc<Self>, state: &mut State) {
        if self.closed(state) {
            self.expect_word(state.heard);
        }
    }

    /// Closes at once what should not listen, and has the rest opened.
    fn reconsider(self: &Arc<Self>, mut state: MutexGuard<'_, State>) {
        if !state.is_settled() {
            self.paused(&mut state);
        }
        if state.is_settled() {
            self.tell(&mut state);
            return;
        }
        drop(state);
        let server = self.clone();
        self.servers.runtime.spawn(async move {
            server.settle().await;
        });
    }

    /// Tells the App its state, unless it knows.
    fn tell(&self, state: &mut State) {
        let said = self.tells(state);
        if !state.ended && state.told != said {
            state.told = said.clone();
            self.outside.changed(said);
        }
    }

    /// Opens the sockets the state asks for, as long as it asks for others.
    async fn settle(self: &Arc<Self>) {
        let _turn = self.turn.lock().await;
        loop {
            let (places, wished, ports, closing) = {
                let mut state = self.state();
                if state.is_settled() {
                    self.tell(&mut state);
                    return;
                }
                self.paused(&mut state);
                let wished = state.port_wished();
                let ports = [wished, self.servers.keys.port(&self.app)];
                let closing = std::mem::take(&mut state.closing);
                (state.places.clone(), wished, ports, closing)
            };
            // The port they had is free then.
            for socket in closing {
                let _ = socket.await;
            }
            let opened = open(&places, ports.into_iter().flatten()).await;
            let mut state = self.state();
            // It ended, moved or was asked for another port meanwhile: these
            // are not the ones.
            if state.standing() != Standing::Listens
                || !net::same_addresses(&state.places, &places)
                || state.port_wished() != wished
            {
                continue;
            }
            let Some((port, sockets)) = opened else {
                log::warn!("hatch: no port is free for the server of an App");
                state.failed = true;
                continue;
            };
            self.servers.keys.keep_port(&self.app, port);
            let (open, closing) = watch::channel(());
            let accept = |(place, socket): (&Place, TcpListener)| {
                let server = self.clone();
                let accept = serve::accept(server, *place, port, socket, closing.clone());
                self.servers.runtime.spawn(accept)
            };
            let accepts = places.iter().zip(sockets).map(accept).collect();
            state.listening = Some(Listening {
                places,
                port,
                accepts,
                _open: open,
            });
            self.outside.listens(true);
        }
    }
}

/// A socket in each of `places`, all on one port: the first of `ports` that
/// is free everywhere, or any other.
async fn open(
    places: &[Place],
    ports: impl Iterator<Item = u16>,
) -> Option<(u16, Vec<TcpListener>)> {
    /// The system's pick for one network may be taken in another.
    const PICKS: usize = 5;
    for wish in ports.chain(std::iter::repeat_n(0, PICKS)) {
        let mut port = wish;
        let mut sockets = Vec::new();
        for place in places {
            let Ok(socket) = listen(place.address, port).await else {
                break;
            };
            let Ok(at) = socket.local_addr() else { break };
            port = at.port();
            sockets.push(socket);
        }
        if sockets.len() == places.len() {
            return Some((port, sockets));
        }
    }
    None
}

async fn listen(address: Ipv4Addr, port: u16) -> std::io::Result<TcpListener> {
    let at = SocketAddrV4::new(address, port);
    let bind = |again: bool| {
        // Unlike `TcpListener::bind`, it does not share a port by itself.
        let socket = TcpSocket::new_v4()?;
        if again {
            socket.set_reuseaddr(true)?;
        }
        socket.bind(at.into())?;
        socket.listen(64)
    };
    let refused = match bind(false) {
        Err(error) if cfg!(unix) && error.kind() == std::io::ErrorKind::AddrInUse => error,
        bound => return bound,
    };
    // Taken by connections of ours that have ended but for the system's
    // wait, or by a program that listens. Only the second one answers, and
    // its port must not be taken from it.
    let answers = tokio::time::timeout(Duration::from_secs(1), TcpStream::connect(at)).await;
    match answers {
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::ConnectionRefused => bind(true),
        _ => Err(refused),
    }
}

#[cfg(test)]
mod tests;
