//! The system's share sheet over a native App.

use super::on_main;
use hatch_desktop_core::apps::device::Share;
use std::cell::RefCell;
use std::path::Path;
use std::sync::OnceLock;
use windows::ApplicationModel::DataTransfer::{
    DataPackage, DataPackageOperation, DataRequestedEventArgs, DataTransferManager,
};
use windows::Foundation::{TypedEventHandler, Uri};
use windows::Storage::{IStorageItem, StorageFile};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Shell::IDataTransferManagerInterop;
use windows::core::{AgileReference, HSTRING, Interface, Ref, Result as WinResult};
use windows_collections::IIterable;

/// The sheet's title is one line.
const MAX_TITLE: usize = 80;

/// Whether this Windows has a share sheet.
pub fn available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| DataTransferManager::IsSupported().unwrap_or(false))
}

/// What the sheet takes, ready to hand over: it asks for it late, and gives
/// the answer little time.
pub enum Ready {
    Words {
        text: Option<HSTRING>,
        url: Option<Uri>,
        title: String,
    },
    File {
        file: AgileReference<StorageFile>,
        title: String,
    },
}

/// Makes `share` ready off the UI thread, as a disk may keep it waiting, and
/// calls `done` there.
pub fn prepare(share: Share, done: Box<dyn FnOnce(WinResult<Ready>) + Send>) {
    std::thread::spawn(move || {
        let ready = ready(share);
        on_main(Box::new(move || done(ready)));
    });
}

fn ready(share: Share) -> WinResult<Ready> {
    Ok(match share {
        Share::Words { text, url } => {
            let first = |text: &String| {
                let line = text.lines().find(|line| !line.trim().is_empty())?;
                Some(line.trim().chars().take(MAX_TITLE).collect())
            };
            let title = text.as_ref().and_then(first);
            Ready::Words {
                // It takes no empty title.
                title: title.or(url.clone()).unwrap_or_else(|| "Hatch".into()),
                url: url
                    .map(|url| Uri::CreateUri(&HSTRING::from(url)))
                    .transpose()?,
                text: text.map(HSTRING::from),
            }
        }
        Share::File(path) => {
            let title = name(&path);
            let path = HSTRING::from(path.as_os_str());
            let file = StorageFile::GetFileFromPathAsync(&path)?.join()?;
            Ready::File {
                file: AgileReference::new(&file)?,
                title,
            }
        }
    })
}

fn name(path: &Path) -> String {
    let name = path.file_name().unwrap_or(path.as_os_str());
    name.to_string_lossy().into_owned()
}

/// Listens for the sheet of `manager`'s window until it is dropped.
struct Listens {
    manager: DataTransferManager,
    token: i64,
}

impl Drop for Listens {
    fn drop(&mut self) {
        let _ = self.manager.RemoveDataRequested(self.token);
    }
}

thread_local! {
    static LISTENS: RefCell<Option<Listens>> = const { RefCell::new(None) };
}

/// Shows the sheet over `window`; the system takes it away once the user is
/// elsewhere.
pub fn show(window: HWND, ready: Ready) -> WinResult<()> {
    let interop = windows::core::factory::<DataTransferManager, IDataTransferManagerInterop>()?;
    // SAFETY: a call for a window of this process, on its thread.
    let manager: DataTransferManager = unsafe { interop.GetForWindow(window) }?;
    // The last share is over: what it offered is not given again.
    LISTENS.take();
    let asked = TypedEventHandler::new(move |_, args: Ref<DataRequestedEventArgs>| {
        let filled = args
            .ok()
            .and_then(|args| args.Request()?.Data())
            .and_then(|package| fill(&package, &ready));
        filled.inspect_err(|error| log::error!("hatch: nothing to share: {error}"))
    });
    let token = manager.DataRequested(&asked)?;
    LISTENS.set(Some(Listens { manager, token }));
    // SAFETY: as above.
    unsafe { interop.ShowShareUIForWindow(window) }
}

fn fill(package: &DataPackage, ready: &Ready) -> WinResult<()> {
    let title = |title: &str| package.Properties()?.SetTitle(&HSTRING::from(title));
    package.SetRequestedOperation(DataPackageOperation::Copy)?;
    match ready {
        Ready::Words {
            text,
            url,
            title: named,
        } => {
            title(named)?;
            if let Some(text) = text {
                package.SetText(text)?;
            }
            if let Some(url) = url {
                package.SetWebLink(url)?;
            }
        }
        Ready::File { file, title: named } => {
            title(named)?;
            let items: Vec<Option<IStorageItem>> = vec![Some(file.resolve()?.cast()?)];
            package.SetStorageItemsReadOnly(&IIterable::from(items))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::ApplicationModel::DataTransfer::StandardDataFormats;

    /// What the sheet hands to the app the user picks.
    #[test]
    fn another_app_gets_what_is_shared() {
        let given = |share| {
            let package = DataPackage::new().unwrap();
            fill(&package, &ready(share).unwrap()).unwrap();
            package.GetView().unwrap()
        };
        let link = "https://a.example/b?c=%20d";
        let words = given(Share::Words {
            text: Some("\n Beds \nand more".into()),
            url: Some(link.into()),
        });
        let title = words.Properties().unwrap().Title().unwrap();
        assert_eq!(title, "Beds");
        let text = words.GetTextAsync().unwrap().join().unwrap();
        assert_eq!(text, "\n Beds \nand more");
        let url = words.GetWebLinkAsync().unwrap().join().unwrap();
        assert_eq!(url.AbsoluteUri().unwrap(), link);

        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("r\u{e9}sum\u{e9} 1.csv");
        std::fs::write(&path, "a").unwrap();
        let file = given(Share::File(path));
        let files = file.GetStorageItemsAsync().unwrap().join().unwrap();
        assert_eq!(files.Size().unwrap(), 1);
        let name = files.GetAt(0).unwrap().Name().unwrap();
        assert_eq!(name, "r\u{e9}sum\u{e9} 1.csv");
        let has_text = file.Contains(&StandardDataFormats::Text().unwrap());
        assert!(!has_text.unwrap());

        // A file that is gone is not offered.
        assert!(ready(Share::File(folder.path().join("none"))).is_err());
    }
}
