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
            "derive_part": { "source": "cutter-part" }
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
fn add_derive_part_accepts_only_source_and_meta() {
    let mut doc = empty();
    let added = apply(
        &mut doc,
        json!({
            "type": "add_derive_part", "featureId": "dv1", "label": "Cutter",
            "source": "cutter-part"
        }),
    )
    .unwrap();
    assert_eq!(
        added["features"][0],
        json!({
            "id": "dv1", "kind": "derive_part", "label": "Cutter",
            "derive_part": { "source": "cutter-part" }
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
fn retired_derive_fields_and_mutations_are_refused_by_name() {
    for (field, value) in [
        ("operation", json!("subtract")),
        ("target_body", json!("@body_ex1")),
        ("targets", json!(["@sk1"])),
        ("orientation", json!("normal")),
        ("rotation", json!(45)),
        ("flip", json!(false)),
    ] {
        let mut mutation = json!({
            "type": "add_derive_part", "featureId": "dv1", "source": "src"
        });
        mutation
            .as_object_mut()
            .unwrap()
            .insert(field.to_string(), value);
        let error = parse_mutation(&mutation.to_string())
            .expect_err("the add no longer takes the retired field");
        assert!(error.contains(field), "{error} should name {field}");
    }
    for (mutation, name) in [
        (
            json!({ "type": "set_derive_part_field", "featureId": "dv1", "field": "rotation", "value": 90 }),
            "set_derive_part_field",
        ),
        (
            json!({ "type": "add_derive_part_target", "featureId": "dv1", "targetQuery": "?v1" }),
            "add_derive_part_target",
        ),
        (
            json!({ "type": "remove_derive_part_target", "featureId": "dv1", "index": 0 }),
            "remove_derive_part_target",
        ),
    ] {
        let error = parse_mutation(&mutation.to_string()).expect_err("the mutation is retired");
        assert!(error.contains(name), "{error} should name {name}");
    }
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
fn relink_updates_only_the_source() {
    let mut doc = empty();
    apply(
        &mut doc,
        json!({
            "type": "add_derive_part", "featureId": "dv1", "label": "Copy", "source": "src"
        }),
    )
    .unwrap();
    let relinked = apply(
        &mut doc,
        json!({
            "type": "set_derive_source", "featureId": "dv1", "source": "src-2"
        }),
    )
    .unwrap();
    assert_eq!(
        relinked["features"][0]["derive_part"],
        json!({ "source": "src-2" })
    );
    assert!(!parse_mutation(
        &json!({
            "type": "set_derive_source", "featureId": "dv1", "source": "src-2"
        })
        .to_string()
    )
    .unwrap()
    .idempotent());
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
fn legacy_empty_or_absent_targets_and_orientation_fields_are_stripped() {
    for derive in [
        json!({
            "source": "src", "targets": [], "orientation": "fixed",
            "rotation": 90, "flip": true
        }),
        json!({
            "source": "src", "orientation": "fixed", "rotation": 90, "flip": true
        }),
        json!({
            "source": "src", "operation": "new", "target_body": "@body_ex1",
            "targets": [], "orientation": "normal", "rotation": "angle", "flip": false
        }),
    ] {
        let loaded = load(
            json!({
                "version": 10, "kind": "part",
                "features": [{ "id": "dv1", "kind": "derive_part", "derive_part": derive }]
            }),
            DocKind::Part,
        )
        .expect("a geometry-neutral legacy derive loads");
        let sub = loaded.doc["features"][0]["derive_part"]
            .as_object()
            .expect("the derive sub-dict survives");
        assert_eq!(Value::Object(sub.clone()), json!({ "source": "src" }));
        for key in ["targets", "orientation", "rotation", "flip"] {
            assert!(!sub.contains_key(key), "{key} was not stripped: {sub:?}");
        }
    }
}

#[test]
fn legacy_derive_with_non_empty_targets_is_refused_naming_locations_and_instance_pattern() {
    for targets in [json!(["@sk1"]), json!(["@sk1", "?v1"])] {
        let error = load(
            json!({
                "version": 10, "kind": "part",
                "features": [{ "id": "dv1", "kind": "derive_part",
                    "derive_part": { "source": "src", "targets": targets } }]
            }),
            DocKind::Part,
        )
        .expect_err("a derive with target locations is refused");
        assert_eq!(error.field, "features[0].derive_part.targets");
        assert!(
            error.message.contains("location") && error.message.contains("Instance Pattern"),
            "{error:?}"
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
fn a_typed_derive_row_with_any_retired_field_fails_to_parse() {
    for (key, value) in [
        ("operation", json!("new")),
        ("target_body", json!("@body_ex1")),
        ("targets", json!(["@sk1"])),
        ("orientation", json!("normal")),
        ("rotation", json!(90)),
        ("flip", json!(false)),
    ] {
        let mut derive = json!({ "source": "src" });
        derive
            .as_object_mut()
            .unwrap()
            .insert(key.to_string(), value);
        let error = serde_json::from_value::<PartDoc>(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "dv1", "kind": "derive_part", "derive_part": derive }]
        }))
        .expect_err("deny_unknown_fields blocks the retired key");
        assert!(error.to_string().contains(key), "{error}");
    }
}
