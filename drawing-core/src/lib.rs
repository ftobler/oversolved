//! The drawing document kind: an ordered log of authored sheet, view and note
//! features over the generic `doc-core` engine.
//!
//! A drawing stores authored intent only. Projected geometry, resolved anchors
//! and solved positions never enter this crate; every one of them is derived
//! from the document plus the projection cache by `drawing-core`'s derive step.
//! Identity fields that cross this boundary are opaque query strings, compared
//! only as strings.
//!
//! The crate is pure Rust with no OCC dependency and no wasm-bindgen, so native
//! `cargo test` exercises exactly the reducers, validator, ids and hash the
//! main-thread `doc-wasm` package calls.

pub mod annotate;
pub mod context;
pub mod doc;
pub mod frames;
pub mod layout;
pub mod mutations;
mod precedence;
pub mod projection;
pub mod render;
pub mod resolutions;
pub mod section;
pub mod sheet;
pub mod style;

#[cfg(test)]
mod testing;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod types;

pub use context::DrawingContext;
pub use doc::features::*;
pub use doc::DrawingDoc;
pub use mutations::DrawingMutation;
