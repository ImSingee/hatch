//! Native Apps: NSH `AppView`s placed where the page's App surfaces are,
//! each running one verified package under the bridge's grant.

pub mod bridge;
pub mod capabilities;
pub mod consent;
pub mod fetch;
pub mod grant;
pub mod package;
pub mod session;
pub mod view;
