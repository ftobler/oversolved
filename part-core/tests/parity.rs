//! The mirror's own invariants. The cross-language corpus gate lives in
//! `app/src/persistence/__tests__/partCoreParity.test.ts`, which runs the
//! Rust helpers through `doc-wasm`; these tests cover what pure Rust can prove
//! without the TypeScript loader.

use part_core::{authored_hash, AssemblyDoc, PartDoc};
use serde_json::{json, Value};

fn part(json: Value) -> PartDoc {
    serde_json::from_value(json).expect("the fixture is a part document")
}

fn sketch_with_projection() -> Value {
    json!({
        "version": 10,
        "kind": "part",
        "features": [
            {
                "id": "sk1",
                "kind": "sketch",
                "plane": "@builtin_plane_front",
                "initial": { "l1": [0, 0, 10, 0] },
                "entities": [
                    { "id": "l1", "kind": "line" },
                    { "id": "p1", "kind": "line" }
                ],
                "constraints": [
                    {
                        "id": "c1",
                        "kind": "projection",
                        "target": "$p1",
                        "source": "?@ex1:flatface"
                    },
                    {
                        "id": "proj_face",
                        "kind": "projection",
                        "source": "?8;@u|e_abc:flatface",
                        "members": { "u|e_abc": "proj_face.eabc" },
                        "excluded": ["u|e_skip"],
                        "cast": { "u|e_abc": { "kind": "line", "params": [0, 0, 10, 0] } },
                        "dormant": true
                    },
                    { "id": "c2", "kind": "horizontal", "a": "$l1" }
                ]
            }
        ],
        "part_style": { "body_ex1": { "color": "#fff", "visible": true } }
    })
}

#[test]
fn the_authored_hash_ignores_the_solver_write_back() {
    let authored_value = sketch_with_projection();
    part_core::load::load(authored_value.clone(), part_core::load::DocKind::Part)
        .expect("the authored parity fixture loads");
    let before = part(authored_value);
    let baked_value = json!({
        "version": 10,
        "kind": "part",
        "features": [
            {
                "id": "sk1",
                "kind": "sketch",
                "plane": "@builtin_plane_front",
                "initial": { "l1": [0, 0, 10, 0], "p1": [0, 5, 0, 5] },
                "entities": [
                    { "id": "l1", "kind": "line" },
                    { "id": "p1", "kind": "circle" }
                ],
                "constraints": [
                    {
                        "id": "c1",
                        "kind": "projection",
                        "target": "$p1",
                        "source": "?@ex1:flatface"
                    },
                    {
                        "id": "proj_face",
                        "kind": "projection",
                        "source": "?8;@u|e_abc:flatface",
                        "members": { "u|e_abc": "proj_face.eabc" },
                        "excluded": ["u|e_skip"],
                        "cast": { "u|e_abc": { "kind": "line", "params": [5, 5, 15, 5] } }
                    },
                    { "id": "c2", "kind": "horizontal", "a": "$l1" }
                ]
            }
        ],
        "part_style": { "body_ex1": { "color": "#123456" } }
    });
    part_core::load::load(baked_value.clone(), part_core::load::DocKind::Part)
        .expect("the baked parity fixture loads");
    let baked = part(baked_value);
    assert_eq!(authored_hash(&before), authored_hash(&baked));
    assert_ne!(
        doc_core::hash::doc_hash_of(&before),
        doc_core::hash::doc_hash_of(&baked)
    );
}

#[test]
fn the_authored_hash_ignores_the_stored_edit_frame() {
    let without = json!({
        "version": 10,
        "kind": "part",
        "features": [
            {
                "id": "sk1",
                "kind": "sketch",
                "plane": "?8;@u|e_abc:flatface",
                "initial": { "l1": [0, 0, 10, 0] }
            }
        ]
    });
    let mut with = without.clone();
    with["features"][0]["edit_frame"] = json!({
        "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1],
        "origin": [1, 2, 3]
    });
    part_core::load::load(with.clone(), part_core::load::DocKind::Part)
        .expect("the edit-frame fixture loads");
    let before = part(without);
    let after = part(with);
    assert_eq!(authored_hash(&before), authored_hash(&after));
    assert_ne!(
        doc_core::hash::doc_hash_of(&before),
        doc_core::hash::doc_hash_of(&after)
    );
}

