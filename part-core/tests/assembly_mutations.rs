//! The assembly reducers, exercised over the wire spelling the editor and the
//! drive send. These are the Rust half of the phase's parity story; the
//! TypeScript half applies the same payloads through the old pure functions in
//! `assemblyMutationParity.test.ts`.

use doc_core::document::Mutation;
use doc_core::ids::IdSource;
use part_core::assembly::AssemblyDoc;
use part_core::mutations::assembly::parse_mutation;
use part_core::mutations::AssemblyMutation;
use serde_json::{json, Value};

fn doc(value: Value) -> AssemblyDoc {
    serde_json::from_value(value).expect("the fixture is an assembly document")
}

fn apply(doc: &mut AssemblyDoc, mutation: Value) -> Result<(), String> {
    let mutation: AssemblyMutation =
        serde_json::from_value(mutation).expect("the mutation is a wire payload");
    mutation
        .apply(doc, &(), &mut IdSource::new(7))
        .map(|_| ())
        .map_err(|refusal| refusal.message)
}

fn json(doc: &AssemblyDoc) -> Value {
    serde_json::to_value(doc).expect("the document serialises")
}

fn empty() -> AssemblyDoc {
    doc(json!({ "version": 10, "kind": "assembly", "features": [] }))
}

fn instance(handle: &str, tx: f64) -> Value {
    json!({
        "handle": handle,
        "doc_id": format!("d-{handle}"),
        "doc_rev": 1,
        "transform": { "tx": tx, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
        "visible": true
    })
}

fn part_feature(id: &str, handle: &str, tx: f64) -> Value {
    json!({ "id": id, "kind": "part_instance", "instance": instance(handle, tx) })
}

fn two_parts() -> AssemblyDoc {
    doc(json!({
        "version": 10,
        "kind": "assembly",
        "features": [
            part_feature("f1", "p1", 1.0),
            part_feature("f2", "p2", 2.0)
        ]
    }))
}

#[test]
fn an_unknown_wire_key_is_refused_by_name() {
    let cases = [
        (
            json!({ "type": "add_part", "docId": "d", "docRev": 1, "docIdd": "typo" }),
            "docIdd",
        ),
        (
            json!({ "type": "add_parts", "parts": [{ "docId": "d", "docRev": 1, "docIdd": "typo" }] }),
            "docIdd",
        ),
        (
            json!({ "type": "add_mate", "kind": "fixed", "id": "m", "labell": "typo" }),
            "labell",
        ),
        (
            json!({ "type": "set_part_position", "handle": "a", "pos": { "tx": 0.0, "ty": 0.0, "tz": 0.0 }, "position": "typo" }),
            "position",
        ),
    ];
    for (payload, key) in cases {
        let error = parse_mutation(&payload.to_string()).unwrap_err();
        assert!(error.contains(key), "{error}");
    }
}

#[test]
fn every_variant_names_the_undo_row_the_ui_expects() {
    let cases = [
        (
            json!({ "type": "add_part", "docId": "d", "docRev": 1 }),
            "Add part",
        ),
        (json!({ "type": "add_parts", "parts": [] }), "Add part"),
        (
            json!({ "type": "duplicate_part", "handle": "a" }),
            "Duplicate part",
        ),
        (
            json!({ "type": "delete_part", "handle": "a" }),
            "Delete part",
        ),
        (
            json!({ "type": "set_part_visible", "handle": "a", "visible": true }),
            "Toggle visibility",
        ),
        (
            json!({ "type": "set_builtin_visible", "id": "AssemblyTop", "visible": true }),
            "Toggle built-in visibility",
        ),
        (
            json!({ "type": "set_builtin_visible", "id": "AssemblyTop", "visible": true, "label": "Toggle plane visibility" }),
            "Toggle plane visibility",
        ),
        (
            json!({ "type": "set_part_fixed", "handle": "a", "fixed": true }),
            "Fix/unfix part",
        ),
        (
            json!({ "type": "set_part_fixed_oneshot", "handle": "a", "fixed": true }),
            "Fix/unfix part",
        ),
        (
            json!({ "type": "set_part_position", "handle": "a", "pos": { "tx": 0.0, "ty": 0.0, "tz": 0.0 } }),
            "Set position",
        ),
        (
            json!({ "type": "set_part_rotation", "handle": "a", "euler": { "rx": 0.0, "ry": 0.0, "rz": 0.0 } }),
            "Set rotation",
        ),
        (
            json!({ "type": "set_part_doc", "handle": "a", "docId": "d" }),
            "Set part document",
        ),
        (
            json!({ "type": "set_part_transform", "handle": "a", "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 } }),
            "Move part",
        ),
        (
            json!({ "type": "add_mate", "kind": "fixed", "id": "m" }),
            "Add mate",
        ),
        (
            json!({ "type": "set_mate_ref", "id": "m", "field": "ref_a", "ref": { "part": "", "anchor": "" } }),
            "Pick mate reference",
        ),
        (
            json!({ "type": "clear_mate_ref", "id": "m", "field": "ref_a" }),
            "Clear mate reference",
        ),
        (json!({ "type": "delete_mate", "id": "m" }), "Delete mate"),
        (
            json!({ "type": "update_mate", "id": "m", "patch": {} }),
            "Edit mate",
        ),
        (
            json!({ "type": "reorder_part", "movingHandle": "a", "beforeHandle": null }),
            "Reorder part",
        ),
        (
            json!({ "type": "reorder_mate", "movingId": "m", "beforeId": null }),
            "Reorder mate",
        ),
        (json!({ "type": "rename_mate", "id": "m" }), "Rename mate"),
    ];
    for (payload, expected) in cases {
        let mutation: AssemblyMutation = serde_json::from_value(payload).unwrap();
        assert_eq!(mutation.label(), expected);
        assert!(mutation.idempotent());
    }
}

#[test]
fn add_part_appends_the_explicit_placement() {
    let mut document = empty();
    apply(
        &mut document,
        json!({
            "type": "add_part",
            "docId": "part-a",
            "docRev": 3,
            "handle": "a",
            "featureId": "fa",
            "fixed": true
        }),
    )
    .unwrap();
    assert_eq!(
        json(&document)["features"][0],
        json!({
            "id": "fa",
            "kind": "part_instance",
            "instance": {
                "handle": "a",
                "doc_id": "part-a",
                "doc_rev": 3,
                "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
                "visible": true,
                "fixed": true
            }
        })
    );
}

#[test]
fn duplicate_part_copies_the_pose_but_not_the_fixed_flag() {
    let mut document = doc(json!({
        "version": 10,
        "kind": "assembly",
        "features": [part_feature("f1", "p1", 4.0)]
    }));
    apply(
        &mut document,
        json!({
            "type": "duplicate_part",
            "handle": "p1",
            "newHandle": "p2",
            "featureId": "f2"
        }),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    assert_eq!(features[1]["instance"]["transform"]["tx"], json!(4.0));
    assert_eq!(features[1]["instance"]["doc_id"], json!("d-p1"));
    assert!(features[1]["instance"].get("fixed").is_none());
}

#[test]
fn a_value_noop_discards_the_bake() {
    let mut document = two_parts();
    let before = json(&document);
    apply(
        &mut document,
        json!({
            "type": "set_part_visible",
            "handle": "p1",
            "visible": true
        }),
    )
    .unwrap();
    assert_eq!(json(&document), before);

    // A bake-only difference must not land either: the operation is the reason
    // a step exists, and the TS plan measures `changed` against the baked doc.
    apply(
        &mut document,
        json!({
            "type": "set_part_position",
            "handle": "p1",
            "pos": { "tx": 1.0, "ty": 0.0, "tz": 0.0 },
            "transforms": { "p2": {
                "tx": 9.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0
            } },
            "moved": ["p2"]
        }),
    )
    .unwrap();
    assert_eq!(json(&document), before);
}

#[test]
fn a_bake_flagged_operation_refreshes_the_other_seeds_first() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({
            "type": "set_part_position",
            "handle": "p1",
            "pos": { "tx": 5.0, "ty": 0.0, "tz": 0.0 },
            "transforms": { "p2": {
                "tx": 9.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0
            } },
            "moved": ["p2"]
        }),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    assert_eq!(features[0]["instance"]["transform"]["tx"], json!(5.0));
    assert_eq!(features[1]["instance"]["transform"]["tx"], json!(9.0));
}

#[test]
fn an_absent_moved_report_writes_every_solved_pose() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({
            "type": "delete_part",
            "handle": "nope",
            "transforms": { "p2": {
                "tx": 9.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0
            } },
            "moved": null
        }),
    )
    .unwrap();
    // A missing target is a no-op, so the bake is discarded.
    assert_eq!(
        json(&document)["features"][1]["instance"]["transform"]["tx"],
        json!(2.0)
    );
}

#[test]
fn set_part_fixed_freezes_the_target_and_bakes_the_movers() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({
            "type": "set_part_fixed",
            "handle": "p1",
            "fixed": true,
            "transforms": {
                "p1": { "tx": 7.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
                "p2": { "tx": 8.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            },
            "moved": ["p1", "p2"]
        }),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    assert_eq!(features[0]["instance"]["fixed"], json!(true));
    assert_eq!(features[0]["instance"]["transform"]["tx"], json!(7.0));
    assert_eq!(features[1]["instance"]["transform"]["tx"], json!(8.0));
}

#[test]
fn set_part_rotation_uses_the_extrinsic_xy_z_convention() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({
            "type": "set_part_rotation",
            "handle": "p1",
            "euler": { "rx": 0.0, "ry": 0.0, "rz": 90.0 }
        }),
    )
    .unwrap();
    let transform = json(&document)["features"][0]["instance"]["transform"].clone();
    assert!((transform["qz"].as_f64().unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-15);
    assert!((transform["qw"].as_f64().unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-15);
}

#[test]
fn set_part_doc_resets_the_revision() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({ "type": "set_part_doc", "handle": "p1", "docId": "new-part" }),
    )
    .unwrap();
    let instance = json(&document)["features"][0]["instance"].clone();
    assert_eq!(instance["doc_id"], json!("new-part"));
    assert_eq!(instance["doc_rev"], json!(0));
}

