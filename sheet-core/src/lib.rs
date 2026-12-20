//! Sheet metal recognition (phase 1): the facts and seed input, the recognized
//! model with its flat pattern, the SHT1 wire and the K6 messages' codes.
//!
//! The crate is pure data: no OCC and no wasm-bindgen. The fact extraction
//! lives in the TypeScript kernel, the recognizer here runs in the same WASM
//! binary as the sketch solver, and the TS facade decodes the reply.

pub mod codec;
pub mod flat_export;
pub mod math;
pub mod model;
pub mod recognize;
pub mod refusal;
pub mod tolerance;

pub use model::{SheetFacts, SheetOutcome, SheetSeed, DEFAULT_K_FACTOR};
pub use refusal::{NoteCode, RefusalCode, SheetNote, SheetRefusal, SheetResult};

/// The one producer of a sheet model (K1): facts plus seed in, model, flat
/// pattern and notes out, or one refusal.
pub fn recognize(facts: &SheetFacts) -> SheetResult<(SheetOutcome, model::RoleTables)> {
    recognize::recognize(facts)
}
