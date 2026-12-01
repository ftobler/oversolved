//! The canonical document content hash: stable JSON plus SHA-256.

pub mod sha256;
pub mod stable_json;

use serde::Serialize;
use serde_json::Value;

pub use sha256::sha256_hex;
pub use stable_json::stable_json;

/// The content hash of any JSON-shaped value, equal to the TS `docHashOf`.
pub fn doc_hash(value: &Value) -> String {
    sha256_hex(stable_json(value).as_bytes())
}

/// The content hash of a typed value. Serialising to a `Value` first applies the
/// document type's own field order and optional-field rules before `stable_json`
/// sorts keys; a type that cannot serialise is a programming error.
pub fn doc_hash_of<T: Serialize>(value: &T) -> String {
    let json = serde_json::to_value(value).expect("document types always serialise to JSON");
    doc_hash(&json)
}
