//! Sound and video of native Apps (`docs/media.md`): the core's rules
//! ([`hatch_desktop_core::media`]) on `AVPlayer`, with the system's controls.

use super::macos_apps::seen;
use crate::shell::DesktopHost;
use controls::NowPlaying;
use dispatch2::{DispatchQueue, DispatchRetained, MainThreadBound};
use hatch_desktop_core::media::center::{
    self, Device, Job, MediaCenter, Owner, Parts, Position, Report,
};
use hatch_desktop_core::media::loader::{About, Clients, Load, Loader, Loading, Lost, Part, Waits};
use hatch_desktop_core::media::{Failure, VIEW};
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{
    AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject,
};
use nsh_platform_macos::objc2::{
    AnyThread, DefinedClass, MainThreadMarker, Message, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::NSView;
use nsh_platform_macos::objc2_foundation::{
    NSActivityOptions, NSData, NSDictionary, NSError, NSIntersectionRect,
    NSKeyValueObservingOptions, NSNotification, NSNotificationCenter, NSNumber,
    NSObjectNSKeyValueObserverRegistration, NSProcessInfo, NSString, NSURL, NSUUID, ns_string,
};
use nsh_platform_macos::{AppView, FocusDirection, NativeComponent};
use objc2_av_foundation::{
    AVAssetReferenceRestrictions, AVAssetResourceLoader, AVAssetResourceLoaderDelegate,
    AVAssetResourceLoadingRequest, AVLayerVideoGravityResizeAspect, AVPlayer,
    AVPlayerActionAtItemEnd, AVPlayerAudiovisualBackgroundPlaybackPolicy, AVPlayerItem,
    AVPlayerItemDidPlayToEndTimeNotification, AVPlayerItemFailedToPlayToEndTimeNotification,
    AVPlayerItemStatus, AVPlayerLayer, AVPlayerStatus, AVPlayerTimeControlStatus, AVURLAsset,
    AVURLAssetReferenceRestrictionsKey,
};
use objc2_core_media::{CMTime, kCMTimeZero};
use objc2_uniform_type_identifiers::{UTType, UTTypeAudiovisualContent};
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::rc::{Rc, Weak};
use std::sync::Arc;
use std::time::{Duration, Instant};

mod controls;

thread_local! {
    /// The one of this process.
    static CENTER: RefCell<Option<MediaCenter>> = const { RefCell::new(None) };
    static PLAYER: RefCell<Option<Player>> = const { RefCell::new(None) };
}

/// Apps play from now on. On the main thread, once, before the host starts.
pub fn serve_media(host: &Arc<DesktopHost>, user_agent: &str, runtime: tokio::runtime::Handle) {
    use center::Player as _;
    let mtm = MainThreadMarker::new().expect("the main thread");
    let clients = Clients::new(user_agent);
    let tell = |id, report| OnMain.run(Box::new(move |center| center.reported(id, report)));
    let player = Player::new(mtm, clients.clone(), runtime.clone(), Box::new(tell));
    let command = |wanted| OnMain.run(Box::new(move |center| center.command(wanted)));
    let controls = NowPlaying::new(mtm, runtime.clone(), Arc::new(command));
    let center = MediaCenter::new(Parts {
        device: Box::new(player.clone()),
        controls: Box::new(controls),
        host: host.serve_media(Arc::new(OnMain)),
        player: Arc::new(OnMain),
        clients,
        runtime,
    });
    PLAYER.set(Some(player));
    CENTER.set(Some(center));
}

/// The app quits: what plays stops, and its place is kept.
pub(super) fn quit() {
    if let Some(mut center) = CENTER.take() {
        center.quit();
    }
    PLAYER.set(None);
}

/// Whether something loads or plays.
pub(super) fn plays() -> bool {
    PLAYER.with_borrow(|player| {
        let player = player.as_ref();
        player.is_some_and(|player| player.0.activity.borrow().is_some())
    })
}

/// `HatchMediaView` for the engines of `owner`'s App.
pub(super) fn register_picture(view: &AppView, owner: Owner) {
    // None once the app quits.
    if let Some(player) = PLAYER.with_borrow(Clone::clone) {
        view.register_component(VIEW, Rc::new(move |_| player.picture(owner.clone())));
    }
}

/// Looks again whether the user can see a picture, which AppKit does not tell.
pub(super) fn look() {
    PLAYER.with_borrow(|player| {
        if let Some(player) = player {
            player.0.light();
        }
    });
}

/// Runs the center's jobs on the main thread, where it lives.
struct OnMain;

impl center::Player for OnMain {
    fn run(&self, job: Job) {
        super::on_main(Box::new(move || {
            CENTER.with_borrow_mut(|center| {
                if let Some(center) = center {
                    job(center);
                }
            });
        }));
    }
}

/// Tells the center what load `id` does. It must return before that hears.
pub(super) type Tell = Box<dyn Fn(u64, Report)>;

/// The device's player on `AVPlayer`, and the views that show its picture.
#[derive(Clone)]
pub(super) struct Player(Rc<Inner>);

struct Inner {
    this: Weak<Inner>,
    mtm: MainThreadMarker,
    clients: Clients,
    runtime: tokio::runtime::Handle,
    waits: Waits,
    tell: Tell,
    /// Another one once it broke.
    player: RefCell<Retained<AVPlayer>>,
    broken: RefCell<Option<Watch>>,
    item: RefCell<Option<Rc<Item>>>,
    /// Counts the items, each load of the same one too.
    items: Cell<u64>,
    pictures: RefCell<Vec<Picture>>,
    /// Whose video it plays.
    shown: RefCell<Option<Owner>>,
    activity: Activity,
    display: Activity,
}

/// What the system keeps on for the player, until it ends.
pub(super) type Activity = RefCell<Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>>;

struct Picture {
    owner: Owner,
    view: Retained<NSView>,
    layer: Retained<AVPlayerLayer>,
}

/// What it has loaded.
struct Item {
    number: u64,
    load: Load,
    item: Retained<AVPlayerItem>,
    loader: Arc<Loader>,
    /// Asked to play: `AVPlayer` may pause itself.
    plays: Cell<bool>,
    rate: Cell<f64>,
    /// Where to begin, until the item is ready for it.
    start: Cell<Option<f64>>,
    seeks: Cell<u32>,
    sought: Cell<Option<Sought>>,
    /// The system paused it, and may go on with it.
    stopped: Cell<bool>,
    /// The resource loader does not keep its delegate.
    _delegate: Retained<LoaderDelegate>,
    _watches: Vec<Watch>,
}

impl Item {
    /// The item can be played, but no more of it came: `AVPlayer` plays what
    /// it has and never asks again.
    fn lost(&self) -> bool {
        self.start.get().is_none() && self.loader.failure().is_some()
    }

    /// `seconds` is no place from before a seek. `AVPlayer` may play from the
    /// new place for many seconds before it says that the seek is done.
    fn arrived(&self, seconds: f64) -> bool {
        let Some(mut sought) = self.sought.get().filter(|_| self.seeks.get() > 0) else {
            return true;
        };
        // At the highest rate there is.
        let played = sought.since.elapsed().as_secs_f64() * 2.0;
        let after = |place: f64| (place - 0.1..=place + played + 0.1).contains(&seconds);
        // Where both may be, it is the old one until the new one was seen.
        sought.arrived |= after(sought.to) && !after(sought.from);
        self.sought.set(Some(sought));
        sought.arrived
    }
}

/// The last seek.
#[derive(Clone, Copy)]
struct Sought {
    from: f64,
    to: f64,
    since: Instant,
    /// The player was seen at the new place.
    arrived: bool,
}

impl Player {
    pub(super) fn new(
        mtm: MainThreadMarker,
        clients: Clients,
        runtime: tokio::runtime::Handle,
        tell: Tell,
    ) -> Self {
        Self::waiting(mtm, clients, runtime, Waits::default(), tell)
    }

    fn waiting(
        mtm: MainThreadMarker,
        clients: Clients,
        runtime: tokio::runtime::Handle,
        waits: Waits,
        tell: Tell,
    ) -> Self {
        let inner = Rc::new_cyclic(|this| Inner {
            this: this.clone(),
            mtm,
            clients,
            runtime,
            waits,
            tell,
            player: RefCell::new(player(mtm)),
            broken: RefCell::default(),
            item: RefCell::default(),
            items: Cell::default(),
            pictures: RefCell::default(),
            shown: RefCell::default(),
            activity: RefCell::default(),
            display: RefCell::default(),
        });
        inner.watch_player();
        Self(inner)
    }

    /// The picture of `owner`'s video, whole and centred.
    /// Empty while the App plays none.
    pub(super) fn picture(&self, owner: Owner) -> Box<dyn NativeComponent> {
        let view = NSView::new(self.0.mtm);
        // SAFETY: a constant of the framework, and a layer on the main thread.
        let layer = unsafe {
            let layer = AVPlayerLayer::playerLayerWithPlayer(None);
            if let Some(gravity) = AVLayerVideoGravityResizeAspect {
                layer.setVideoGravity(gravity);
            }
            layer
        };
        // Its own layer, which AppKit keeps as large as the view.
        view.setLayer(Some(&layer));
        view.setWantsLayer(true);
        self.0.pictures.borrow_mut().push(Picture {
            owner,
            view: view.clone(),
            layer: layer.clone(),
        });
        self.0.draw();
        Box::new(PictureView {
            view,
            layer,
            player: Rc::downgrade(&self.0),
        })
    }
}

/// A player as it is new.
fn player(mtm: MainThreadMarker) -> Retained<AVPlayer> {
    // SAFETY: plain settings of a new player, on the main thread.
    unsafe {
        let player = AVPlayer::new(mtm);
        player.setActionAtItemEnd(AVPlayerActionAtItemEnd::Pause);
        // Its requests come from here: another device could not make them.
        player.setAllowsExternalPlayback(false);
        // A video's sound goes on without its picture.
        player.setAudiovisualBackgroundPlaybackPolicy(
            AVPlayerAudiovisualBackgroundPlaybackPolicy::ContinuesIfPossible,
        );
        player
    }
}

struct PictureView {
    view: Retained<NSView>,
    layer: Retained<AVPlayerLayer>,
    player: Weak<Inner>,
}

impl NativeComponent for PictureView {
    fn view(&self) -> Retained<NSView> {
        self.view.clone()
    }

    fn set_prop(&mut self, _name: &str, _value: Option<&Value>) {}

    fn focus(&mut self, _direction: FocusDirection) -> bool {
        false
    }
}

impl Drop for PictureView {
    fn drop(&mut self) {
        // SAFETY: on the main thread, as every component is.
        unsafe { self.layer.setPlayer(None) };
        if let Some(player) = self.player.upgrade() {
            let gone = |picture: &Picture| picture.layer == self.layer;
            player.pictures.borrow_mut().retain(|one| !gone(one));
            player.light();
        }
    }
}

impl Device for Player {
    fn load(&mut self, load: Load) {
        self.0.load(load);
    }

    fn play(&mut self) {
        let Some(item) = self.0.item() else {
            return;
        };
        if item.lost() {
            return self.0.again(&item, self.0.seconds(), true);
        }
        item.plays.set(true);
        item.stopped.set(false);
        self.0.begin(&item);
    }

    fn pause(&mut self) {
        if let Some(item) = self.0.item() {
            item.plays.set(false);
            item.stopped.set(false);
        }
        self.0.pause();
    }

    fn seek(&mut self, seconds: f64) {
        let Some(item) = self.0.item() else {
            return;
        };
        if item.start.get().is_some() {
            item.start.set(Some(seconds));
        } else if item.lost() {
            self.0.again(&item, seconds, item.plays.get());
        } else {
            self.0.seek(&item, seconds);
        }
    }

    fn resumed(&mut self) -> bool {
        let Some(item) = self.0.item().filter(|item| item.stopped.take()) else {
            return false;
        };
        // SAFETY: on the main thread.
        let plays = unsafe { self.0.player.borrow().rate() } != 0.0;
        item.plays.set(plays);
        item.stopped.set(!plays);
        plays
    }

    fn set_rate(&mut self, rate: f64) {
        if let Some(item) = self.0.item() {
            item.rate.set(rate);
            if item.plays.get() {
                self.0.begin(&item);
            }
        }
    }

    fn position(&self) -> Option<Position> {
        let item = self.0.item()?;
        if item.start.get().is_some() {
            return None;
        }
        // SAFETY: on the main thread.
        let (seconds, duration) = unsafe {
            (
                item.item.currentTime().seconds(),
                item.item.duration().seconds(),
            )
        };
        let duration = duration.is_finite().then_some(duration);
        item.arrived(seconds).then_some((seconds, duration))
    }

    fn unload(&mut self) {
        self.0.unload();
    }

    fn show_video(&mut self, owner: Option<&Owner>) {
        if self.0.shown.borrow().as_ref() != owner {
            *self.0.shown.borrow_mut() = owner.cloned();
            self.0.draw();
        }
    }

    fn keeps_awake(&mut self, awake: bool) {
        // macOS itself stays awake while sound comes out.
        let how = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep;
        keep(&self.0.activity, awake, how, ns_string!("An App plays"));
        self.0.light();
    }
}

/// Whether what is above `view` lets any of it show: an App may have
/// scrolled it away. `visibleRect` knows no clip of a layer.
fn in_sight(view: &NSView) -> bool {
    let place = |view: &NSView| view.convertRect_toView(view.bounds(), None);
    let mut part = place(view);
    // SAFETY: on the main thread, and each is kept while it is asked.
    let above = |view: &NSView| unsafe { view.superview() };
    let mut next = above(view);
    while let Some(view) = next {
        next = above(&view);
        let clips = view.layer().is_some_and(|layer| layer.masksToBounds());
        if clips || view.clipsToBounds() || next.is_none() {
            part = NSIntersectionRect(part, place(&view));
        }
    }
    part.size.width > 0.0 && part.size.height > 0.0
}

/// Begins or ends `activity`, if it is not so already.
pub(super) fn keep(activity: &Activity, on: bool, how: NSActivityOptions, why: &NSString) {
    let mut activity = activity.borrow_mut();
    let process = NSProcessInfo::processInfo();
    if !on {
        if let Some(activity) = activity.take() {
            // SAFETY: the one it began.
            unsafe { process.endActivity(&activity) };
        }
    } else if activity.is_none() {
        *activity = Some(process.beginActivityWithOptions_reason(how, why));
    }
}

/// What a worker holds of the main thread's. It is let go of there later:
/// the main thread may be waiting for the worker, as the app quits.
struct Bound<T: 'static>(Option<MainThreadBound<T>>);

impl<T> Bound<T> {
    fn new(what: T, mtm: MainThreadMarker) -> Self {
        Self(Some(MainThreadBound::new(what, mtm)))
    }

    fn get(&self, mtm: MainThreadMarker) -> &T {
        self.0.as_ref().expect("held until it is dropped").get(mtm)
    }
}

impl<T> Drop for Bound<T> {
    fn drop(&mut self) {
        let held = self.0.take();
        if MainThreadMarker::new().is_none() {
            super::on_main(Box::new(move || drop(held)));
        }
    }
}

impl Inner {
    fn item(&self) -> Option<Rc<Item>> {
        self.item.borrow().clone()
    }

    fn seconds(&self) -> f64 {
        // SAFETY: on the main thread.
        unsafe { self.player.borrow().currentTime().seconds() }
    }

    fn pause(&self) {
        // SAFETY: on the main thread.
        unsafe { self.player.borrow().pause() };
    }

    /// Every picture shows the player, or none.
    fn draw(&self) {
        let (player, shown) = (self.player.borrow(), self.shown.borrow());
        for picture in &*self.pictures.borrow() {
            let shows = shown.as_ref() == Some(&picture.owner);
            // SAFETY: on the main thread.
            unsafe { picture.layer.setPlayer(shows.then_some(&**player)) };
        }
        self.light();
    }

    /// Keeps the display on while the user watches: a video plays, or loads
    /// to, and its picture is in sight. `AVPlayer`'s own setting goes by the
    /// video alone, and keeps it on for a paused one and one without a view.
    fn light(&self) {
        let shown = self.shown.borrow();
        let watched = self.activity.borrow().is_some()
            && self.pictures.borrow().iter().any(|picture| {
                shown.as_ref() == Some(&picture.owner)
                    && seen(&picture.view)
                    && in_sight(&picture.view)
            });
        let how = NSActivityOptions::IdleDisplaySleepDisabled;
        keep(
            &self.display,
            watched,
            how,
            ns_string!("An App shows a video"),
        );
    }

    /// Runs `then` with the player on the main thread, later.
    fn later<T>(&self, then: impl Fn(&Rc<Inner>, T) + 'static) -> impl Fn(T) + Send + Sync + 'static
    where
        T: Send + 'static,
    {
        let bound = Arc::new(Bound::new((self.this.clone(), then), self.mtm));
        move |what| {
            let bound = bound.clone();
            super::on_main(Box::new(move || {
                let mtm = MainThreadMarker::new().expect("the main thread");
                let (inner, then) = bound.get(mtm);
                if let Some(inner) = inner.upgrade() {
                    then(&inner, what);
                }
            }));
        }
    }

    // ---- what it is asked for ----

    fn load(&self, load: Load) {
        self.unload();
        // Says nothing of the item: it is never asked for.
        let name = NSUUID::UUID().UUIDString();
        let url = NSURL::URLWithString(&NSString::from_str(&format!("hatch-media://item/{name}")));
        let url = url.expect("an address");
        // A file that names others gets nothing from them.
        let none = NSNumber::new_usize(AVAssetReferenceRestrictions::ForbidAll.0);
        let number = self.items.get() + 1;
        self.items.set(number);
        let failed = self.later(move |inner: &Rc<Inner>, _: ()| {
            if let Some(item) = inner.numbered(number) {
                inner.request_failed(&item);
            }
        });
        let loader = Arc::new(Loader::waiting(
            &load,
            self.clients.clone(),
            self.runtime.clone(),
            self.waits,
            move |_| failed(()),
        ));
        let queue = DispatchQueue::new("app.hatch.desktop.media", None);
        let delegate = LoaderDelegate::new(loader.clone(), queue.clone());
        // SAFETY: the options are of the type each asks for, the delegate is
        // kept beside the item, and all of it is on the main thread.
        let item = unsafe {
            let options = NSDictionary::<NSString, AnyObject>::from_slices(
                &[AVURLAssetReferenceRestrictionsKey],
                &[none.as_ref()],
            );
            let asset = AVURLAsset::URLAssetWithURL_options(&url, Some(&options));
            let own = ProtocolObject::from_ref(&*delegate);
            asset
                .resourceLoader()
                .setDelegate_queue(Some(own), Some(&queue));
            AVPlayerItem::playerItemWithAsset(&asset, self.mtm)
        };
        let watches = self.watch_item(number, &item);
        let kept = Rc::new(Item {
            number,
            plays: Cell::new(load.plays),
            rate: Cell::new(load.rate),
            start: Cell::new(Some(load.seconds)),
            seeks: Cell::new(0),
            sought: Cell::new(None),
            stopped: Cell::new(false),
            load,
            item,
            loader,
            _delegate: delegate,
            _watches: watches,
        });
        *self.item.borrow_mut() = Some(kept.clone());
        // SAFETY: a new item, on the main thread.
        unsafe {
            self.player
                .borrow()
                .replaceCurrentItemWithPlayerItem(Some(&kept.item))
        };
    }

    /// Loads the same item again.
    fn again(&self, item: &Item, seconds: f64, plays: bool) {
        self.load(Load {
            seconds,
            plays,
            rate: item.rate.get(),
            ..item.load.clone()
        });
    }

    /// Plays, once there is something to.
    fn begin(&self, item: &Item) {
        if item.start.get().is_none() {
            // SAFETY: on the main thread.
            unsafe { self.player.borrow().setRate(item.rate.get() as f32) };
        }
    }

    fn seek(&self, item: &Item, seconds: f64) {
        item.seeks.set(item.seeks.get() + 1);
        item.sought.set(Some(Sought {
            from: self.seconds(),
            to: seconds,
            since: Instant::now(),
            arrived: false,
        }));
        let number = item.number;
        let done = self.later(move |inner: &Rc<Inner>, _: ()| {
            let Some(item) = inner.numbered(number) else {
                return;
            };
            item.seeks.set(item.seeks.get() - 1);
            if item.seeks.get() == 0 {
                inner.report(&item, Report::Measured);
            }
        });
        let done = block2::RcBlock::new(move |_: Bool| done(()));
        // SAFETY: the block only posts to the main thread.
        unsafe {
            let to = CMTime::with_seconds(seconds, 600);
            let player = self.player.borrow();
            player.seekToTime_toleranceBefore_toleranceAfter_completionHandler(
                to,
                kCMTimeZero,
                kCMTimeZero,
                &done,
            );
        }
    }

    fn unload(&self) {
        self.pause();
        // SAFETY: on the main thread.
        unsafe { self.player.borrow().replaceCurrentItemWithPlayerItem(None) };
        if let Some(item) = self.item.take() {
            item.loader.close();
        }
    }

    /// Item `number`, unless another took its place.
    fn numbered(&self, number: u64) -> Option<Rc<Item>> {
        self.item().filter(|item| item.number == number)
    }

    // ---- what AVPlayer says ----

    fn report(&self, item: &Item, report: Report) {
        (self.tell)(item.load.id, report);
    }

    fn watch_player(&self) {
        let player = self.player.borrow();
        let tell = self.later(|inner: &Rc<Inner>, _: Said| {
            // SAFETY: on the main thread.
            if unsafe { inner.player.borrow().status() } == AVPlayerStatus::Failed {
                inner.replace_player();
            }
        });
        let watch = Watch::new(&player, &[Said::Status], Box::new(tell));
        *self.broken.borrow_mut() = Some(watch);
    }

    /// An `AVPlayer` that failed, or lost the system's media services, plays
    /// nothing again. What it played fails, and may be tried again.
    fn replace_player(&self) {
        let item = self.item();
        // Where it stopped is where it goes on: the center does not ask the
        // new player.
        *self.broken.borrow_mut() = None;
        let old = self.player.replace(player(self.mtm));
        // SAFETY: on the main thread.
        unsafe { old.replaceCurrentItemWithPlayerItem(None) };
        self.watch_player();
        self.draw();
        if let Some(item) = item {
            self.report(&item, Failure::Failed.into());
        }
    }

    fn watch_item(&self, number: u64, item: &Retained<AVPlayerItem>) -> Vec<Watch> {
        let tell = || {
            Box::new(self.later(move |inner: &Rc<Inner>, said: Said| {
                if let Some(item) = inner.numbered(number) {
                    inner.heard(&item, said);
                }
            }))
        };
        // SAFETY: constants of the framework.
        let (ended, broke) = unsafe {
            (
                AVPlayerItemDidPlayToEndTimeNotification,
                AVPlayerItemFailedToPlayToEndTimeNotification,
            )
        };
        let own = Watch::new(item, &[Said::Status, Said::Duration], tell());
        own.listen(ended, sel!(ended:));
        own.listen(broke, sel!(broke:));
        let player = self.player.borrow();
        vec![own, Watch::new(&player, &[Said::Moved], tell())]
    }

    fn heard(&self, item: &Item, said: Said) {
        match said {
            // SAFETY: on the main thread.
            Said::Status => match unsafe { item.item.status() } {
                AVPlayerItemStatus::ReadyToPlay => self.ready(item),
                AVPlayerItemStatus::Failed => self.fail(item),
                _ => {}
            },
            Said::Duration => self.report(item, Report::Measured),
            Said::Moved => self.moved(item),
            Said::Ended => {
                item.plays.set(false);
                self.report(item, Report::Ended);
            }
            Said::Broke => self.fail(item),
        }
    }

    /// The item can be played: from where the queue said, then with sound.
    fn ready(&self, item: &Item) {
        let Some(start) = item.start.take() else {
            return;
        };
        if start > 0.0 {
            self.seek(item, start);
        }
        self.report(item, Report::Measured);
        if item.plays.get() {
            self.begin(item);
        }
    }

    fn moved(&self, item: &Item) {
        // SAFETY: on the main thread.
        let status = unsafe { self.player.borrow().timeControlStatus() };
        match status {
            AVPlayerTimeControlStatus::Playing => {
                if item.stopped.get() {
                    self.report(item, Report::Resumed);
                }
                self.report(item, Report::Moves(true));
            }
            AVPlayerTimeControlStatus::WaitingToPlayAtSpecifiedRate => {
                self.report(item, Report::Moves(false));
                self.check_failure(item);
            }
            _ => self.stands(item),
        }
    }

    /// At its end, on a failure and before it is ready `AVPlayer` stands
    /// still by itself, and says so in another way. Otherwise the system
    /// paused it, if it still stands a second later: told to go on right after
    /// a pause, it may stand for a moment, on a busy machine at a rate of 0.
    fn stands(&self, item: &Item) {
        // SAFETY: on the main thread.
        let well = unsafe {
            item.item.status() == AVPlayerItemStatus::ReadyToPlay && item.item.error().is_none()
        };
        if !item.plays.get() || item.start.get().is_some() || !well {
            return;
        }
        let number = item.number;
        let check = self.later(move |inner: &Rc<Inner>, _: ()| {
            let item = inner.numbered(number);
            // SAFETY: on the main thread.
            let stopped = unsafe { inner.player.borrow().rate() } == 0.0;
            if stopped && let Some(item) = item.filter(|item| item.plays.get()) {
                inner.paused(&item);
            }
        });
        self.runtime.spawn(async move {
            tokio::time::sleep(Duration::from_secs(1)).await;
            check(());
        });
    }

    fn paused(&self, item: &Item) {
        item.plays.set(false);
        item.stopped.set(true);
        self.report(item, Report::Paused);
    }

    /// A request failed for good. What came before still plays; an item that
    /// did not begin fails, since `AVPlayer` may wait for ever for bytes it
    /// was refused.
    fn request_failed(&self, item: &Item) {
        if item.start.get().is_some() {
            self.fail(item);
        } else {
            self.check_failure(item);
        }
    }

    /// Fails the item once nothing is left to play and no more comes.
    fn check_failure(&self, item: &Item) {
        // SAFETY: on the main thread.
        let status = unsafe { self.player.borrow().timeControlStatus() };
        if item.lost() && status == AVPlayerTimeControlStatus::WaitingToPlayAtSpecifiedRate {
            self.fail(item);
        }
    }

    fn fail(&self, item: &Item) {
        // When its bytes came it is the file: `AVPlayer` says no more than
        // "unknown" of most.
        let own = || Lost::from(Failure::UnsupportedSource);
        let why = item.loader.failure().unwrap_or_else(own);
        self.report(item, Report::Failed(why));
    }
}

/// What is said of an item, or its player.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Said {
    Status,
    Duration,
    /// It plays, waits or stands still.
    Moved,
    Ended,
    Broke,
}

impl Said {
    /// The key it is a change of.
    fn key(self) -> &'static NSString {
        match self {
            Self::Status => ns_string!("status"),
            Self::Duration => ns_string!("duration"),
            _ => ns_string!("timeControlStatus"),
        }
    }
}

