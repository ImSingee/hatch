//! The system's controls for what plays: Now Playing in Control Center and
//! on the lock screen, the keyboard's media keys and those of headphones.

use hatch_desktop_core::media::center::{Controls, Shown};
use hatch_desktop_core::media::playback::Move;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2::{AnyThread, MainThreadMarker, Message};
use nsh_platform_macos::objc2_app_kit::NSImage;
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSData, NSDictionary, NSMutableDictionary, NSNumber, NSSize, NSString,
};
use objc2_core_foundation::{CFRetained, CFString};
use objc2_core_graphics::CGImage;
use objc2_image_io::{
    CGImageSource, kCGImagePropertyPixelHeight, kCGImagePropertyPixelWidth,
    kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
    kCGImageSourceShouldCache, kCGImageSourceShouldCacheImmediately,
    kCGImageSourceThumbnailMaxPixelSize,
};
use objc2_media_player::{
    MPChangePlaybackPositionCommandEvent, MPMediaItemArtwork, MPMediaItemPropertyAlbumTitle,
    MPMediaItemPropertyArtist, MPMediaItemPropertyArtwork, MPMediaItemPropertyPlaybackDuration,
    MPMediaItemPropertyTitle, MPNowPlayingInfoCenter, MPNowPlayingInfoMediaType,
    MPNowPlayingInfoPropertyDefaultPlaybackRate, MPNowPlayingInfoPropertyElapsedPlaybackTime,
    MPNowPlayingInfoPropertyMediaType, MPNowPlayingInfoPropertyPlaybackRate,
    MPNowPlayingPlaybackState, MPRemoteCommand, MPRemoteCommandCenter, MPRemoteCommandEvent,
    MPRemoteCommandHandlerStatus,
};
use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::rc::{Rc, Weak};
use std::sync::Arc;

/// What the skip buttons skip, in seconds.
const SKIP: f64 = 15.0;
/// The longer side of the artwork that is shown.
const SIDE: usize = 1024;
/// The largest picture that is read at all, in pixels: a small file may hold
/// one that fills the memory.
const MAX_PIXELS: f64 = 50_000_000.0;

/// What the user does there.
pub(super) type Command = Arc<dyn Fn(Move) + Send + Sync>;

pub(super) struct NowPlaying {
    this: Rc<State>,
    mtm: MainThreadMarker,
    runtime: tokio::runtime::Handle,
    command: Command,
    /// What hears the system's commands, while there is something to move.
    targets: Vec<(Retained<MPRemoteCommand>, Retained<AnyObject>)>,
}

#[derive(Default)]
struct State {
    artwork: RefCell<Option<Artwork>>,
    /// A file is being read: one at a time, however fast the items change.
    reads: Cell<bool>,
}

struct Artwork {
    file: Arc<Vec<u8>>,
    /// Its reading began.
    begun: bool,
    /// Once the file is read.
    picture: Option<Retained<MPMediaItemArtwork>>,
}

impl NowPlaying {
    pub(super) fn new(
        mtm: MainThreadMarker,
        runtime: tokio::runtime::Handle,
        command: Command,
    ) -> Self {
        Self {
            this: Rc::default(),
            mtm,
            runtime,
            command,
            targets: Vec::new(),
        }
    }

    fn listen(&mut self) {
        // SAFETY: the system's own object, on the main thread.
        let remote = unsafe { MPRemoteCommandCenter::sharedCommandCenter() };
        // SAFETY: as above.
        unsafe {
            let skip = NSArray::from_retained_slice(&[NSNumber::new_f64(SKIP)]);
            remote.skipForwardCommand().setPreferredIntervals(&skip);
            remote.skipBackwardCommand().setPreferredIntervals(&skip);
            self.on(&remote.playCommand(), Move::Resume);
            self.on(&remote.pauseCommand(), Move::Pause);
            self.on(&remote.togglePlayPauseCommand(), Move::Toggle);
            self.on(&remote.nextTrackCommand(), Move::Next);
            self.on(&remote.previousTrackCommand(), Move::Previous);
            self.on(&remote.skipForwardCommand(), Move::Skip(SKIP));
            self.on(&remote.skipBackwardCommand(), Move::Skip(-SKIP));
            self.hear(&remote.changePlaybackPositionCommand(), |event| {
                let event = event.downcast_ref::<MPChangePlaybackPositionCommandEvent>()?;
                Some(Move::Seek(event.positionTime()))
            });
        }
    }

