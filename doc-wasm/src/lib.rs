//! The wasm-bindgen boundary for Rust-owned documents.
//!
//! This package is loaded on the main thread by the drawing editor and by
//! headless drawing runs. Neither solver Worker ever fetches it, and it never
//! pulls in a solver crate. The wasm-facing exports live in `wasm`, compiled
//! only on wasm32; the plain helpers below keep native `cargo test` on the same
//! code the browser calls.

pub mod drawing;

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
}
