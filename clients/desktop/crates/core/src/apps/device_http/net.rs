//! The networks a server on the device may be reached on: those of the Wi-Fi
//! and Ethernet interfaces, and never a VPN's or a phone line's.

use std::net::Ipv4Addr;

/// This device in one network.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub address: Ipv4Addr,
    mask: Ipv4Addr,
    network: Ipv4Addr,
}

impl Place {
    pub fn new(address: Ipv4Addr, mask: Ipv4Addr) -> Self {
        Self {
            address,
            mask,
            network: address & mask,
        }
    }

    /// Whether `sender` is in this network, rather than behind a router of
    /// it. The device itself is.
    pub fn is_near(&self, sender: Ipv4Addr) -> bool {
        sender & self.mask == self.network
    }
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
    addresses()
        .into_iter()
        .filter(|(name, _)| names.contains(name))
        .map(|(_, place)| place)
        .filter(|place| !place.address.is_link_local() && !place.address.is_loopback())
        .collect()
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
