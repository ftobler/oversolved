//! The derive_part document row, its reducers and its wire classifications.

use part_core::load::{load, DocKind};
use part_core::mutations::{apply_json, parse_mutation};
use part_core::PartDoc;
use serde_json::{json, Value};

fn empty() -> String {
    json!({ "version": 10, "kind": "part", "features": [] }).to_string()
}

fn apply(doc: &mut String, mutation: Value) -> Result<Value, String> {
    let text = apply_json(doc, &mutation.to_string(), "{}")?;
    *doc = text.clone();
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

fn apply_err(doc: &str, mutation: Value) -> String {
    apply_json(doc, &mutation.to_string(), "{}").expect_err("the reducer refuses")
}

#[test]
fn full_and_minimal_derive_rows_load_and_serialise_without_nulls() {
    let full = json!({
        "version": 10, "kind": "part",
        "features": [{
            "id": "dv1", "kind": "derive_part", "label": "Cutter", "visible": true, "suppressed": false,
            "derive_part": {
                "source": "cutter-part",
                "targets": ["@sk1", "?v1"],
                "orientation": "fixed",
                "rotation": 90.0,
                "flip": true,
                "operation": "subtract",
                "target_body": "@body_ex1"
            }
        }]
    });
    load(full.clone(), DocKind::Part).expect("full derive row loads");
    let doc: PartDoc = serde_json::from_value(full.clone()).expect("full derive row parses");
    let written = serde_json::to_value(&doc).expect("full derive row serialises");
    assert_eq!(written, full);
    let text = serde_json::to_string(&doc).unwrap();
    assert!(!text.contains("null"), "a derive row wrote a null: {text}");

    let minimal = json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "dv1", "kind": "derive_part", "derive_part": { "source": "src" } }]
    });
    load(minimal.clone(), DocKind::Part).expect("minimal derive row loads");
    let doc: PartDoc = serde_json::from_value(minimal.clone()).expect("minimal derive row parses");
    assert_eq!(serde_json::to_value(&doc).unwrap(), minimal);
}

#[test]
fn a_stray_derive_field_is_refused_by_name() {
    let bad = json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "dv1", "kind": "derive_part",
            "derive_part": { "source": "src", "bogus": 1 } }]
    });
    let error = serde_json::from_value::<PartDoc>(bad).expect_err("unknown field refuses");
    assert!(error.to_string().contains("bogus"), "{error}");
}

#[test]
fn add_derive_part_stores_its_fields_and_defaults_flat() {
    let mut doc = empty();
    let added = apply(
        &mut doc,
        json!({
            "type": "add_derive_part", "featureId": "dv1", "label": "Cutter",
            "source": "cutter-part", "targets": ["@sk1"], "orientation": "normal", "rotation": 45,
            "flip": false, "operation": "subtract", "target_body": "@body_ex1"
        }),
    )
    .unwrap();
    assert_eq!(
        added["features"][0],
        json!({
            "id": "dv1", "kind": "derive_part", "label": "Cutter",
            "derive_part": {
                "source": "cutter-part", "targets": ["@sk1"], "orientation": "normal",
                "rotation": 45, "flip": false, "operation": "subtract", "target_body": "@body_ex1"
            }
        })
    );
    let parsed = parse_mutation(
        &json!({
            "type": "add_derive_part", "featureId": "dv2", "source": "src"
        })
        .to_string(),
    )
    .unwrap();
    assert!(!parsed.idempotent());
}

#[test]
fn derive_refusals_name_the_source_and_target_part() {
    let doc = empty();
    let empty_source = apply_err(
        &doc,
        json!({
            "type": "add_derive_part", "featureId": "dv1", "source": "  "
        }),
    );
    assert!(
        empty_source.contains("a derive needs a source part"),
        "{empty_source}"
    );
    let no_target = apply_err(
        &doc,
        json!({
            "type": "add_derive_part", "featureId": "dv1", "source": "src", "operation": "subtract"
        }),
    );
    assert!(
        no_target.contains("operation 'subtract' needs a target part"),
        "{no_target}"
    );
    let relink_empty = apply_err(
        &doc,
        json!({
            "type": "set_derive_source", "featureId": "dv1", "source": ""
        }),
    );
    assert!(
        relink_empty.contains("a derive needs a source part"),
        "{relink_empty}"
    );
}

#[test]
fn derive_setters_targets_and_relink_update_only_what_they_name() {
    let mut doc = empty();
    apply(&mut doc, json!({
        "type": "add_derive_part", "featureId": "dv1", "label": "Copy", "source": "src",
        "targets": ["@sk1"], "orientation": "normal", "rotation": 0, "flip": false, "operation": "new"
    })).unwrap();

    for (field, value) in [
        ("orientation", json!("fixed")),
        ("rotation", json!(90)),
        ("flip", json!(true)),
        ("operation", json!("add")),
        ("target_body", json!("@body_ex1")),
        ("targets", json!(["@sk2", "?v1"])),
    ] {
        apply(
            &mut doc,
            json!({
                "type": "set_derive_part_field", "featureId": "dv1", "field": field, "value": value
            }),
        )
        .unwrap();
        assert!(parse_mutation(
            &json!({
                "type": "set_derive_part_field", "featureId": "dv1", "field": field, "value": value
            })
            .to_string()
        )
        .unwrap()
        .idempotent());
    }
    let after = apply(
        &mut doc,
        json!({
            "type": "add_derive_part_target", "featureId": "dv1", "targetQuery": "?v2"
        }),
    )
    .unwrap();
    assert_eq!(
        after["features"][0]["derive_part"]["targets"],
        json!(["@sk2", "?v1", "?v2"])
    );
    assert!(!parse_mutation(
        &json!({
            "type": "add_derive_part_target", "featureId": "dv1", "targetQuery": "?v2"
        })
        .to_string()
    )
    .unwrap()
    .idempotent());
    let removed = apply(
        &mut doc,
        json!({
            "type": "remove_derive_part_target", "featureId": "dv1", "index": 1
        }),
    )
    .unwrap();
    assert_eq!(
        removed["features"][0]["derive_part"]["targets"],
        json!(["@sk2", "?v2"])
    );
    assert!(parse_mutation(
        &json!({
            "type": "remove_derive_part_target", "featureId": "dv1", "index": 0
        })
        .to_string()
    )
    .unwrap()
    .idempotent());

    let relinked = apply(
        &mut doc,
        json!({
            "type": "set_derive_source", "featureId": "dv1", "source": "src-2"
        }),
    )
    .unwrap();
    assert_eq!(
        relinked["features"][0]["derive_part"]["source"],
        json!("src-2")
    );
    // Relink keeps every location and operation.
    assert_eq!(
        relinked["features"][0]["derive_part"]["targets"],
        json!(["@sk2", "?v2"])
    );
    assert_eq!(
        relinked["features"][0]["derive_part"]["operation"],
        json!("add")
    );
    assert!(!parse_mutation(
        &json!({
            "type": "set_derive_source", "featureId": "dv1", "source": "src-2"
        })
        .to_string()
    )
    .unwrap()
    .idempotent());

    // The ordinary setter refuses source; relink is its only writer.
    let unchanged = apply(
        &mut doc,
        json!({
            "type": "set_derive_part_field", "featureId": "dv1", "field": "source", "value": "src-3"
        }),
    )
    .unwrap();
    assert_eq!(
        unchanged["features"][0]["derive_part"]["source"],
        json!("src-2")
    );
}