define_class!(
    /// Hears what changes, on whatever thread it does.
    #[unsafe(super(NSObject))]
    #[ivars = Box<dyn Fn(Said) + Send + Sync>]
    #[name = "HatchMediaObserver"]
    struct Observer;

    unsafe impl NSObjectProtocol for Observer {}

    impl Observer {
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn changed(
            &self,
            key: Option<&NSString>,
            _object: Option<&AnyObject>,
            _change: Option<&AnyObject>,
            _context: *mut c_void,
        ) {
            let known = [Said::Status, Said::Duration, Said::Moved];
            if let Some(said) = known.into_iter().find(|said| key == Some(said.key())) {
                (self.ivars())(said);
            }
        }

        #[unsafe(method(ended:))]
        fn ended(&self, _note: &NSNotification) {
            (self.ivars())(Said::Ended);
        }

        #[unsafe(method(broke:))]
        fn broke(&self, _note: &NSNotification) {
            (self.ivars())(Said::Broke);
        }
    }
);

/// Hears of one object until it is dropped.
struct Watch {
    observer: Retained<Observer>,
    object: Retained<NSObject>,
    keys: &'static [Said],
}

impl Watch {
    fn new<T: Message + AsRef<NSObject>>(
        object: &Retained<T>,
        keys: &'static [Said],
        tell: Box<dyn Fn(Said) + Send + Sync>,
    ) -> Self {
        let observer = Observer::alloc().set_ivars(tell);
        // SAFETY: the superclass's own initializer.
        let observer: Retained<Observer> = unsafe { msg_send![super(observer), init] };
        let object: &NSObject = (**object).as_ref();
        for said in keys {
            // SAFETY: the object has the keys, and `drop` ends it before
            // either is gone.
            unsafe {
                object.addObserver_forKeyPath_options_context(
                    &observer,
                    said.key(),
                    NSKeyValueObservingOptions::empty(),
                    std::ptr::null_mut(),
                );
            }
        }
        Self {
            observer,
            object: object.retain(),
            keys,
        }
    }

