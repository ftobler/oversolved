//! The drawing document kind: an ordered log of authored sheet, view and note
//! features over the generic `doc-core` engine.
//!
//! A drawing stores authored intent only. Projected geometry, resolved anchors
//! and solved positions never enter the session document; every one of them is
//! derived from it plus the projection cache by `drawing-core`'s derive step.
//! The one derived thing a saved file carries is each annotation's last good
//! state (`last_good`), which a lost dimension is drawn from.
//! Identity fields that cross this boundary are opaque query strings, compared
//! only as strings.
//!
//! The crate is pure Rust with no OCC dependency and no wasm-bindgen, so native
//! `cargo test` exercises exactly the reducers, validator, ids and hash the
//! main-thread `doc-wasm` package calls.

pub mod annotate;
pub mod context;
pub mod detail_tool;
pub mod doc;
pub mod frames;
pub mod last_good;
pub mod layout;
pub mod local_cut;
pub mod mutations;
mod precedence;
pub mod projection;
pub mod render;
pub mod resolutions;
pub mod section;
pub(crate) mod section_cut;
pub mod section_ends;
pub mod section_place;
pub mod section_tool;
pub mod sheet;
pub mod style;
pub mod title_block;

#[cfg(test)]
mod testing;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod types;

pub use context::DrawingContext;
pub use doc::features::*;
pub use doc::local_cut::*;
pub use doc::DrawingDoc;
pub use mutations::DrawingMutation;