    fn on(&mut self, command: &MPRemoteCommand, wanted: Move) {
        self.hear(command, move |_| Some(wanted));
    }

    fn hear(
        &mut self,
        command: &MPRemoteCommand,
        read: impl Fn(&MPRemoteCommandEvent) -> Option<Move> + 'static,
    ) {
        let tell = self.command.clone();
        let handler = block2::RcBlock::new(move |event: NonNull<MPRemoteCommandEvent>| {
            // SAFETY: the system's event, for the time of this call.
            match read(unsafe { event.as_ref() }) {
                Some(wanted) => {
                    tell(wanted);
                    MPRemoteCommandHandlerStatus::Success
                }
                None => MPRemoteCommandHandlerStatus::CommandFailed,
            }
        });
        // SAFETY: the block only posts to the main thread.
        let target = unsafe {
            command.setEnabled(true);
            command.addTargetWithHandler(&handler)
        };
        self.targets.push((command.retain(), target));
    }

    fn info(&self, shown: &Shown) -> Retained<NSMutableDictionary<NSString, AnyObject>> {
        let info = NSMutableDictionary::<NSString, AnyObject>::new();
        let text = |key: &NSString, value: &str| info.insert(key, &**NSString::from_str(value));
        let number = |key: &NSString, value: f64| info.insert(key, &**NSNumber::new_f64(value));
        // SAFETY: constants of the framework.
        unsafe {
            text(MPMediaItemPropertyTitle, &shown.title);
            if let Some(artist) = &shown.artist {
                text(MPMediaItemPropertyArtist, artist);
            }
            if let Some(album) = &shown.album {
                text(MPMediaItemPropertyAlbumTitle, album);
            }
            if let Some(duration) = shown.duration {
                number(MPMediaItemPropertyPlaybackDuration, duration);
            }
            let kind = if shown.video {
                MPNowPlayingInfoMediaType::Video
            } else {
                MPNowPlayingInfoMediaType::Audio
            };
            let kind = NSNumber::new_usize(kind.0);
            info.insert(MPNowPlayingInfoPropertyMediaType, &**kind);
            number(MPNowPlayingInfoPropertyElapsedPlaybackTime, shown.seconds);
            let rate = if shown.plays { shown.rate } else { 0.0 };
            number(MPNowPlayingInfoPropertyPlaybackRate, rate);
            number(MPNowPlayingInfoPropertyDefaultPlaybackRate, shown.rate);
            let artwork = self.this.artwork.borrow();
            if let Some(picture) = artwork.as_ref().and_then(|it| it.picture.as_ref()) {
                info.insert(MPMediaItemPropertyArtwork, picture);
            }
        }
        info
    }
}

impl Controls for NowPlaying {
    fn show(&mut self, shown: Option<&Shown>) {
        // SAFETY: the system's own objects, on the main thread.
        let (system, remote) = unsafe {
            (
                MPNowPlayingInfoCenter::defaultCenter(),
                MPRemoteCommandCenter::sharedCommandCenter(),
            )
        };
        let Some(shown) = shown else {
            for (command, target) in self.targets.drain(..) {
                // SAFETY: the target the command gave.
                unsafe {
                    command.removeTarget(Some(&target));
                    command.setEnabled(false);
                }
            }
            *self.this.artwork.borrow_mut() = None;
            // SAFETY: on the main thread.
            unsafe {
                system.setNowPlayingInfo(None);
                system.setPlaybackState(MPNowPlayingPlaybackState::Stopped);
            }
            return;
        };
        if self.targets.is_empty() {
            self.listen();
        }
        let known = self
            .this
            .artwork
            .borrow()
            .as_ref()
            .map(|it| it.file.clone());
        if known != shown.artwork {
            *self.this.artwork.borrow_mut() = shown.artwork.clone().map(Artwork::new);
            read(&self.this, self.mtm, &self.runtime);
        }
        // SAFETY: values of the types the keys ask for, on the main thread.
        unsafe {
            remote
                .nextTrackCommand()
                .setEnabled(shown.queue && shown.has_next);
            remote.previousTrackCommand().setEnabled(shown.queue);
            remote.skipForwardCommand().setEnabled(!shown.queue);
            remote.skipBackwardCommand().setEnabled(!shown.queue);
            system.setNowPlayingInfo(Some(&self.info(shown)));
            // macOS shows the app that says it plays: it reads this from no
            // audio session.
            system.setPlaybackState(if shown.plays {
                MPNowPlayingPlaybackState::Playing
            } else {
                MPNowPlayingPlaybackState::Paused
            });
        }
    }
}

