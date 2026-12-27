//! The networks a server on the device may be reached on: those of the Wi-Fi
//! and Ethernet interfaces, and never a VPN's or a phone line's.

use std::net::Ipv4Addr;
#[cfg(target_os = "macos")]
use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
};

/// This device in one network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub address: Ipv4Addr,
    mask: Ipv4Addr,
    network: Ipv4Addr,
    /// Which network it is, where the system tells: others give out the same
    /// addresses.
    id: Option<u64>,
}

impl Place {
    pub fn new(address: Ipv4Addr, mask: Ipv4Addr) -> Self {
        Self {
            address,
            mask,
            network: address & mask,
            id: None,
        }
    }

    pub fn in_network(self, id: Option<u64>) -> Self {
        Self { id, ..self }
    }

    /// Whether `sender` is in this network, rather than behind a router of
    /// it. The device itself is.
    pub fn is_near(&self, sender: Ipv4Addr) -> bool {
        sender & self.mask == self.network
    }
}

/// Whether a device in `before` has the same addresses in `now`.
pub fn same_addresses(before: &[Place], now: &[Place]) -> bool {
    let addresses =
        |places: &[Place]| -> Vec<_> { places.iter().map(|it| (it.address, it.mask)).collect() };
    addresses(before) == addresses(now)
}

/// Whether a device in `before` may be in another network `now`, though its
/// addresses are the same. One that becomes known is not another one.
pub fn is_elsewhere(before: &[Place], now: &[Place]) -> bool {
    let mut both = before.iter().zip(now);
    !same_addresses(before, now)
        || both.any(|(before, now)| before.id.is_some_and(|id| now.id != Some(id)))
}

/// Tells the places of this device now, the first one first in a link.
pub type Places = Box<dyn Fn() -> Vec<Place> + Send + Sync>;

/// The places of this Mac.
#[cfg(target_os = "macos")]
pub fn places() -> Vec<Place> {
    use system_configuration::network_configuration::{
        SCNetworkInterfaceType as Type, get_interfaces,
    };
    let names: Vec<String> = get_interfaces()
        .iter()
        .filter(|interface| {
            matches!(
                interface.interface_type(),
                Some(Type::Ethernet | Type::IEEE80211)
            )
        })
        .filter_map(|interface| interface.bsd_name().map(|name| name.to_string()))
        .collect();
    let known = networks();
    addresses()
        .into_iter()
        .filter(|(name, _)| names.contains(name))
        .map(|(name, place)| place.in_network(known.get(&name).copied()))
        .filter(|place| !place.address.is_link_local() && !place.address.is_loopback())
        .collect()
}

/// Where macOS says which networks this device is in.
#[cfg(target_os = "macos")]
const SERVICES: &str = "State:/Network/Service/[^/]+/IPv4";

/// Calls `changed` whenever macOS says something else about the networks of
/// this device, until the process ends. It may tell which one it is only
/// after a path monitor heard of the change.
#[cfg(target_os = "macos")]
pub fn watch(changed: impl Fn() + Send + 'static) -> std::io::Result<()> {
    use system_configuration::core_foundation::array::CFArray;
    use system_configuration::core_foundation::runloop::{CFRunLoop, kCFRunLoopCommonModes};
    use system_configuration::core_foundation::string::CFString;
    use system_configuration::dynamic_store::{
        SCDynamicStoreBuilder, SCDynamicStoreCallBackContext as Context,
    };

    let run = move || {
        let store = SCDynamicStoreBuilder::new("Hatch")
            .callback_context(Context {
                callout: |_, _, changed: &mut Box<dyn Fn() + Send>| changed(),
                info: Box::new(changed) as Box<dyn Fn() + Send>,
            })
            .build();
        let source = store.and_then(|store| {
            let none = CFArray::<CFString>::from_CFTypes(&[]);
            let services = CFArray::from_CFTypes(&[CFString::new(SERVICES)]);
            let watches = store.set_notification_keys(&none, &services);
            watches.then(|| store.create_run_loop_source()).flatten()
        });
        let Some(source) = source else {
            log::warn!("hatch: cannot watch which networks this device is in");
            return;
        };
        // SAFETY: a constant of Core Foundation.
        CFRunLoop::get_current().add_source(&source, unsafe { kCFRunLoopCommonModes });
        CFRunLoop::run_current();
    };
    let thread = std::thread::Builder::new().name("hatch-networks".into());
    thread.spawn(run).map(drop)
}