    fn listen(&self, name: &NSString, action: nsh_platform_macos::objc2::runtime::Sel) {
        // SAFETY: the observer has the method, and `drop` ends it.
        unsafe {
            NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                &self.observer,
                action,
                Some(name),
                Some(&self.object),
            );
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: what `new` and `listen` began.
        unsafe {
            NSNotificationCenter::defaultCenter().removeObserver(&self.observer);
            for said in self.keys {
                self.object
                    .removeObserver_forKeyPath(&self.observer, said.key());
            }
        }
    }
}

// ---- its bytes ----

/// An object of the resource loader's queue.
struct Queued<T>(T);
// SAFETY: they are used on that queue only, or before they are handed on.
unsafe impl<T> Send for Queued<T> {}

struct Delegate {
    loader: Arc<Loader>,
    queue: DispatchRetained<DispatchQueue>,
}

define_class!(
    /// `AVPlayer` has no public way to send a header: the asset has a URL of
    /// our own scheme, so it asks here for its bytes.
    #[unsafe(super(NSObject))]
    #[ivars = Delegate]
    #[name = "HatchMediaLoaderDelegate"]
    struct LoaderDelegate;

    unsafe impl NSObjectProtocol for LoaderDelegate {}

    unsafe impl AVAssetResourceLoaderDelegate for LoaderDelegate {
        #[unsafe(method(resourceLoader:shouldWaitForLoadingOfRequestedResource:))]
        fn wants(
            &self,
            _loader: &AVAssetResourceLoader,
            request: &AVAssetResourceLoadingRequest,
        ) -> bool {
            // SAFETY: on the queue the request belongs to.
            let (part, about, data) = unsafe {
                let data = request.dataRequest();
                let part = data.as_ref().map_or(
                    Part {
                        from: 0,
                        to: Some(1),
                    },
                    |data| {
                        let end = data.requestedOffset() + data.requestedLength() as i64 - 1;
                        let all = data.requestsAllDataToEndOfResource();
                        Part {
                            from: data.currentOffset().max(0) as u64,
                            to: (!all).then_some(end.max(0) as u64),
                        }
                    },
                );
                (
                    part,
                    request.contentInformationRequest().is_some(),
                    data.is_some(),
                )
            };
            let served = Served {
                request: Queued(request.retain()),
                queue: self.ivars().queue.clone(),
                about,
                data,
                finished: false,
            };
            self.ivars()
                .loader
                .read(key(request), part, Box::new(served));
            true
        }

        #[unsafe(method(resourceLoader:didCancelLoadingRequest:))]
        fn cancelled(
            &self,
            _loader: &AVAssetResourceLoader,
            request: &AVAssetResourceLoadingRequest,
        ) {
            self.ivars().loader.cancel(key(request));
        }
    }
);