impl Drop for NowPlaying {
    fn drop(&mut self) {
        self.show(None);
    }
}

impl Artwork {
    fn new(file: Arc<Vec<u8>>) -> Self {
        Self {
            file,
            begun: false,
            picture: None,
        }
    }
}

/// Reads the file that is shown off the main thread, and adds its picture to
/// what is shown by then.
fn read(state: &Rc<State>, mtm: MainThreadMarker, runtime: &tokio::runtime::Handle) {
    let Some(file) = state.begin() else {
        return;
    };
    let state: Weak<State> = Rc::downgrade(state);
    let (state, then) = (super::Bound::new(state, mtm), runtime.clone());
    runtime.spawn_blocking(move || {
        let picture = thumbnail(&file);
        super::super::on_main(Box::new(move || {
            let mtm = MainThreadMarker::new().expect("the main thread");
            let Some(state) = state.get(mtm).upgrade() else {
                return;
            };
            if let Some(picture) = picture {
                state.add(&file, &picture);
            }
            state.reads.set(false);
            read(&state, mtm, &then);
        }));
    });
}

impl State {
    /// The file to read now; none while another is read, or once it was.
    fn begin(&self) -> Option<Arc<Vec<u8>>> {
        let mut artwork = self.artwork.borrow_mut();
        let next = artwork
            .as_mut()
            .filter(|it| !it.begun && !self.reads.get())?;
        next.begun = true;
        self.reads.set(true);
        Some(next.file.clone())
    }

    fn add(&self, file: &Arc<Vec<u8>>, picture: &CGImage) {
        let mut artwork = self.artwork.borrow_mut();
        let Some(shown) = artwork.as_mut().filter(|it| Arc::ptr_eq(&it.file, file)) else {
            return;
        };
        let size = NSSize::new(
            CGImage::width(Some(picture)) as f64,
            CGImage::height(Some(picture)) as f64,
        );
        let image = NSImage::initWithCGImage_size(NSImage::alloc(), picture, size);
        // The system asks for it on a queue of its own: the image is not
        // changed any more.
        let handler = block2::RcBlock::new(move |_: NSSize| NonNull::from(&*image));
        // SAFETY: the block keeps the image it answers with, and the artwork
        // the block.
        let picture = unsafe {
            MPMediaItemArtwork::initWithBoundsSize_requestHandler(
                MPMediaItemArtwork::alloc(),
                size,
                &handler,
            )
        };
        // SAFETY: the system's own object and its own dictionary with one
        // more value, on the main thread.
        unsafe {
            let system = MPNowPlayingInfoCenter::defaultCenter();
            if let Some(info) = system.nowPlayingInfo() {
                let info = NSMutableDictionary::dictionaryWithDictionary(&info);
                info.insert(MPMediaItemPropertyArtwork, &picture);
                system.setNowPlayingInfo(Some(&info));
            }
        }
        shown.picture = Some(picture);
    }
}