/// Which network each interface is in, by the interface's name: a hash of
/// what macOS tells networks apart by, the router's address and hardware
/// address. Not one macOS does not know yet, or that has no router.
#[cfg(target_os = "macos")]
fn networks() -> HashMap<String, u64> {
    use system_configuration::core_foundation::base::{CFType, TCFType};
    use system_configuration::core_foundation::dictionary::CFDictionary;
    use system_configuration::core_foundation::string::CFString;
    use system_configuration::dynamic_store::SCDynamicStoreBuilder;

    let Some(store) = SCDynamicStoreBuilder::new("Hatch").build() else {
        return HashMap::new();
    };
    let services = store.get_keys(SERVICES);
    let read = |key: &CFString| {
        let service = store.get(key.clone())?.downcast_into::<CFDictionary>()?;
        // SAFETY: a property list's dictionary has texts for keys, and any
        // Core Foundation objects for values.
        let service: CFDictionary<CFString, CFType> =
            unsafe { TCFType::wrap_under_get_rule(service.as_concrete_TypeRef()) };
        let text = |key: &str| {
            let value = service.find(CFString::new(key))?.downcast::<CFString>()?;
            Some(value.to_string())
        };
        let mut hash = DefaultHasher::new();
        text("NetworkSignature")?.hash(&mut hash);
        Some((text("InterfaceName")?, hash.finish()))
    };
    let mut networks = HashMap::new();
    for key in services.iter().flat_map(|keys| keys.iter()) {
        if let Some((interface, id)) = read(&key) {
            // An interface may have several services, in any order.
            let of: &mut u64 = networks.entry(interface).or_default();
            *of = of.wrapping_add(id);
        }
    }
    networks
}

/// The IPv4 address of every interface that is up, by the interface's name.
#[cfg(target_os = "macos")]
fn addresses() -> Vec<(String, Place)> {
    use std::ffi::CStr;
    let mut found = Vec::new();
    let mut first: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs sets `first` to a list that is ours until
    // freeifaddrs, or returns an error and leaves nothing.
    if unsafe { libc::getifaddrs(&mut first) } != 0 {
        return found;
    }
    let mut next = first;
    // SAFETY: `next` is null or an entry of the list, which still stands.
    while let Some(entry) = unsafe { next.as_ref() } {
        next = entry.ifa_next;
        let runs = (libc::IFF_UP | libc::IFF_RUNNING) as libc::c_uint;
        if entry.ifa_flags & runs != runs {
            continue;
        }
        // SAFETY: each is null or a socket address of the family it names.
        let address = unsafe { ipv4(entry.ifa_addr) };
        // The mask's family is not always set: it is the address's.
        let mask = unsafe { entry.ifa_netmask.cast::<libc::sockaddr_in>().as_ref() };
        if let (Some(address), Some(mask)) = (address, mask) {
            // SAFETY: the name of an entry is a text that ends in zero.
            let name = unsafe { CStr::from_ptr(entry.ifa_name) };
            let mask = Ipv4Addr::from(u32::from_be(mask.sin_addr.s_addr));
            found.push((
                name.to_string_lossy().into_owned(),
                Place::new(address, mask),
            ));
        }
    }
    // SAFETY: the list of getifaddrs, freed once.
    unsafe { libc::freeifaddrs(first) };
    found
}

/// # Safety
///
/// `address` is null or points to a socket address of the family it names.
#[cfg(target_os = "macos")]
unsafe fn ipv4(address: *const libc::sockaddr) -> Option<Ipv4Addr> {
    // SAFETY: as the caller says; an AF_INET one is a sockaddr_in.
    unsafe {
        if i32::from(address.as_ref()?.sa_family) != libc::AF_INET {
            return None;
        }
        let address = address.cast::<libc::sockaddr_in>().as_ref()?;
        Some(Ipv4Addr::from(u32::from_be(address.sin_addr.s_addr)))
    }
}

#[cfg(test)]
impl Place {
    /// One no sender is near to.
    pub fn far(address: Ipv4Addr) -> Self {
        Self {
            network: Ipv4Addr::UNSPECIFIED,
            ..Self::new(address, Ipv4Addr::BROADCAST)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_sender_in_the_same_network_is_near() {
        let place = Place::new(
            Ipv4Addr::new(192, 168, 1, 7),
            Ipv4Addr::new(255, 255, 255, 0),
        );
        for (sender, near) in [
            ([192, 168, 1, 40], true),
            ([192, 168, 1, 7], true),
            ([192, 168, 2, 40], false),
            // A VPN's own addresses, a phone line's, the internet's.
            ([100, 100, 3, 4], false),
            ([10, 0, 0, 2], false),
            ([8, 8, 8, 8], false),
            ([127, 0, 0, 1], false),
        ] {
            assert_eq!(place.is_near(sender.into()), near, "{sender:?}");
        }
    }
}
