//! wasm-bindgen boundary. Compiled only for `wasm32`; native builds use
//! `api::solve_bytes` directly. Kept deliberately thin: the contract, codec,
//! and numerics all live in plain-Rust modules so native `cargo test` exercises
//! the same code the browser runs.
//!
//! Both entries call the `api::*_guarded` forms. Those catch a panic where the
//! build unwinds and return it as a plain `JsError`; wasm32-unknown-unknown is
//! compiled with `panic = "abort"`, so on the shipping target the guard is a
//! pass-through and a code defect still traps (see `api::catch_panic`).

use wasm_bindgen::prelude::*;

/// Solve a sketch from a flat `Input` buffer, returning a flat `Output` buffer.
///
/// The host (the builder Worker) owns both buffers and times the call; see
/// `codec` for the byte layout. A malformed input buffer surfaces as a thrown
/// JS error (a host bug); a well-formed buffer always returns an output, with
/// over/underconstrained reported inside it.
#[wasm_bindgen]
pub fn solve_sketch_bytes(input: &[u8]) -> Result<Vec<u8>, JsError> {
    crate::api::solve_bytes_guarded(input).map_err(|e| JsError::new(&e))
}

/// Run the area builder over an ordered `richGeom` payload and judge the result
/// with the invariant oracle, returning `[{class, reason, text}]`.
///
/// Behind the `fuzz` feature on purpose: the oracle is a test-time judge, so
/// the production WASM binary must not carry it, and only a node build made
/// with `-- --features fuzz` (what the repro test drives) exposes this export.
#[cfg(feature = "fuzz")]
#[wasm_bindgen]
pub fn check_topology_violations(input: &[u8]) -> Result<Vec<u8>, JsError> {
    crate::topology::oracle::violations_json(input)
        .map_err(|e| JsError::new(&format!("oracle error: {e}")))
}

/// Run the pure profile-loop family (sampling, area, centroid, containment)
/// from a flat byte buffer, returning a flat byte buffer. See
/// `geom_core::wire` for the layout: one op byte covers the handful of
/// functions the TS facade keeps its old signatures for, and the version byte
/// beside the magic fails a stale js/wasm pairing loudly.
#[wasm_bindgen]
pub fn profile_loops_bytes(input: &[u8]) -> Result<Vec<u8>, JsError> {
    geom_core::wire::profile_loops_bytes(input).map_err(|e| JsError::new(&e.to_string()))
}

/// Run the sketch area builder (topology) from an ordered `richGeom` JSON
/// payload, returning the structural topology JSON the TS decorator consumes.
/// Separate from `solve_sketch_bytes`: topology and solve cross the boundary
/// independently. See `api::detect_topology_bytes`.
#[wasm_bindgen]
pub fn detect_topology_bytes(input: &[u8]) -> Result<Vec<u8>, JsError> {
    // "codec error", not "decode error": the topology encoder can also refuse
    // the output (non-finite computed coordinates), so this failure is not
    // necessarily about the buffer the host sent.
    crate::api::detect_topology_bytes_guarded(input).map_err(|e| JsError::new(&e))
}

/// The trim cut query: where the rest of a sketch cuts one entity, JSON in and
/// out with a version both sides check. See `sketch_cuts`. The main thread
/// calls it on hover, so it lives in the same package as the drag solver.
#[wasm_bindgen]
pub fn sketch_cuts_bytes(input: &[u8]) -> Result<Vec<u8>, JsError> {
    crate::api::sketch_cuts_bytes_guarded(input).map_err(|e| JsError::new(&e))
}

/// The sheet metal recognizer (K1): `SheetFacts` plus `SheetSeed` in, one
/// model and flat pattern or one refusal out, SHT1 magic and version. A refusal
/// is an `Err` payload inside the reply bytes, so it travels as data; a
/// `JsError` is only a codec or panic failure.
#[wasm_bindgen]
pub fn sheet_recognize_bytes(input: &[u8]) -> Result<Vec<u8>, JsError> {
    let facts = sheet_core::codec::decode_input(input)
        .map_err(|e| JsError::new(&format!("sheet codec: {e}")))?;
    Ok(match sheet_core::recognize(&facts) {
        Ok((outcome, roles)) => sheet_core::codec::encode_outcome(&outcome, &roles),
        Err(refusal) => sheet_core::codec::encode_refusal(&refusal),
    })
}

/// The K6 code lists `sheetMessages.ts` is held exhaustive against: refusal
/// count and codes, then note count and codes, then the default K-factor.
#[wasm_bindgen]
pub fn sheet_codes_bytes(_input: &[u8]) -> Vec<u8> {
    sheet_core::codec::encode_codes()
}

/// The flat pattern as DXF bytes (phase 5): the SHD1 wire in, an AC1015 DXF out.
/// The request carries the unit, the part and body names and the canonical UUID
/// lists; the reply is the file itself, so the caller downloads it unchanged.
#[wasm_bindgen]
pub fn sheet_flat_dxf_bytes(input: &[u8]) -> Result<Vec<u8>, JsError> {
    let input = sheet_core::codec::flat::decode_flat_input(input)
        .map_err(|e| JsError::new(&format!("sheet flat dxf codec: {e}")))?;
    Ok(sheet_core::flat_export::flat_dxf(&input))
}