#[test]
fn the_authored_hash_moves_when_the_author_edits() {
    let before = part(sketch_with_projection());
    let renamed = part(json!({
        "version": 10,
        "kind": "part",
        "features": [
            {
                "id": "sk1",
                "kind": "sketch",
                "label": "Outline",
                "plane": "@builtin_plane_front",
                "initial": { "l1": [0, 0, 10, 0] },
                "entities": [{ "id": "l1", "kind": "line" }]
            }
        ]
    }));
    assert_ne!(authored_hash(&before), authored_hash(&renamed));
}

#[test]
fn an_assembly_authored_hash_ignores_part_style() {
    let before: AssemblyDoc = serde_json::from_value(json!({
        "version": 1,
        "kind": "assembly",
        "features": [{ "id": "o1", "kind": "origin" }],
        "part_style": { "body_ex1": { "color": "#fff" } }
    }))
    .expect("the fixture is an assembly");
    let after: AssemblyDoc = serde_json::from_value(json!({
        "version": 1,
        "kind": "assembly",
        "features": [{ "id": "o1", "kind": "origin" }]
    }))
    .expect("the fixture is an assembly");
    assert_eq!(
        part_core::hash::assembly_authored_hash(&before),
        part_core::hash::assembly_authored_hash(&after)
    );
}

#[test]
fn a_written_null_is_never_written_back() {
    let doc = part(json!({
        "version": 10,
        "kind": "part",
        "features": [{ "id": "o1", "kind": "origin", "label": null }]
    }));
    let text = serde_json::to_string(&doc).expect("the document serialises");
    assert!(!text.contains("null"), "a document wrote a null: {text}");
}

#[test]
fn an_unknown_field_is_refused_by_name() {
    let error = serde_json::from_value::<PartDoc>(json!({
        "version": 10,
        "kind": "part",
        "features": [{ "id": "ex1", "kind": "extrude", "extrude": { "sketch": "@sk1", "distance": 5, "distanse": 6 } }]
    }))
    .expect_err("an unknown field must not be accepted");
    assert!(error.to_string().contains("distanse"), "{error}");
}

#[test]
fn sheet_metal_end_result_defaults_bent_and_refuses_the_old_flat_field() {
    for (result, want) in [
        (None, part_core::kinds::SheetMetalEndResult::Bent),
        (Some("bent"), part_core::kinds::SheetMetalEndResult::Bent),
        (Some("flat"), part_core::kinds::SheetMetalEndResult::Flat),
    ] {
        let end = match result {
            Some(value) => json!({ "start": "@s", "result": value }),
            None => json!({ "start": "@s" }),
        };
        let doc = part(json!({
            "version": 10,
            "kind": "part",
            "features": [{ "id": "f", "kind": "sheet_metal_end", "sheet_metal_end": end }],
        }));
        match doc.features.as_ref().and_then(|features| features.first()) {
            Some(part_core::PartFeature::SheetMetalEnd(feature)) => {
                assert_eq!(feature.sheet_metal_end.result, Some(want))
            }
            other => panic!("unexpected feature: {other:?}"),
        }
    }
    let old = json!({
        "version": 10,
        "kind": "part",
        "features": [{
            "id": "f",
            "kind": "sheet_metal_end",
            "sheet_metal_end": { "start": "@s", "flat": "frozen" },
        }],
    });
    let error =
        serde_json::from_value::<PartDoc>(old).expect_err("the old flat field must be refused");
    assert!(error.to_string().contains("flat"), "{error}");
    let invalid = json!({
        "version": 10,
        "kind": "part",
        "features": [{
            "id": "f",
            "kind": "sheet_metal_end",
            "sheet_metal_end": { "start": "@s", "result": "sideways" },
        }],
    });
    let error =
        serde_json::from_value::<PartDoc>(invalid).expect_err("an unknown result must be refused");
    assert!(error.to_string().contains("sideways"), "{error}");
}

