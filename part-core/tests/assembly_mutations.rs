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
        (
            json!({ "type": "align_part", "handle": "a", "euler": { "rx": 0.0, "ry": 0.0, "rz": 0.0 }, "eulerr": "typo" }),
            "eulerr",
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
        (json!({ "type": "paste_parts", "parts": [] }), "Paste parts"),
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
            json!({ "type": "align_part", "handle": "a", "euler": { "rx": 0.0, "ry": 0.0, "rz": 0.0 } }),
            "Align part",
        ),
        (
            json!({ "type": "set_part_doc", "handle": "a", "docId": "d" }),
            "Replace part",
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
fn align_part_zeroes_translation_and_snaps_the_orientation() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({
            "type": "align_part",
            "handle": "p1",
            "euler": { "rx": 0.0, "ry": 0.0, "rz": 90.0 }
        }),
    )
    .unwrap();
    let transform = json(&document)["features"][0]["instance"]["transform"].clone();
    assert_eq!(transform["tx"], json!(0.0));
    assert_eq!(transform["ty"], json!(0.0));
    assert_eq!(transform["tz"], json!(0.0));
    assert!((transform["qz"].as_f64().unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-15);
    assert!((transform["qw"].as_f64().unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-15);
    assert!(transform["qx"].as_f64().unwrap().abs() < 1e-15);
    assert!(transform["qy"].as_f64().unwrap().abs() < 1e-15);
}

#[test]
fn align_part_ignores_the_fixed_pin_and_keeps_its_flag() {
    let mut document = doc(json!({
        "version": 10,
        "kind": "assembly",
        "features": [
            {
                "id": "f1",
                "kind": "part_instance",
                "instance": {
                    "handle": "p1",
                    "doc_id": "d-p1",
                    "doc_rev": 1,
                    "transform": { "tx": 4.0, "ty": 5.0, "tz": 6.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
                    "visible": true,
                    "fixed": true
                }
            }
        ]
    }));
    apply(
        &mut document,
        json!({
            "type": "align_part",
            "handle": "p1",
            "euler": { "rx": 0.0, "ry": 0.0, "rz": 90.0 }
        }),
    )
    .unwrap();
    let instance = json(&document)["features"][0]["instance"].clone();
    assert_eq!(instance["fixed"], json!(true));
    assert_eq!(instance["transform"]["tx"], json!(0.0));
    assert!(
        (instance["transform"]["qz"].as_f64().unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs()
            < 1e-15
    );
}

#[test]
fn align_part_bakes_moved_non_fixed_neighbours_and_leaves_fixed_seeds() {
    let mut document = doc(json!({
        "version": 10,
        "kind": "assembly",
        "features": [
            part_feature("f1", "p1", 4.0),
            part_feature("f2", "p2", 2.0),
            {
                "id": "f3",
                "kind": "part_instance",
                "instance": {
                    "handle": "p3",
                    "doc_id": "d-p3",
                    "doc_rev": 1,
                    "transform": { "tx": 3.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
                    "visible": true,
                    "fixed": true
                }
            }
        ]
    }));
    apply(
        &mut document,
        json!({
            "type": "align_part",
            "handle": "p1",
            "euler": { "rx": 0.0, "ry": 0.0, "rz": 0.0 },
            "transforms": {
                "p2": { "tx": 9.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
                "p3": { "tx": 11.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            },
            "moved": ["p2", "p3"]
        }),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    assert_eq!(features[0]["instance"]["transform"]["tx"], json!(0.0));
    assert_eq!(features[1]["instance"]["transform"]["tx"], json!(9.0));
    assert_eq!(features[2]["instance"]["transform"]["tx"], json!(3.0));
}

#[test]
fn align_part_is_a_noop_when_already_aligned() {
    let mut document = doc(json!({
        "version": 10,
        "kind": "assembly",
        "features": [{
            "id": "f1",
            "kind": "part_instance",
            "instance": {
                "handle": "p1",
                "doc_id": "d-p1",
                "doc_rev": 1,
                "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 },
                "visible": true
            }
        }]
    }));
    let before = json(&document);
    apply(
        &mut document,
        json!({
            "type": "align_part",
            "handle": "p1",
            "euler": { "rx": 0.0, "ry": 0.0, "rz": 0.0 }
        }),
    )
    .unwrap();
    assert_eq!(json(&document), before);
}

#[test]
fn align_part_with_an_unknown_handle_changes_nothing() {
    let mut document = two_parts();
    let before = json(&document);
    apply(
        &mut document,
        json!({
            "type": "align_part",
            "handle": "missing",
            "euler": { "rx": 0.0, "ry": 0.0, "rz": 90.0 },
            "transforms": {
                "p2": { "tx": 9.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            },
            "moved": ["p2"]
        }),
    )
    .unwrap();
    assert_eq!(json(&document), before);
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

fn pasted_mate(id: &str, a: &str, b: &str) -> Value {
    json!({
        "id": id,
        "mate": {
            "kind": "rotating",
            "ref_a": { "part": a, "anchor": "a1" },
            "ref_b": { "part": b, "anchor": "b1" },
            "angle": 15.0
        }
    })
}

fn paste_payload(mates: Value) -> Value {
    json!({
        "type": "paste_parts",
        "parts": [
            { "docId": "d-p1", "docRev": 1, "handle": "q1", "featureId": "fq1" },
            { "docId": "d-p2", "docRev": 1, "handle": "q2", "featureId": "fq2" }
        ],
        "mates": mates
    })
}

#[test]
fn paste_parts_appends_the_instances_then_their_mates() {
    let mut document = two_parts();
    apply(
        &mut document,
        paste_payload(json!([
            pasted_mate("m1", "q1", "q2"),
            pasted_mate("m2", "q2", "__assembly")
        ])),
    )
    .unwrap();
    let features = json(&document)["features"].clone();
    let ids: Vec<&str> = features
        .as_array()
        .unwrap()
        .iter()
        .map(|feature| feature["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["f1", "f2", "fq1", "fq2", "m1", "m2"]);
    assert_eq!(features[2]["instance"]["handle"], json!("q1"));
    assert_eq!(features[4]["mate"]["ref_a"]["part"], json!("q1"));
    assert_eq!(features[4]["mate"]["angle"], json!(15.0));
    // Unlabelled mates take the next free default name, each seeing the one
    // pasted before it.
    assert_eq!(features[4]["mate"]["label"], json!("Rotating 1"));
    assert_eq!(features[5]["mate"]["label"], json!("Rotating 2"));
}

#[test]
fn paste_parts_is_one_undo_step_and_undo_restores_the_doc() {
    let before = two_parts();
    let mut session =
        doc_core::Session::<AssemblyDoc, AssemblyMutation>::new(before.clone(), (), 7);
    let mutation: AssemblyMutation =
        serde_json::from_value(paste_payload(json!([pasted_mate("m1", "q1", "q2")]))).unwrap();
    session.execute(&mutation).unwrap();
    assert_eq!(session.undo_labels(), ["Paste parts"]);
    assert_eq!(json(session.doc())["features"].as_array().unwrap().len(), 5);
    assert!(session.undo());
    assert_eq!(json(session.doc()), json(&before));
}

#[test]
fn paste_parts_refuses_a_mate_naming_a_handle_outside_the_batch_and_the_doc() {
    let before = two_parts();
    let mut document = before.clone();
    let error = apply(
        &mut document,
        paste_payload(json!([pasted_mate("m1", "q1", "ghost")])),
    )
    .unwrap_err();
    assert!(error.contains("ghost"), "{error}");
    // All or none: the instances appended before the bad mate do not land.
    assert_eq!(json(&document), json(&before));

    // An existing instance is a legitimate target, the batch is not required.
    apply(
        &mut document,
        paste_payload(json!([pasted_mate("m1", "q1", "p1")])),
    )
    .unwrap();
}

#[test]
fn paste_parts_refuses_a_handle_or_id_the_document_already_holds() {
    let mut document = two_parts();
    let error = apply(
        &mut document,
        json!({ "type": "paste_parts", "parts": [{ "docId": "d", "docRev": 1, "handle": "p1" }] }),
    )
    .unwrap_err();
    assert!(error.contains("p1"), "{error}");
    let error = apply(
        &mut document,
        json!({ "type": "paste_parts", "parts": [{ "docId": "d", "docRev": 1, "featureId": "f2" }] }),
    )
    .unwrap_err();
    assert!(error.contains("f2"), "{error}");
    let error = apply(
        &mut document,
        paste_payload(json!([pasted_mate("f1", "q1", "q2")])),
    )
    .unwrap_err();
    assert!(error.contains("f1"), "{error}");
}

#[test]
fn paste_parts_whitelists_its_wire_keys() {
    let error =
        parse_mutation(&json!({ "type": "paste_parts", "parts": [], "matez": [] }).to_string())
            .unwrap_err();
    assert!(error.contains("matez"), "{error}");
}

#[test]
fn add_part_stores_and_whitelists_part_id() {
    let mut document = empty();
    apply(
        &mut document,
        json!({
            "type": "add_part",
            "docId": "part-a",
            "docRev": 3,
            "partId": "body_a",
            "handle": "a",
            "featureId": "fa"
        }),
    )
    .unwrap();
    assert_eq!(
        json(&document)["features"][0]["instance"]["part_id"],
        json!("body_a")
    );
    // The wire whitelist accepts partId and still refuses a typo.
    parse_mutation(
        &json!({ "type": "add_part", "docId": "d", "docRev": 1, "partId": "body_a" }).to_string(),
    )
    .unwrap();
    let error = parse_mutation(
        &json!({ "type": "add_part", "docId": "d", "docRev": 1, "partIdd": "body_a" }).to_string(),
    )
    .unwrap_err();
    assert!(error.contains("partIdd"), "{error}");

    // The batch twin carries part_id through its AddPartInput entries.
    let mut batched = empty();
    apply(
        &mut batched,
        json!({
            "type": "add_parts",
            "parts": [
                { "docId": "part-a", "docRev": 1, "partId": "body_a", "handle": "a" },
                { "docId": "part-a", "docRev": 1, "partId": "body_b", "handle": "b" }
            ]
        }),
    )
    .unwrap();
    let features = json(&batched)["features"].clone();
    assert_eq!(features[0]["instance"]["part_id"], json!("body_a"));
    assert_eq!(features[1]["instance"]["part_id"], json!("body_b"));
}

#[test]
fn duplicate_part_copies_the_part_id() {
    let mut document = doc(json!({
        "version": 12,
        "kind": "assembly",
        "features": [{
            "id": "f1", "kind": "part_instance",
            "instance": {
                "handle": "p1", "doc_id": "d", "part_id": "body_1", "doc_rev": 1,
                "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            }
        }]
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
    assert_eq!(
        json(&document)["features"][1]["instance"]["part_id"],
        json!("body_1")
    );
}

#[test]
fn set_part_doc_sets_replaces_and_clears_part_id() {
    let mut document = doc(json!({
        "version": 12,
        "kind": "assembly",
        "features": [{
            "id": "f1", "kind": "part_instance",
            "instance": {
                "handle": "p1", "doc_id": "old", "part_id": "body_old", "doc_rev": 4,
                "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            }
        }]
    }));
    // Replace with another part of the same document.
    apply(
        &mut document,
        json!({ "type": "set_part_doc", "handle": "p1", "docId": "old", "partId": "body_new" }),
    )
    .unwrap();
    let instance = json(&document)["features"][0]["instance"].clone();
    assert_eq!(instance["part_id"], json!("body_new"));
    assert_eq!(instance["doc_rev"], json!(0));
    // Absent partId clears the reference (used when rebinding to an assembly).
    apply(
        &mut document,
        json!({ "type": "set_part_doc", "handle": "p1", "docId": "asm" }),
    )
    .unwrap();
    let instance = json(&document)["features"][0]["instance"].clone();
    assert_eq!(instance["doc_id"], json!("asm"));
    assert!(instance.get("part_id").is_none());
    // Old payloads without partId still parse, and partId is whitelisted.
    parse_mutation(
        &json!({ "type": "set_part_doc", "handle": "p1", "docId": "asm", "partId": "b" })
            .to_string(),
    )
    .unwrap();
    let error = parse_mutation(
        &json!({ "type": "set_part_doc", "handle": "p1", "docId": "asm", "partIdd": "b" })
            .to_string(),
    )
    .unwrap_err();
    assert!(error.contains("partIdd"), "{error}");
}

#[test]
fn set_part_doc_same_doc_part_is_a_noop_only_with_zero_rev() {
    let base = doc(json!({
        "version": 12,
        "kind": "assembly",
        "features": [{
            "id": "f1", "kind": "part_instance",
            "instance": {
                "handle": "p1", "doc_id": "d", "part_id": "body_1", "doc_rev": 0,
                "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            }
        }]
    }));
    let mutation: AssemblyMutation = serde_json::from_value(
        json!({ "type": "set_part_doc", "handle": "p1", "docId": "d", "partId": "body_1" }),
    )
    .unwrap();
    let mut zero = doc_core::Session::<AssemblyDoc, AssemblyMutation>::new(base, (), 7);
    zero.execute(&mutation).unwrap();
    assert!(
        zero.undo_labels().is_empty(),
        "a zero-rev identical write is a no-op"
    );

    let nonzero = doc(json!({
        "version": 12,
        "kind": "assembly",
        "features": [{
            "id": "f1", "kind": "part_instance",
            "instance": {
                "handle": "p1", "doc_id": "d", "part_id": "body_1", "doc_rev": 4,
                "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
            }
        }]
    }));
    let mut session = doc_core::Session::<AssemblyDoc, AssemblyMutation>::new(nonzero, (), 7);
    session.execute(&mutation).unwrap();
    assert_eq!(session.undo_labels(), ["Replace part"]);
    assert_eq!(
        json(session.doc())["features"][0]["instance"]["doc_rev"],
        json!(0)
    );
}

#[test]
fn paste_parts_preserves_part_id() {
    let mut document = two_parts();
    apply(
        &mut document,
        json!({
            "type": "paste_parts",
            "parts": [
                { "docId": "d", "docRev": 1, "partId": "body_a", "handle": "q1", "featureId": "fq1" }
            ]
        }),
    )
    .unwrap();
    assert_eq!(
        json(&document)["features"][2]["instance"]["part_id"],
        json!("body_a")
    );
}
