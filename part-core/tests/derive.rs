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
                "flip": true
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
            "flip": false
        }),
    )
    .unwrap();
    assert_eq!(
        added["features"][0],
        json!({
            "id": "dv1", "kind": "derive_part", "label": "Cutter",
            "derive_part": {
                "source": "cutter-part", "targets": ["@sk1"], "orientation": "normal",
                "rotation": 45, "flip": false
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
fn derive_refusals_name_the_source() {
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
    // The typed AddDerivePart drops operation and target_body, so carrying
    // either inline refuses by name at parse.
    let inline_operation = parse_mutation(
        &json!({
            "type": "add_derive_part", "featureId": "dv1", "source": "src", "operation": "subtract"
        })
        .to_string(),
    )
    .expect_err("operation is no longer an add field");
    assert!(inline_operation.contains("operation"), "{inline_operation}");
    let inline_target = parse_mutation(
        &json!({
            "type": "add_derive_part", "featureId": "dv1", "source": "src", "target_body": "@body_ex1"
        })
        .to_string(),
    )
    .expect_err("target_body is no longer an add field");
    assert!(inline_target.contains("target_body"), "{inline_target}");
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
    apply(
        &mut doc,
        json!({
            "type": "add_derive_part", "featureId": "dv1", "label": "Copy", "source": "src",
            "targets": ["@sk1"], "orientation": "normal", "rotation": 0, "flip": false
        }),
    )
    .unwrap();

    for (field, value) in [
        ("orientation", json!("fixed")),
        ("rotation", json!(90)),
        ("flip", json!(true)),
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
    // Relink keeps every location.
    assert_eq!(
        relinked["features"][0]["derive_part"]["targets"],
        json!(["@sk2", "?v2"])
    );
    assert!(!parse_mutation(
        &json!({
            "type": "set_derive_source", "featureId": "dv1", "source": "src-2"
        })
        .to_string()
    )
    .unwrap()
    .idempotent());

    // The ordinary setter refuses source, operation, target_body and any
    // other unaccepted name; relink is the only writer of source.
    for field in ["source", "operation", "target_body", "bogus"] {
        let error = apply_err(
            &doc,
            json!({
                "type": "set_derive_part_field", "featureId": "dv1", "field": field, "value": "x"
            }),
        );
        assert!(error.contains(field), "{error} should name {field}");
    }
    let after: Value = serde_json::from_str(&doc).unwrap();
    assert_eq!(
        after["features"][0]["derive_part"]["source"],
        json!("src-2")
    );
    assert_eq!(
        after["features"][0]["derive_part"]["targets"],
        json!(["@sk2", "?v2"])
    );
    assert!(after["features"][0]["derive_part"]
        .get("operation")
        .is_none());
    assert!(after["features"][0]["derive_part"]
        .get("target_body")
        .is_none());
}

#[test]
fn legacy_new_derive_loads_with_operation_and_target_body_stripped() {
    for extra in [
        json!({ "operation": "new", "target_body": "@body_ex1" }),
        json!({ "target_body": "@body_ex1" }),
    ] {
        let mut derive = json!({ "source": "src" });
        derive.as_object_mut().unwrap().extend(
            extra
                .as_object()
                .unwrap()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone())),
        );
        let loaded = load(
            json!({
                "version": 10, "kind": "part",
                "features": [{ "id": "dv1", "kind": "derive_part", "derive_part": derive }]
            }),
            DocKind::Part,
        )
        .expect("a legacy new derive loads");
        assert_eq!(
            loaded.doc["features"][0]["derive_part"],
            json!({ "source": "src" })
        );
    }
}

#[test]
fn legacy_non_new_derive_is_refused_naming_the_old_operation() {
    for operation in ["add", "subtract", "intersect"] {
        let error = load(
            json!({
                "version": 10, "kind": "part",
                "features": [{ "id": "dv1", "kind": "derive_part",
                    "derive_part": { "source": "src", "operation": operation, "target_body": "@body_ex1" } }]
            }),
            DocKind::Part,
        )
        .expect_err("a non-new derive is refused");
        assert!(
            error.message.contains(operation) && error.message.contains("always 'new'"),
            "{error:?}"
        );
        assert_eq!(error.field, "features[0].derive_part.operation");
    }
}

#[test]
fn a_typed_derive_row_with_operation_or_target_body_fails_to_parse() {
    for key in ["operation", "target_body"] {
        let mut derive = json!({ "source": "src" });
        derive.as_object_mut().unwrap().insert(
            key.to_string(),
            if key == "operation" {
                json!("new")
            } else {
                json!("@body_ex1")
            },
        );
        let error = serde_json::from_value::<PartDoc>(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "dv1", "kind": "derive_part", "derive_part": derive }]
        }))
        .expect_err("deny_unknown_fields blocks the retired key");
        assert!(error.to_string().contains(key), "{error}");
    }
}