#[test]
fn add_mate_mints_the_stable_default_name() {
    let mut document = empty();
    apply(
        &mut document,
        json!({ "type": "add_mate", "kind": "fixed", "id": "m1" }),
    )
    .unwrap();
    apply(
        &mut document,
        json!({ "type": "add_mate", "kind": "fixed", "id": "m2" }),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    assert_eq!(features[0]["mate"]["label"], json!("Fixed 1"));
    assert_eq!(features[1]["mate"]["label"], json!("Fixed 2"));
    assert_eq!(
        features[0]["mate"]["ref_a"],
        json!({ "part": "", "anchor": "" })
    );
}

#[test]
fn update_mate_writes_values_and_deletes_explicit_nulls() {
    let mut document = empty();
    apply(
        &mut document,
        json!({ "type": "add_mate", "kind": "rotating", "id": "m1", "patch": { "angle": 30.0 } }),
    )
    .unwrap();
    apply(
        &mut document,
        json!({ "type": "update_mate", "id": "m1", "patch": { "angle": null } }),
    )
    .unwrap();
    assert!(json(&document)["features"][0]["mate"]
        .get("angle")
        .is_none());

    apply(
        &mut document,
        json!({ "type": "update_mate", "id": "m1", "patch": { "limit_min": "a" } }),
    )
    .unwrap();
    assert_eq!(
        json(&document)["features"][0]["mate"]["limit_min"],
        json!("a")
    );
}

#[test]
fn set_mate_ref_carries_the_patch_and_the_snapped_pose() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({ "type": "add_mate", "kind": "fixed", "id": "m1" }),
    )
    .unwrap();
    apply(
        &mut document,
        json!({
            "type": "set_mate_ref",
            "id": "m1",
            "field": "ref_b",
            "ref": { "part": "p2", "anchor": "a1" },
            "patch": { "offset": 5.0 },
            "snap": { "handle": "p2", "transform": {
                "tx": 3.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0
            } }
        }),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    assert_eq!(
        features[2]["mate"]["ref_b"],
        json!({ "part": "p2", "anchor": "a1" })
    );
    assert_eq!(features[2]["mate"]["offset"], json!(5.0));
    assert_eq!(features[1]["instance"]["transform"]["tx"], json!(3.0));

    apply(
        &mut document,
        json!({ "type": "clear_mate_ref", "id": "m1", "field": "ref_b" }),
    )
    .unwrap();
    assert_eq!(
        json(&document)["features"][2]["mate"]["ref_b"],
        json!({ "part": "", "anchor": "" })
    );
}

