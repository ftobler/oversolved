//! `set_view_option`: one viewer option stored in the document.
//!
//! The reducer delegates to `doc::view`, so the stored block, the defaults and
//! the cross-field rules are the same ones the loader normalises with. A key
//! set back to its default is removed, and an empty block removes the whole
//! `view` map, which keeps a document that never changed a viewer option
//! byte-identical to one written before this field existed.

use serde_json::Value;

use doc_core::refusal::Refusal;

pub(crate) fn set_view_option(doc: &mut Value, key: &str, value: &Value) -> Result<(), Refusal> {
    crate::doc::view::apply_to_document(doc, key, value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mutations::{apply_json, PartContext, PartMutation};
    use serde_json::json;

    fn apply(doc: &mut Value, key: &str, value: Value) -> Result<(), Refusal> {
        PartMutation::SetViewOption {
            key: key.to_string(),
            value,
        }
        .apply(doc, &PartContext::default())
    }

    fn empty_doc() -> Value {
        json!({ "version": 10, "kind": "part", "features": [] })
    }

    #[test]
    fn a_non_default_value_is_written_and_the_default_removes_the_key() {
        let mut doc = empty_doc();
        apply(&mut doc, "edges", json!(false)).expect("the option writes");
        assert_eq!(doc["view"], json!({ "edges": false }));

        apply(&mut doc, "edges", json!(true)).expect("the option writes");
        assert!(doc.get("view").is_none());
    }

    #[test]
    fn the_whole_view_map_disappears_when_its_last_key_is_removed() {
        let mut doc = empty_doc();
        apply(&mut doc, "zebra", json!(true)).expect("the option writes");
        apply(&mut doc, "zebra", json!(false)).expect("the option writes");
        assert!(doc.get("view").is_none());
    }

    #[test]
    fn the_reducer_normalises_the_layer_pair_and_the_analysis_materials() {
        let mut doc = empty_doc();
        apply(&mut doc, "edges", json!(false)).expect("the option writes");
        apply(&mut doc, "shading", json!(false)).expect("the option writes");
        assert_eq!(doc["view"], json!({ "shading": false }));

        let mut doc = empty_doc();
        apply(&mut doc, "zebra", json!(true)).expect("the option writes");
        apply(&mut doc, "curvature", json!(true)).expect("the option writes");
        assert_eq!(doc["view"], json!({ "curvature": true }));
    }

    #[test]
    fn the_reducer_clamps_brightness() {
        let mut doc = empty_doc();
        apply(&mut doc, "brightness", json!(99)).expect("the option writes");
        assert_eq!(doc["view"], json!({ "brightness": 4.0 }));
    }

    #[test]
    fn an_unknown_key_or_a_wrong_typed_value_is_refused_without_a_write() {
        let mut doc = empty_doc();
        assert!(apply(&mut doc, "orbit_around_cursor", json!(false)).is_err());
        assert!(apply(&mut doc, "shading", json!("yes")).is_err());
        assert!(apply(&mut doc, "zebra_stripes", json!("many")).is_err());
        assert!(doc.get("view").is_none());
    }

    #[test]
    fn the_wire_payload_crosses_the_json_boundary() {
        let doc = empty_doc();
        let text = apply_json(
            &doc.to_string(),
            &json!({ "type": "set_view_option", "key": "shading", "value": false }).to_string(),
            "",
        )
        .expect("the mutation applies");
        let written: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(written["view"], json!({ "shading": false }));
    }
}