/// A number no other request has while this one is served, which keeps it.
fn key(request: &AVAssetResourceLoadingRequest) -> u64 {
    std::ptr::from_ref(request).addr() as u64
}

impl LoaderDelegate {
    fn new(loader: Arc<Loader>, queue: DispatchRetained<DispatchQueue>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(Delegate { loader, queue });
        // SAFETY: the superclass's own initializer.
        unsafe { msg_send![super(this), init] }
    }
}

/// One request of `AVPlayer`, answered on its queue.
struct Served {
    request: Queued<Retained<AVAssetResourceLoadingRequest>>,
    queue: DispatchRetained<DispatchQueue>,
    about: bool,
    data: bool,
    finished: bool,
}

impl Served {
    fn answer(&self, how: impl FnOnce(&AVAssetResourceLoadingRequest) + Send + 'static) {
        let request = Queued(self.request.0.clone());
        self.queue.exec_async(move || {
            let request = request;
            // SAFETY: on its queue. An answer to one that is over is an
            // exception.
            let over = unsafe { request.0.isFinished() || request.0.isCancelled() };
            if !over {
                how(&request.0);
            }
        });
    }
}

impl Loading for Served {
    fn describe(&mut self, about: &About) -> bool {
        let Some(kind) = kind(about) else {
            return false;
        };
        if std::mem::take(&mut self.about) {
            let (length, ranges) = (about.length, about.ranges);
            self.answer(move |request| {
                // SAFETY: on its queue, not over.
                unsafe {
                    if let Some(about) = request.contentInformationRequest() {
                        about.setContentType(Some(&NSString::from_str(&kind)));
                        about.setContentLength(length.unwrap_or(0) as i64);
                        about.setByteRangeAccessSupported(ranges);
                    }
                }
            });
        }
        true
    }