#[test]
fn every_feature_kind_reads_its_own_shape() {
    // One row per feature kind. A kind added to the mirror without a row here
    // still round-trips only if its struct is complete; this list keeps the
    // smallest readable payload for each kind beside the union.
    let features = [
        json!({ "id": "f", "kind": "origin" }),
        json!({ "id": "f", "kind": "sketch", "plane": "@p" }),
        json!({ "id": "f", "kind": "plane" }),
        json!({ "id": "f", "kind": "extrude", "extrude": { "sketch": "@sk", "distance": 5 } }),
        json!({ "id": "f", "kind": "revolve", "revolve": { "sketch": "@sk", "angle": 90 } }),
        json!({ "id": "f", "kind": "sweep", "sweep": { "sketch": "@sk", "path": "@pa" } }),
        json!({ "id": "f", "kind": "wrap", "wrap": { "sketch": "@sk", "height": 2 } }),
        json!({ "id": "f", "kind": "fillet", "fillet": { "edges": ["@e"], "radius": 1 } }),
        json!({ "id": "f", "kind": "chamfer", "chamfer": { "edges": ["@e"], "distance": 1 } }),
        json!({ "id": "f", "kind": "shell", "shell": { "faces": ["@f"], "thickness": 1 } }),
        json!({ "id": "f", "kind": "move_face", "move_face": { "faces": ["@f"], "distance": 1 } }),
        json!({ "id": "f", "kind": "delete_face", "delete_face": { "faces": ["@f"] } }),
        json!({ "id": "f", "kind": "boolean", "boolean": { "operation": "union", "target": "@b", "tools": ["@t"] } }),
        json!({ "id": "f", "kind": "linear_pattern", "linear_pattern": { "subject": "body", "source_body": "@b" } }),
        json!({ "id": "f", "kind": "circular_pattern", "circular_pattern": { "subject": "body", "source_body": "@b" } }),
        json!({ "id": "f", "kind": "curve_pattern", "curve_pattern": { "subject": "body", "source_body": "@b" } }),
        json!({ "id": "f", "kind": "instance_pattern", "instance_pattern": { "subject": "body", "source_body": "@b" } }),
        json!({ "id": "f", "kind": "delete_body", "delete_body": { "bodies": ["@b"] } }),
        json!({ "id": "f", "kind": "hole", "hole": { "sketch": "@sk", "diameter": 6, "depth_mode": "through_all" } }),
        json!({ "id": "f", "kind": "transform", "transform": { "bodies": ["@b"] } }),
        json!({ "id": "f", "kind": "mirror", "mirror": { "plane": "@p", "body": "@b" } }),
        json!({ "id": "f", "kind": "split", "split": { "bodies": ["@b"], "plane": "@p" } }),
        json!({ "id": "f", "kind": "variable", "variable": { "expression": "width * 2" } }),
        json!({ "id": "f", "kind": "helix", "helix": { "radius": 5 } }),
        json!({ "id": "f", "kind": "import_step", "file_id": "file-1" }),
        json!({ "id": "f", "kind": "sheet_metal_start", "sheet_metal_start": { "fixed_face": "@f" } }),
        json!({ "id": "f", "kind": "sheet_edge_flange", "sheet_edge_flange": { "edges": ["@e"], "length": 5 } }),
        json!({ "id": "f", "kind": "sheet_metal_end", "sheet_metal_end": { "start": "@s", "result": "bent" } }),
        json!({ "id": "f", "kind": "derive_part", "derive_part": { "source": "@src" } }),
    ];
    assert_eq!(features.len(), 29, "one row per feature kind");
    for feature in features {
        let doc = part(json!({ "version": 10, "kind": "part", "features": [feature.clone()] }));
        let value = serde_json::to_value(&doc).expect("the document serialises");
        assert_eq!(
            doc_core::hash::stable_json(&value["features"][0]),
            doc_core::hash::stable_json(&feature),
            "the smallest {} payload did not round trip",
            feature["kind"]
        );
    }
}
