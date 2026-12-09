//! The wasm-bindgen boundary for Rust-owned documents.
//!
//! This package is loaded on the main thread by the drawing editor and by
//! headless drawing runs, and it carries the part and assembly schema parity
//! helpers. Neither solver Worker ever fetches it, and it never pulls in a
//! solver crate. The wasm-facing exports live in `wasm`, compiled only on
//! wasm32; the plain helpers below keep native `cargo test` on the same code the
//! browser calls.

pub mod assembly;
pub mod drawing;
pub mod part;

use serde_json::Value;

/// The package version the host can report in a status card.
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Hash a document JSON text with the canonical stable-JSON + SHA-256 hash.
pub fn hash_json(json: &str) -> Result<String, String> {
    let value: Value =
        serde_json::from_str(json).map_err(|error| format!("invalid JSON: {error}"))?;
    Ok(doc_core::hash::doc_hash(&value))
}

/// Parse and re-serialise JSON text. This is the phase-0 crossing bench's Rust
/// side, not a document API: it is deliberately generic `serde_json::Value` so
/// the measurement does not invent the part schema that phase 1 will define.
/// No product path calls it.
pub fn json_roundtrip(json: &str) -> Result<String, String> {
    let value: Value =
        serde_json::from_str(json).map_err(|error| format!("invalid JSON: {error}"))?;
    serde_json::to_string(&value).map_err(|error| format!("cannot serialise: {error}"))
}

/// A parsed JSON value held across calls, so the bench can measure the Rust
/// counterpart of `structuredClone(doc)`: a deep clone with no crossing. Like
/// `json_roundtrip` this is a bench scaffold over `Value`, never the part schema.
pub struct JsonSnapshot {
    value: Value,
    captured: Option<Value>,
}

impl JsonSnapshot {
    pub fn from_json(json: &str) -> Result<Self, String> {
        let value = serde_json::from_str(json).map_err(|error| format!("invalid JSON: {error}"))?;
        Ok(Self {
            value,
            captured: None,
        })
    }

    /// Replace the retained clone with a fresh deep clone of the parsed value.
    /// Replacing keeps the measurement at one history entry's footprint instead
    /// of accumulating a snapshot per frame.
    pub fn clone_value(&mut self) {
        self.captured = Some(self.value.clone());
    }

    pub fn has_snapshot(&self) -> bool {
        self.captured.is_some()
    }

    /// The retained clone as JSON, for the bench's equality check after timing.
    pub fn snapshot_json(&self) -> Result<String, String> {
        let value = self
            .captured
            .as_ref()
            .ok_or_else(|| "no snapshot captured".to_string())?;
        serde_json::to_string(value).map_err(|error| format!("cannot serialise: {error}"))
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_the_same_canonical_fixture() {
        let json = r#"{"b":[1,2,{"z":null}],"a":"x"}"#;
        let value: Value = serde_json::from_str(json).unwrap();
        assert_eq!(hash_json(json).unwrap(), doc_core::hash::doc_hash(&value));
    }

    #[test]
    fn refuses_invalid_json_with_a_message() {
        let error = hash_json("{").unwrap_err();
        assert!(error.starts_with("invalid JSON:"), "{error}");
    }

    #[test]
    fn reports_a_non_empty_version() {
        assert!(!version().is_empty());
    }

    #[test]
    fn roundtrips_json_text() {
        let json = r#"{"b":[1,2,{"z":null}],"a":"x","n":0.1}"#;
        let round = json_roundtrip(json).expect("the text round trips");
        let before: Value = serde_json::from_str(json).unwrap();
        let after: Value = serde_json::from_str(&round).unwrap();
        assert_eq!(before, after, "the value survives the round trip");
        assert_eq!(
            hash_json(&round).unwrap(),
            hash_json(json).unwrap(),
            "the canonical hash ignores key order"
        );
    }

    #[test]
    fn roundtrip_refuses_invalid_json_with_a_message() {
        let error = json_roundtrip("{").unwrap_err();
        assert!(error.starts_with("invalid JSON:"), "{error}");
    }

    #[test]
    fn a_snapshot_clone_retains_the_same_value() {
        let mut snapshot = JsonSnapshot::from_json(r#"{"x":[1,2]}"#).expect("the value parses");
        assert!(!snapshot.has_snapshot());
        snapshot.clone_value();
        assert!(snapshot.has_snapshot());
        assert_eq!(snapshot.snapshot_json().unwrap(), r#"{"x":[1,2]}"#);
    }

    #[test]
    fn an_unparsed_snapshot_has_no_json() {
        let snapshot = JsonSnapshot::from_json("{}").expect("the value parses");
        assert!(!snapshot.has_snapshot());
        assert_eq!(
            snapshot.snapshot_json().unwrap_err(),
            "no snapshot captured"
        );
    }
}
