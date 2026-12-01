//! wasm-bindgen exports. Kept thin: the engine and the hash live in `doc-core`,
//! which native tests exercise directly.

use wasm_bindgen::prelude::*;

/// The document package's version.
#[wasm_bindgen]
pub fn doc_wasm_version() -> String {
    crate::version()
}

/// The canonical document hash of a JSON text. A parse failure is a thrown JS
/// error naming the JSON problem, never a silent hash of an empty document.
#[wasm_bindgen]
pub fn doc_hash_json(json: &str) -> Result<String, JsValue> {
    crate::hash_json(json).map_err(|error| JsValue::from_str(&error))
}