/// The picture in `file`, made small and upright; `None` for what is none.
fn thumbnail(file: &[u8]) -> Option<CFRetained<CGImage>> {
    // SAFETY: a key of ImageIO is a string, which is an `NSString`.
    let key = |key: &'static CFString| unsafe { &*std::ptr::from_ref(key).cast::<NSString>() };
    let options = |all: &[(&'static CFString, &NSNumber)]| {
        let keys: Vec<&NSString> = all.iter().map(|(it, _)| key(it)).collect();
        let values: Vec<&NSNumber> = all.iter().map(|(_, value)| *value).collect();
        NSDictionary::from_slices(&keys, &values)
    };
    let (yes, no) = (NSNumber::new_bool(true), NSNumber::new_bool(false));
    let side = NSNumber::new_usize(SIDE);
    // SAFETY: Foundation's types are the ones ImageIO asks for, and the
    // values of the options what each key takes.
    unsafe {
        let data = NSData::with_bytes(file);
        let first = options(&[(kCGImageSourceShouldCache, &no)]);
        let source = CGImageSource::with_data(
            &*Retained::as_ptr(&data).cast(),
            Some(&*Retained::as_ptr(&first).cast()),
        )?;
        let shape = source.properties_at_index(0, None)?;
        let shape: &NSDictionary<NSString, AnyObject> =
            &*CFRetained::as_ptr(&shape).as_ptr().cast();
        let length = |name| {
            let value = shape.objectForKey(key(name))?;
            Some(value.downcast_ref::<NSNumber>()?.as_f64())
        };
        let pixels = length(kCGImagePropertyPixelWidth)? * length(kCGImagePropertyPixelHeight)?;
        if pixels > MAX_PIXELS {
            return None;
        }
        let small = options(&[
            (kCGImageSourceCreateThumbnailFromImageAlways, &yes),
            (kCGImageSourceCreateThumbnailWithTransform, &yes),
            (kCGImageSourceThumbnailMaxPixelSize, &side),
            (kCGImageSourceShouldCacheImmediately, &yes),
        ]);
        source.thumbnail_at_index(0, Some(&*Retained::as_ptr(&small).cast()))
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use nsh_platform_macos::objc2_foundation::{NSDate, NSRunLoop};

    /// A white bitmap file, with as many of its bytes as `bytes`.
    fn bitmap(width: u32, height: u32, bytes: usize) -> Vec<u8> {
        let mut file = b"BM".to_vec();
        let size = width * height * 4;
        file.extend(
            [54 + size, 0, 54, 40, width, height]
                .map(u32::to_le_bytes)
                .concat(),
        );
        file.extend([1u16, 32].map(u16::to_le_bytes).concat());
        file.extend([0, size, 2835, 2835, 0, 0].map(u32::to_le_bytes).concat());
        file.resize(54 + bytes, 255);
        file
    }

    #[test]
    fn reads_one_picture_at_a_time() {
        crate::platform::macos_main_thread::run("one picture is read at a time");
    }

    pub fn one_picture_is_read_at_a_time(mtm: MainThreadMarker) {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let mut controls = NowPlaying::new(mtm, runtime.handle().clone(), Arc::new(|_| ()));
        let files =
            [16, 32, 64].map(|side| Arc::new(bitmap(side, side, (side * side * 4) as usize)));
        for file in &files {
            controls.show(Some(&Shown {
                title: "One".into(),
                artist: None,
                album: None,
                artwork: Some(file.clone()),
                video: false,
                plays: false,
                seconds: 0.0,
                duration: None,
                rate: 1.0,
                queue: false,
                has_next: false,
            }));
        }
        // The one passed by was given to nobody.
        assert_eq!(Arc::strong_count(&files[1]), 1);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
        let width = || {
            // SAFETY: the system's own object and the artwork put there.
            unsafe {
                let info = MPNowPlayingInfoCenter::defaultCenter().nowPlayingInfo()?;
                let picture = info.objectForKey(MPMediaItemPropertyArtwork)?;
                Some(
                    picture
                        .downcast_ref::<MPMediaItemArtwork>()?
                        .bounds()
                        .size
                        .width,
                )
            }
        };
        while width() != Some(64.0) {
            assert!(std::time::Instant::now() < until, "shows {:?}", width());
            NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.01));
        }
    }

    #[test]
    fn artwork_is_made_small_and_a_huge_one_is_not_read() {
        let shape = |file: &[u8]| {
            let picture = thumbnail(file)?;
            Some((
                CGImage::width(Some(&picture)),
                CGImage::height(Some(&picture)),
            ))
        };
        assert_eq!(shape(&bitmap(2048, 512, 2048 * 512 * 4)), Some((1024, 256)));
        assert_eq!(shape(&bitmap(16, 16, 16 * 16 * 4)), Some((16, 16)));
        assert_eq!(shape(&bitmap(10_000, 10_000, 4096)), None);
        assert_eq!(shape(b"<p>Sign in"), None);
    }
}
