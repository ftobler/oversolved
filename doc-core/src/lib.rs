//! The generic document engine behind every Rust-owned document kind.
//!
//! This crate is deliberately blind: it knows a document by its `Document`
//! trait and a change by its `Mutation` trait, never by a drawing, a part or an
//! OCC handle. It is pure Rust with no wasm-bindgen, so native `cargo test`
//! exercises the same session, history, id source and hash the wasm package
//! calls.
//!
//! Licence rule: `doc-core` takes no OCC dependency and needs none. OCCT stays
//! inside the TypeScript kernel and its own wasm module; only plain data crosses
//! into this crate.

pub mod document;
pub mod hash;
pub mod history;
pub mod ids;
pub mod load;
pub mod prng;
pub mod refusal;
pub mod session;

#[cfg(test)]
mod test_kind;
#[cfg(any(test, feature = "fuzz"))]
pub mod testing;
#[cfg(test)]
mod types;

pub use document::{Applied, Diagnostic, Document, Idempotence, Mutation, PlacementGesture, Rung};
pub use history::{History, HistoryEntry, HistoryMark, HistoryMoveOptions};
pub use ids::{drive_seed_for, mix_text, step_seed_for, IdSource, DRIVE_ID_SEED};
pub use load::{load, LoadReport, Loaded};
pub use prng::Prng;
pub use refusal::{Refusal, RefusalCode};
pub use session::{BeginOptions, Session, TransactionKind, TransactionSummary, TxnId};