#[test]
fn reorder_part_lands_after_the_last_sibling() {
    let mut document = doc(json!({
        "version": 10,
        "kind": "assembly",
        "features": [
            part_feature("f1", "p1", 0.0),
            { "id": "m1", "kind": "mate", "mate": { "kind": "fixed", "ref_a": { "part": "", "anchor": "" }, "ref_b": { "part": "", "anchor": "" } } },
            part_feature("f2", "p2", 0.0)
        ]
    }));
    apply(
        &mut document,
        json!({ "type": "reorder_part", "movingHandle": "p1", "beforeHandle": null }),
    )
    .unwrap();
    let features = json(&document);
    let ids: Vec<&str> = features["features"]
        .as_array()
        .unwrap()
        .iter()
        .map(|feature| feature["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["m1", "f2", "f1"]);
}

#[test]
fn the_assembly_origin_refuses_a_visibility_write() {
    let mut document = empty();
    let error = apply(
        &mut document,
        json!({ "type": "set_builtin_visible", "id": "AssemblyOrigin", "visible": false }),
    )
    .unwrap_err();
    assert_eq!(error, "The assembly origin is always shown");
}

#[test]
fn an_assembly_view_option_is_written_and_its_default_removes_it() {
    let mut document = empty();
    apply(
        &mut document,
        json!({ "type": "set_view_option", "key": "edges", "value": false }),
    )
    .unwrap();
    assert_eq!(json(&document)["view"], json!({ "edges": false }));

    apply(
        &mut document,
        json!({ "type": "set_view_option", "key": "edges", "value": true }),
    )
    .unwrap();
    assert!(json(&document).get("view").is_none());
}

#[test]
fn the_assembly_view_reducer_normalises_and_refuses() {
    let mut document = empty();
    apply(
        &mut document,
        json!({ "type": "set_view_option", "key": "zebra", "value": true }),
    )
    .unwrap();
    apply(
        &mut document,
        json!({ "type": "set_view_option", "key": "curvature", "value": true }),
    )
    .unwrap();
    assert_eq!(json(&document)["view"], json!({ "curvature": true }));

    let error = apply(
        &mut document,
        json!({ "type": "set_view_option", "key": "orbit_around_cursor", "value": false }),
    )
    .unwrap_err();
    assert_eq!(error, "unknown view option `orbit_around_cursor`");

    let error = apply(
        &mut document,
        json!({ "type": "set_view_option", "key": "brightness", "value": "bright" }),
    )
    .unwrap_err();
    assert_eq!(error, "brightness must be a finite number");
}