    fn wants_bytes(&self) -> bool {
        self.data
    }

    fn bytes(&mut self, bytes: &[u8]) {
        let bytes = Queued(NSData::with_bytes(bytes));
        self.answer(move |request| {
            let bytes = bytes;
            // SAFETY: on its queue, not over.
            unsafe {
                if let Some(data) = request.dataRequest() {
                    data.respondWithData(&bytes.0);
                }
            }
        });
    }

    fn finished(&mut self, whole: bool) {
        self.finished = true;
        self.answer(move |request| {
            // SAFETY: on its queue, not over.
            unsafe {
                if whole {
                    request.finishLoading();
                } else {
                    let domain = ns_string!("app.hatch.media");
                    let why = NSError::errorWithDomain_code_userInfo(domain, 1, None);
                    request.finishLoadingWithError(Some(&why));
                }
            }
        });
    }
}

impl Drop for Served {
    fn drop(&mut self) {
        if !self.finished {
            self.finished(false);
        }
    }
}

/// The file's type: the server's word, or the ending of a name when the
/// server has none. `None` for what is no sound or video.
fn kind(about: &About) -> Option<String> {
    let mime = about.mime.as_deref().map(NSString::from_str);
    let mime = mime.and_then(|mime| UTType::typeWithMIMEType(&mime));
    let endings = about
        .endings
        .iter()
        .filter_map(|ending| UTType::typeWithFilenameExtension(&NSString::from_str(ending)));
    // SAFETY: a constant of the framework.
    let plays = unsafe { UTTypeAudiovisualContent };
    mime.into_iter()
        .chain(endings)
        .find(|kind| kind.conformsToType(plays))
        .map(|kind| kind.identifier().to_string())
}

#[cfg(test)]
pub(super) mod tests;
