//! One success case and one case per refusal row for every mutation type.
//!
//! A success case compares the whole resulting document, not a field: the
//! reducer must not write a derived value or an unrelated edit into the
//! document. A refusal case asserts the exact message and that the hash stands.

use serde_json::{json, Value};

use super::{
    assert_doc, base_view_feature, default_document, document, exec_ok, first_sheet_feature, ids,
    note_feature, projected_feature, refusal, session, sheet_feature,
};
use crate::mutations::DrawingMutation;

#[test]
fn set_drawing_field_sets_one_field() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({"type": "set_drawing_field", "field": "projection", "value": "third_angle"}),
    );
    let mut expected = default_document();
    expected["projection"] = json!("third_angle");
    assert_doc(&session, expected);

    exec_ok(
        &mut session,
        json!({"type": "set_drawing_field", "field": "length_unit", "value": "inch"}),
    );
    let mut expected = default_document();
    expected["projection"] = json!("third_angle");
    expected["length_unit"] = json!("inch");
    assert_doc(&session, expected);
}

#[test]
fn set_drawing_field_has_no_standard() {
    let error = serde_json::from_value::<DrawingMutation>(
        json!({"type": "set_drawing_field", "field": "standard", "value": "iso"}),
    )
    .expect_err("the field refuses");
    assert!(error.to_string().contains("standard"), "{error}");
}

#[test]
fn set_drawing_field_refuses_an_unknown_value() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_drawing_field", "field": "projection", "value": "sideways"}),
        ),
        "unknown projection angle \"sideways\""
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_drawing_field", "field": "length_unit", "value": "furlong"}),
        ),
        "unknown length unit \"furlong\""
    );
}

#[test]
fn add_sheet_appends_a_page() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_sheet",
            "id": "s2",
            "size": "A4",
            "orientation": "portrait",
            "scale": [1, 2]
        }),
    );
    let expected = document(vec![
        first_sheet_feature(),
        json!({
            "kind": "sheet",
            "id": "s2",
            "sheet": {
                "size": "A4",
                "orientation": "portrait",
                "scale": [1, 2],
                "title_block": {
                    "title": "", "subtitle": "", "number": "", "revision": "",
                    "material": "", "tolerances": "", "surface_finish": "",
                    "drawn_by": "", "checked_by": "", "approved_by": ""
                }
            }
        }),
    ]);
    assert_doc(&session, expected);
}

#[test]
fn add_sheet_mints_an_id_when_none_is_given() {
    let mut session = session();
    let applied = exec_ok(
        &mut session,
        json!({"type": "add_sheet", "size": "A4", "orientation": "portrait", "scale": [1, 1]}),
    );
    assert_eq!(applied.created.len(), 1);
    assert_eq!(ids(&session).last(), Some(&applied.created[0]));
}

#[test]
fn add_sheet_refuses_a_bad_ratio() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "add_sheet", "size": "A4", "orientation": "portrait", "scale": [0, 1]}),
        ),
        "the scale must be a ratio of whole numbers at least one"
    );
}

#[test]
fn add_sheet_refuses_a_taken_id() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_sheet",
                "id": "s1",
                "size": "A4",
                "orientation": "portrait",
                "scale": [1, 1]
            }),
        ),
        "a feature with that id already exists"
    );
}

#[test]
fn add_sheet_refuses_an_id_that_starts_with_at() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_sheet",
                "id": "@s2",
                "size": "A4",
                "orientation": "portrait",
                "scale": [1, 1]
            }),
        ),
        "a feature id cannot start with @"
    );
}

#[test]
fn set_sheet_field_sets_the_size() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({"type": "set_sheet_field", "target": "@s1", "field": "size", "value": "A4"}),
    );
    let mut expected = default_document();
    expected["features"][0]["sheet"]["size"] = json!("A4");
    assert_doc(&session, expected);
}

#[test]
fn set_sheet_field_refuses_a_target_that_is_not_a_sheet() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_sheet_field", "target": "@v1", "field": "size", "value": "A4"}),
        ),
        "that target is not a sheet"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_sheet_field", "target": "@missing", "field": "size", "value": "A4"}),
        ),
        "that target is not a sheet"
    );
}

#[test]
fn set_sheet_field_refuses_a_bad_ratio() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_sheet_field", "target": "@s1", "field": "scale", "value": [0, 2]}),
        ),
        "the scale must be a ratio of whole numbers at least one"
    );
}

#[test]
fn set_title_block_field_sets_and_clears_every_field() {
    let mut session = session();
    for field in ["tolerances", "surface_finish"] {
        exec_ok(
            &mut session,
            json!({"type": "set_title_block_field", "target": "@s1", "field": field, "value": null}),
        );
    }
    let empty = document(vec![sheet_feature("s1")]);
    for field in [
        "title",
        "subtitle",
        "number",
        "revision",
        "material",
        "tolerances",
        "surface_finish",
        "drawn_by",
        "checked_by",
        "approved_by",
    ] {
        exec_ok(
            &mut session,
            json!({"type": "set_title_block_field", "target": "@s1", "field": field, "value": "Acme"}),
        );
        let mut expected = empty.clone();
        expected["features"][0]["sheet"]["title_block"][field] = json!("Acme");
        assert_doc(&session, expected);

        exec_ok(
            &mut session,
            json!({"type": "set_title_block_field", "target": "@s1", "field": field, "value": null}),
        );
        assert_doc(&session, empty.clone());
    }
}

#[test]
fn the_retired_title_block_fields_are_unknown() {
    for field in ["date", "company"] {
        let mutation =
            json!({"type": "set_title_block_field", "target": "@s1", "field": field, "value": "x"});
        assert!(
            serde_json::from_value::<crate::mutations::DrawingMutation>(mutation).is_err(),
            "{field}"
        );
    }
}

#[test]
fn set_title_block_field_refuses_a_target_that_is_not_a_sheet() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_title_block_field", "target": "@missing", "field": "title", "value": "x"}),
        ),
        "that target is not a sheet"
    );
}

#[test]
fn add_base_view_appends_a_view() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    assert_doc(
        &session,
        document(vec![first_sheet_feature(), base_view_feature("v1", "@s1")]),
    );
}

#[test]
fn add_base_view_refuses_a_missing_sheet() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_base_view", "id": "v1", "sheet": "@missing",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [100, 100]
            }),
        ),
        "the sheet is not in the drawing"
    );
}

#[test]
fn add_base_view_refuses_an_unusable_frame() {
    let mut session = session();
    let message = refusal(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"dir": [0, 0, 1], "up": [0, 0, 2]}, "at": [100, 100]
        }),
    );
    assert_eq!(
        message,
        "the view direction and up vector must not be parallel or zero"
    );

    let message = refusal(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    assert_eq!(message, "the source has no document id");
}

#[test]
fn add_projected_view_appends_a_child() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    assert_doc(
        &session,
        document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            projected_feature("v2", "@v1", "above", 50.0),
        ]),
    );
}

#[test]
fn add_projected_view_refusals() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "add_projected_view", "id": "v2", "parent": "@s1", "from": "above", "offset": 50}),
        ),
        "the parent is not a view"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "add_projected_view", "id": "v2", "parent": "@missing", "from": "above", "offset": 50}),
        ),
        "the parent view is not in the drawing"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 0}),
        ),
        "the offset must be greater than zero"
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "add_projected_view", "id": "v3", "parent": "@v1", "from": "above", "offset": 50}),
        ),
        "that side of the parent already has a view"
    );
}

#[test]
fn add_projected_view_refuses_a_parent_that_is_not_a_base_view() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v3", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "right", "offset": 60
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_detail_view", "id": "v4", "parent": "@v1",
            "center": [0, 0], "radius": 10, "scale": [2, 1],
            "sheet": "@s1", "at": [300, 80]
        }),
    );
    for (parent, kind) in [
        ("@v2", "projected view 1 is a projected view"),
        ("@v3", "section view 1 is a section view"),
        ("@v4", "detail view 1 is a detail view"),
    ] {
        assert_eq!(
            refusal(
                &mut session,
                json!({"type": "add_projected_view", "id": "v9", "parent": parent, "from": "left", "offset": 50}),
            ),
            format!("a projected view projects from a base view; {kind}")
        );
    }
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v9", "parent": "@v1", "from": "left", "offset": 50}),
    );
}

#[test]
fn add_projected_view_accepts_the_four_diagonals_and_refuses_a_duplicate() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    let diagonals: [(&str, &str); 4] = [
        ("v2", "above_left"),
        ("v3", "above_right"),
        ("v4", "below_left"),
        ("v5", "below_right"),
    ];
    for (id, from) in diagonals {
        exec_ok(
            &mut session,
            json!({"type": "add_projected_view", "id": id, "parent": "@v1", "from": from, "shift": [50, 40]}),
        );
    }
    let stored: Vec<String> = session
        .doc()
        .features
        .iter()
        .filter_map(|feature| match feature {
            crate::doc::features::DrawingFeature::ProjectedView { projected_view, .. } => {
                Some(format!("{:?}", projected_view.from))
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        stored,
        ["AboveLeft", "AboveRight", "BelowLeft", "BelowRight"]
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "add_projected_view", "id": "v6", "parent": "@v1", "from": "below_left", "shift": [-50, -50]}),
        ),
        "that side of the parent already has a view"
    );
}

#[test]
fn a_section_view_refuses_a_diagonal_side_at_the_serde_boundary() {
    let error = serde_json::from_value::<crate::mutations::DrawingMutation>(json!({
        "type": "add_section_view", "parent": "@v1",
        "line": {"type": "at", "orientation": "vertical", "position": 0},
        "from": "above_right", "offset": 50
    }))
    .expect_err("a section view has no diagonal side");
    assert!(error.to_string().contains("unknown variant"), "{error}");
    assert!(error.to_string().contains("above_right"), "{error}");
}

#[test]
fn move_view_moves_a_base_view() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v1", "to": [50, 60]}),
    );
    let mut expected = base_view_feature("v1", "@s1");
    expected["base_view"]["at"] = json!([50.0, 60.0]);
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
}

#[test]
fn move_projected_view_keeps_the_parent_aligned_coordinate() {
    // First angle, the default: a viewer above the parent puts the view below
    // it, so the derived side is -y and a downward drag increases the offset.
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    let placed = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        projected_feature("v2", "@v1", "above", 50.0),
    ]);

    // Sideways: the parent-aligned component does not move, so the view stays.
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v2", "to": [180, 50]}),
    );
    assert_doc(&session, placed.clone());

    // Downwards: the offset grows by the same distance.
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v2", "to": [100, 20]}),
    );
    let mut expected = placed.clone();
    expected["features"][2]["projected_view"]["offset"] = json!(80.0);
    assert_doc(&session, expected);

    // Dragged across the parent: clamped just above zero, never through it.
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v2", "to": [100, 150]}),
    );
    let mut expected = placed;
    expected["features"][2]["projected_view"]["offset"] = json!(0.001);
    assert_doc(&session, expected);
}

#[test]
fn add_projected_view_takes_the_placement_its_side_needs() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    for (placement, message) in [
        (
            json!({"from": "above_right", "offset": 50}),
            "a diagonal side takes a shift [x, y], not an offset",
        ),
        (
            json!({"from": "above_right"}),
            "a diagonal side needs a shift [x, y]",
        ),
        (
            json!({"from": "above", "shift": [0, 50]}),
            "an axis side takes an offset, not a shift",
        ),
        (json!({"from": "above"}), "an axis side needs an offset"),
    ] {
        let mut mutation = placement;
        mutation["type"] = json!("add_projected_view");
        mutation["parent"] = json!("@v1");
        assert_eq!(refusal(&mut session, mutation), message);
    }
}

#[test]
fn an_isometric_view_moves_freely_keeps_its_corner_and_rides_its_parent() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above_right", "shift": [80, -10]}),
    );
    let placed = |shift: [f64; 2]| {
        document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            json!({
                "kind": "projected_view",
                "id": "v2",
                "projected_view": {"parent": "@v1", "from": "above_right", "shift": shift}
            }),
        ])
    };
    assert_doc(&session, placed([80.0, -10.0]));

    // Into the opposite quadrant, then onto the parent itself: no clamp, and
    // the corner it looks from stays.
    for (to, shift) in [([40, 30], [-60.0, -70.0]), ([100, 100], [0.0, 0.0])] {
        exec_ok(
            &mut session,
            json!({"type": "move_view", "target": "@v2", "to": to}),
        );
        assert_doc(&session, placed(shift));
    }

    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v2", "to": [150, 120]}),
    );
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v1", "to": [110, 95]}),
    );
    assert_eq!(session.doc().view_position("v2"), Some([160.0, 115.0]));
}

#[test]
fn move_projected_view_follows_the_projection_angle() {
    // Third angle: the same viewer side puts the view above the parent, so the
    // same upward drag increases the offset.
    let mut session = session();
    exec_ok(
        &mut session,
        json!({"type": "set_drawing_field", "field": "projection", "value": "third_angle"}),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v2", "to": [100, 180]}),
    );
    let mut expected = projected_feature("v2", "@v1", "above", 80.0);
    expected["projected_view"]["from"] = json!("above");
    let mut doc = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        expected,
    ]);
    doc["projection"] = json!("third_angle");
    assert_doc(&session, doc);
}

#[test]
fn set_view_field_sets_a_base_view_field() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_view_field", "target": "@v1", "field": "scale", "value": [1, 2]}),
    );
    let mut expected = base_view_feature("v1", "@s1");
    expected["base_view"]["scale"] = json!([1, 2]);
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));

    exec_ok(
        &mut session,
        json!({"type": "set_view_field", "target": "@v1", "field": "scale", "value": null}),
    );
    assert_doc(
        &session,
        document(vec![first_sheet_feature(), base_view_feature("v1", "@s1")]),
    );
}

#[test]
fn set_view_field_refuses_the_retired_centre_marks_field() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    let error = serde_json::from_value::<crate::mutations::DrawingMutation>(json!({
        "type": "set_view_field", "target": "@v1", "field": "centre_marks", "value": "none"
    }))
    .expect_err("the retired field does not parse");
    assert!(
        error.to_string().contains("centre_marks"),
        "the refusal names the unknown field: {error}"
    );

    // A projected view still refuses a base-only field.
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 40}),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_view_field", "target": "@v2", "field": "bodies", "value": ["body-1"]}),
        ),
        "a projected view inherits that field from its parent"
    );
}

#[test]
fn set_view_field_source_rebinds_a_base_view() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "set_view_field", "target": "@v1", "field": "source",
            "value": {"doc_id": "part-other", "kind": "part"}
        }),
    );
    let mut expected = base_view_feature("v1", "@s1");
    expected["base_view"]["source"] = json!({"doc_id": "part-other", "kind": "part"});
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
}

#[test]
fn set_view_field_source_refusals() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "set_view_field", "target": "@v2", "field": "source",
                "value": {"doc_id": "part-other", "kind": "part"}
            }),
        ),
        "a projected view inherits that field from its parent"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "set_view_field", "target": "@v1", "field": "source",
                "value": {"doc_id": "", "kind": "part"}
            }),
        ),
        "the view needs a source document"
    );
}

#[test]
fn set_view_field_refusals() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_view_field", "target": "@v2", "field": "scale", "value": [1, 2]}),
        ),
        "a projected view inherits that field from its parent"
    );
    // The kind check runs before the value: a base-only field is refused for
    // the inheritance rule even when its value has the wrong shape.
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_view_field", "target": "@v2", "field": "scale", "value": true}),
        ),
        "a projected view inherits that field from its parent"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_view_field", "target": "@v1", "field": "hidden_lines", "value": [1, 2]}),
        ),
        "that value is not valid for that field"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_view_field", "target": "@s1", "field": "hidden_lines", "value": false}),
        ),
        "that target is not a view"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_view_field", "target": "@missing", "field": "hidden_lines", "value": false}),
        ),
        "that view is not in the drawing"
    );
}

#[test]
fn add_note_attaches_to_a_sheet() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
            "at": [20, 20], "text": "All dimensions in millimetres.",
            "leader": {"at": [0, 0]}
        }),
    );
    let expected = document(vec![
        first_sheet_feature(),
        json!({
            "kind": "note",
            "id": "n1",
            "note": {
                "attach": {"sheet": "@s1"},
                "at": [20.0, 20.0],
                "text": "All dimensions in millimetres.",
                "leader": {"at": [0.0, 0.0]}
            }
        }),
    ]);
    assert_doc(&session, expected);
}

#[test]
fn add_note_stores_a_bare_attach_as_an_at_reference() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "s1"},
            "at": [10, 10], "text": "A note",
            "leader": {"at": [0, 0]}
        }),
    );
    let mut expected = note_feature("n1", json!({"sheet": "@s1"}));
    expected["note"]["at"] = json!([10.0, 10.0]);
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
}

#[test]
fn add_note_refusals() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
                "at": [20, 20], "text": "",
                "leader": {"at": [0, 0]}
            }),
        ),
        "a note needs text"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_note", "id": "n1", "attach": {"sheet": "@missing"},
                "at": [20, 20], "text": "x",
                "leader": {"at": [0, 0]}
            }),
        ),
        "that sheet is not in the drawing"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_note", "id": "n1", "attach": {"view": "@missing"},
                "at": [20, 20], "text": "x",
                "leader": {"at": [0, 0]}
            }),
        ),
        "that view is not in the drawing"
    );
}

#[test]
fn set_note_field_sets_the_text() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
            "at": [10, 10], "text": "A note",
            "leader": {"at": [0, 0]}
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_note_field", "target": "@n1", "field": "text", "value": "Updated"}),
    );
    let mut expected = note_feature("n1", json!({"sheet": "@s1"}));
    expected["note"]["text"] = json!("Updated");
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
}

#[test]
fn a_note_height_is_an_unknown_field() {
    for payload in [
        json!({
            "type": "add_note", "attach": {"sheet": "@s1"},
            "at": [10, 10], "text": "A note", "height": 3.5,
            "leader": {"at": [0, 0]}
        }),
        json!({"type": "set_note_field", "target": "@n1", "field": "height", "value": 5.0}),
    ] {
        let error = serde_json::from_value::<DrawingMutation>(payload).unwrap_err();
        assert!(error.to_string().contains("height"), "{error}");
    }
}

fn view_with_note(leader: Value) -> super::DrawingSession {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"view": "@v1"},
            "at": [10, 10], "text": "NOTE", "leader": leader
        }),
    );
    session
}

#[test]
fn add_note_round_trips_a_leader() {
    let session = view_with_note(json!({
        "anchor": {"ref": "q1", "role": "whole"},
        "at": [2.5, 4.0]
    }));
    let expected = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        json!({
            "kind": "note",
            "id": "n1",
            "note": {
                "attach": {"view": "@v1"},
                "at": [10.0, 10.0],
                "text": "NOTE",
                "leader": {
                    "anchor": {"ref": "q1", "role": "whole"},
                    "at": [2.5, 4.0]
                }
            }
        }),
    ]);
    assert_doc(&session, expected);
}

const SHEET_ANCHOR: &str =
    "a sheet note cannot point at an element; attach it to the element's view";

#[test]
fn add_note_refuses_an_anchored_tip_on_a_sheet_and_a_missing_leader() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
                "at": [20, 20], "text": "NOTE",
                "leader": {
                    "anchor": {"ref": "q1", "role": "whole"},
                    "at": [2.0, 3.0]
                }
            }),
        ),
        SHEET_ANCHOR
    );
    let error = serde_json::from_value::<DrawingMutation>(json!({
        "type": "add_note", "attach": {"sheet": "@s1"}, "at": [1, 2], "text": "NOTE"
    }))
    .unwrap_err();
    assert!(error.to_string().contains("leader"), "{error}");
}

fn note_of(session: &super::DrawingSession) -> Value {
    super::doc_value(session)["features"]
        .as_array()
        .expect("features are a list")
        .iter()
        .find(|feature| feature["id"] == "n1")
        .expect("the note is in the document")["note"]
        .clone()
}

#[test]
fn a_leader_moves_between_an_element_and_a_free_point() {
    let mut session = view_with_note(json!({"at": [1.0, 1.0]}));
    let anchored = json!({"anchor": {"ref": "q1", "role": "whole"}, "at": [2.0, 3.0]});
    exec_ok(
        &mut session,
        json!({
            "type": "set_note_field", "target": "@n1", "field": "leader", "value": anchored
        }),
    );
    assert_eq!(note_of(&session)["leader"], anchored);
    exec_ok(
        &mut session,
        json!({
            "type": "set_note_field", "target": "@n1", "field": "leader",
            "value": {"at": [5.0, 6.0]}
        }),
    );
    assert_eq!(note_of(&session)["leader"], json!({"at": [5.0, 6.0]}));
    // A note always has a leader, so only the leader's style can be cleared.
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_note_field", "target": "@n1", "field": "leader", "value": null}),
        ),
        "that value is not valid for that field"
    );
}

#[test]
fn a_leader_style_is_kept_until_null_clears_it() {
    let set = |field: &str, value: Value| json!({"type": "set_note_field", "target": "@n1", "field": field, "value": value});
    let anchored = json!({"anchor": {"ref": "q1", "role": "whole"}, "at": [2.0, 3.0]});
    let mut session = view_with_note(anchored.clone());
    assert_eq!(note_of(&session).get("leader_style"), None);
    for style in ["none", "arrow", "dot"] {
        exec_ok(&mut session, set("leader_style", json!(style)));
        assert_eq!(note_of(&session)["leader_style"], style);
    }

    // A tip drag writes the whole leader, and dropping a note on another frame
    // writes it with the attachment; neither says anything about the style.
    let free = json!({"at": [5.0, 6.0]});
    exec_ok(&mut session, set("leader", free.clone()));
    assert_eq!(note_of(&session)["leader_style"], "dot");
    exec_ok(&mut session, set("leader", anchored));
    assert_eq!(note_of(&session)["leader_style"], "dot");
    exec_ok(
        &mut session,
        set(
            "attach",
            json!({"attach": {"sheet": "@s1"}, "at": [50.0, 60.0], "leader": free}),
        ),
    );
    assert_eq!(note_of(&session)["leader_style"], "dot");

    exec_ok(&mut session, set("leader_style", Value::Null));
    assert_eq!(note_of(&session).get("leader_style"), None);
}

#[test]
fn an_unknown_leader_style_is_refused_by_name() {
    let mut session = view_with_note(json!({"at": [1.0, 1.0]}));
    let before = super::doc_value(&session);
    let set = |value: Value| json!({"type": "set_note_field", "target": "@n1", "field": "leader_style", "value": value});
    assert_eq!(
        refusal(&mut session, set(json!("circle"))),
        "\"circle\" is not a leader style; use \"none\", \"arrow\" or \"dot\""
    );
    assert_eq!(
        refusal(&mut session, set(json!([1, 2]))),
        "that value is not valid for that field"
    );
    assert_eq!(super::doc_value(&session), before);

    let error = serde_json::from_value::<DrawingMutation>(json!({
        "type": "add_note", "attach": {"sheet": "@s1"}, "at": [1, 2], "text": "NOTE",
        "leader": {"at": [0, 0]}, "leader_style": "circle"
    }))
    .unwrap_err();
    assert!(error.to_string().contains("circle"), "{error}");
}

#[test]
fn add_note_takes_a_leader_style() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"}, "at": [10, 10],
            "text": "NOTE", "leader": {"at": [0, 0]}, "leader_style": "arrow"
        }),
    );
    assert_eq!(note_of(&session)["leader_style"], "arrow");
}

#[test]
fn reattach_anchor_ties_a_free_tip_to_an_element() {
    let mut session = view_with_note(json!({"at": [2.5, 4.0]}));
    exec_ok(
        &mut session,
        json!({
            "type": "reattach_anchor", "target": "@n1", "which": "a",
            "anchor": {"ref": "q2", "role": "end"}
        }),
    );
    assert_eq!(
        note_of(&session)["leader"],
        json!({"anchor": {"ref": "q2", "role": "end"}, "at": [2.5, 4.0]})
    );
}

#[test]
fn attach_moves_a_note_into_another_frame_with_its_points() {
    let anchored = json!({"anchor": {"ref": "q1", "role": "whole"}, "at": [2.0, 3.0]});
    let mut session = view_with_note(anchored.clone());
    let place = |attach: Value, leader: &Value| {
        json!({
            "type": "set_note_field", "target": "@n1", "field": "attach",
            "value": {"attach": attach, "at": [50.0, 60.0], "leader": leader}
        })
    };
    let before = super::doc_value(&session);
    assert_eq!(
        refusal(&mut session, place(json!({"sheet": "@s1"}), &anchored)),
        SHEET_ANCHOR
    );
    assert_eq!(
        super::doc_value(&session),
        before,
        "a refusal changes nothing"
    );
    assert_eq!(
        refusal(&mut session, place(json!({"view": "@s1"}), &anchored)),
        "the note is attached to a feature of the wrong kind"
    );
    let free = json!({"at": [70.0, 80.0]});
    exec_ok(&mut session, place(json!({"sheet": "s1"}), &free));
    assert_eq!(
        note_of(&session),
        json!({"attach": {"sheet": "@s1"}, "at": [50.0, 60.0], "text": "NOTE", "leader": free})
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "reattach_anchor", "target": "@n1", "which": "a",
                "anchor": {"ref": "q2", "role": "end"}
            }),
        ),
        SHEET_ANCHOR
    );
    exec_ok(&mut session, place(json!({"view": "@v1"}), &anchored));
    assert_eq!(note_of(&session)["attach"], json!({"view": "@v1"}));
    assert_eq!(note_of(&session)["leader"], anchored);
}

#[test]
fn a_text_is_added_edited_and_deleted() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_text", "id": "t1", "attach": {"sheet": "s1"},
            "at": [10, 10], "text": "A text"
        }),
    );
    let mut expected = super::text_feature("t1", json!({"sheet": "@s1"}));
    assert_doc(
        &session,
        document(vec![first_sheet_feature(), expected.clone()]),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_text_field", "target": "@t1", "field": "at", "value": [30, 40]}),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_text_field", "target": "@t1", "field": "text", "value": "New"}),
    );
    expected["text"]["at"] = json!([30.0, 40.0]);
    expected["text"]["text"] = json!("New");
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
    for (mutation, reason) in [
        (
            json!({"type": "set_text_field", "target": "@t1", "field": "text", "value": ""}),
            "a text needs text",
        ),
        (
            json!({"type": "set_text_field", "target": "@t1", "field": "at", "value": "x"}),
            "that value is not valid for that field",
        ),
        (
            json!({"type": "set_text_field", "target": "@s1", "field": "text", "value": "x"}),
            "that target is not a text",
        ),
        (
            json!({"type": "set_note_field", "target": "@t1", "field": "text", "value": "x"}),
            "that target is not a note",
        ),
        (
            json!({"type": "delete_feature", "target": "@s1", "cascade": false}),
            "sheet 1 has 1 text",
        ),
    ] {
        assert_eq!(refusal(&mut session, mutation), reason);
    }
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@s1", "cascade": true}),
    );
    assert!(ids(&session).is_empty());
}

#[test]
fn reattach_anchor_on_a_note_replaces_the_anchor_and_keeps_at() {
    let mut session = view_with_note(json!({
        "anchor": {"ref": "q1", "role": "whole"},
        "at": [2.5, 4.0]
    }));
    exec_ok(
        &mut session,
        json!({
            "type": "reattach_anchor", "target": "@n1", "which": "a",
            "anchor": {"ref": "q2", "role": "end"}
        }),
    );
    let mut expected = note_feature("n1", json!({"view": "@v1"}));
    expected["note"]["at"] = json!([10.0, 10.0]);
    expected["note"]["text"] = json!("NOTE");
    expected["note"]["leader"] = json!({
        "anchor": {"ref": "q2", "role": "end"},
        "at": [2.5, 4.0]
    });
    assert_doc(
        &session,
        document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            expected,
        ]),
    );
}

#[test]
fn set_note_field_refusals() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
            "at": [20, 20], "text": "A note",
            "leader": {"at": [0, 0]}
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_note_field", "target": "@n1", "field": "text", "value": ""}),
        ),
        "a note needs text"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_note_field", "target": "@n1", "field": "text", "value": [1, 2]}),
        ),
        "that value is not valid for that field"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_note_field", "target": "@s1", "field": "text", "value": "x"}),
        ),
        "that target is not a note"
    );
}

#[test]
fn rename_feature_sets_a_label() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "rename_feature", "target": "@v1", "label": "Front"}),
    );
    let mut expected = base_view_feature("v1", "@s1");
    expected["label"] = json!("Front");
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
}

#[test]
fn rename_feature_refuses_an_empty_label() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "rename_feature", "target": "@s1", "label": ""}),
        ),
        "a label cannot be empty"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "rename_feature", "target": "@missing", "label": "x"}),
        ),
        "that feature is not in the drawing"
    );
}

#[test]
fn set_feature_visible_hides_and_shows() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_feature_visible", "target": "@v1", "visible": false}),
    );
    let mut expected = base_view_feature("v1", "@s1");
    expected["visible"] = json!(false);
    assert_doc(
        &session,
        document(vec![first_sheet_feature(), expected.clone()]),
    );

    exec_ok(
        &mut session,
        json!({"type": "set_feature_visible", "target": "@v1", "visible": true}),
    );
    expected
        .as_object_mut()
        .expect("the feature is an object")
        .remove("visible");
    assert_doc(&session, document(vec![first_sheet_feature(), expected]));
}

#[test]
fn set_feature_visible_refuses_a_sheet() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_feature_visible", "target": "@s1", "visible": false}),
        ),
        "a sheet cannot be hidden"
    );
}

#[test]
fn move_feature_moves_only_within_its_kind() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_sheet", "id": "s2", "size": "A4", "orientation": "portrait", "scale": [1, 1]}),
    );
    exec_ok(
        &mut session,
        json!({"type": "move_feature", "target": "@s2", "index": 0}),
    );
    // The base view keeps its place; only the two sheet slots swapped.
    assert_eq!(ids(&session), ["s2", "v1", "s1"]);
}

#[test]
fn move_feature_refuses_an_index_outside_the_kind() {
    let mut session = session();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "move_feature", "target": "@s1", "index": 1}),
        ),
        "there is no sheet at that position"
    );
}

#[test]
fn delete_feature_deletes_a_note() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
            "at": [20, 20], "text": "A note",
            "leader": {"at": [0, 0]}
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@n1", "cascade": false}),
    );
    assert_doc(&session, default_document());
}

#[test]
fn delete_feature_refuses_a_note_on_a_childless_sheet() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_note", "id": "n1", "attach": {"sheet": "@s1"},
            "at": [10, 10], "text": "A note",
            "leader": {"at": [0, 0]}
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "delete_feature", "target": "@s1", "cascade": false}),
        ),
        "sheet 1 has 1 note"
    );
    assert_eq!(ids(&session), ["s1", "n1"]);
}

#[test]
fn delete_feature_refuses_a_note_on_a_childless_base_view() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "rename_feature", "target": "@v1", "label": "Front"}),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_note", "id": "n1", "attach": {"view": "@v1"}, "at": [0, 0], "text": "A", "leader": {"at": [0, 0]}}),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "delete_feature", "target": "@v1", "cascade": false}),
        ),
        "Front has 1 note"
    );
    assert_eq!(ids(&session), ["s1", "v1", "n1"]);
}

#[test]
fn delete_feature_refusal_names_the_dependents() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "rename_feature", "target": "@v1", "label": "Front"}),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v3", "parent": "@v1", "from": "left", "offset": 50}),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_note", "id": "n1", "attach": {"view": "@v1"}, "at": [0, 0], "text": "A", "leader": {"at": [0, 0]}}),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "delete_feature", "target": "@v1", "cascade": false}),
        ),
        "Front has 2 projected views and 1 note"
    );
}

#[test]
fn delete_feature_cascade_removes_the_family() {
    let mut session = session();
    for mutation in cascade_family() {
        exec_ok(&mut session, mutation);
    }
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v1", "cascade": true}),
    );
    assert_eq!(ids(&session), ["s1", "n3"]);
}

#[test]
fn cascade_delete_restores_the_exact_hash_on_undo() {
    let mut session = session();
    for mutation in cascade_family() {
        exec_ok(&mut session, mutation);
    }
    let before = doc_core::hash::doc_hash_of(session.doc());
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v1", "cascade": true}),
    );
    assert_ne!(doc_core::hash::doc_hash_of(session.doc()), before);
    assert!(session.undo(), "the cascade is one history entry");
    assert_eq!(doc_core::hash::doc_hash_of(session.doc()), before);
}

fn cascade_family() -> Vec<Value> {
    vec![
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
        json!({"type": "add_projected_view", "id": "v3", "parent": "@v1", "from": "right", "offset": 40}),
        json!({"type": "add_note", "id": "n1", "attach": {"view": "@v1"}, "at": [0, 0], "text": "A", "leader": {"at": [0, 0]}}),
        json!({"type": "add_note", "id": "n2", "attach": {"view": "@v2"}, "at": [0, 0], "text": "B", "leader": {"at": [0, 0]}}),
        json!({"type": "add_note", "id": "n3", "attach": {"sheet": "@s1"}, "at": [10, 10], "text": "C", "leader": {"at": [0, 0]}}),
    ]
}

#[test]
fn a_sheet_cascade_takes_its_views_and_notes() {
    let mut session = session();
    for mutation in cascade_family() {
        exec_ok(&mut session, mutation);
    }
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@s1", "cascade": true}),
    );
    assert!(
        ids(&session).is_empty(),
        "the sheet took everything with it"
    );
}

fn dimension_feature(id: &str, view: &str) -> Value {
    json!({
        "kind": "dimension",
        "id": id,
        "dimension": {
            "view": view,
            "kind": "linear",
            "along": [1.0, 0.0, 0.0],
            "a": {"ref": "q1", "role": "start"},
            "b": {"ref": "q2", "role": "end"},
            "text_at": [0.0, -10.0]
        }
    })
}

fn view_with_dimension() -> super::DrawingSession {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "linear", "along": "x",
            "a": {"ref": "q1", "role": "start"},
            "b": {"ref": "q2", "role": "end"},
            "text_at": [0, -10]
        }),
    );
    session
}

#[test]
fn add_dimension_appends_one_to_its_view() {
    let session = view_with_dimension();
    let expected = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        dimension_feature("d1", "@v1"),
    ]);
    assert_doc(&session, expected);
}

#[test]
fn an_assembly_view_anchor_needs_an_instance() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "assembly-demo", "kind": "assembly"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_dimension", "view": "@v1", "kind": "linear", "along": "x",
                "a": {"ref": "q1", "role": "start"},
                "b": {"ref": "q2", "role": "end"}, "text_at": [0, -10]
            })
        ),
        "an anchor in an assembly view needs an instance"
    );
    let applied = exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "view": "@v1", "kind": "linear", "along": "x",
            "a": {"ref": "q1", "role": "start", "instance": "top"},
            "b": {"ref": "q2", "role": "end", "instance": "top/child"},
            "text_at": [0, -10]
        }),
    );
    assert_eq!(applied.created.len(), 1);
}

#[test]
fn add_dimension_mints_an_id_and_refuses_a_bad_anchor() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    let applied = exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "view": "@v1", "kind": "radius",
            "a": {"ref": "q1", "role": "whole"}, "text_at": [0, 0]
        }),
    );
    assert_eq!(applied.created.len(), 1);

    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_dimension", "view": "@missing", "kind": "linear", "along": "x",
                "a": {"ref": "q1", "role": "whole"}, "text_at": [0, 0]
            })
        ),
        "that view is not in the drawing"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_dimension", "view": "@s1", "kind": "linear", "along": "x",
                "a": {"ref": "q1", "role": "whole"}, "text_at": [0, 0]
            })
        ),
        "a dimension is added to a view"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_dimension", "view": "@v1", "kind": "linear", "along": "x",
                "a": {"ref": "", "role": "whole"}, "text_at": [0, 0]
            })
        ),
        "an anchor needs a reference"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_dimension", "view": "@v1", "kind": "angle",
                "a": {"ref": "q1", "role": "whole"}, "text_at": [0, 0]
            })
        ),
        "an angle dimension needs two anchors"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_dimension", "view": "@v1", "kind": "radius",
                "a": {"ref": "q1", "role": "whole"},
                "b": {"ref": "q2", "role": "end"}, "text_at": [0, 0]
            })
        ),
        "a radius dimension takes one anchor"
    );
}

#[test]
fn move_dimension_text_is_idempotent_and_finite() {
    let mut session = view_with_dimension();
    let version = session.version();
    exec_ok(
        &mut session,
        json!({"type": "move_dimension_text", "target": "@d1", "to": [5, -25]}),
    );
    assert_eq!(session.version(), version + 1);
    exec_ok(
        &mut session,
        json!({"type": "move_dimension_text", "target": "@d1", "to": [5, -25]}),
    );
    assert_eq!(
        session.version(),
        version + 1,
        "an equal move is a dead step"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "move_dimension_text", "target": "@v1", "to": [0, 0]})
        ),
        "that target is not a dimension"
    );
}

#[test]
fn set_dimension_field_sets_and_clears_the_three_fields() {
    let mut session = view_with_dimension();
    for mutation in [
        json!({"type": "set_dimension_field", "target": "@d1", "field": "text", "value": "<> H7"}),
        json!({"type": "set_dimension_field", "target": "@d1", "field": "precision", "value": 3}),
        json!({
            "type": "set_dimension_field", "target": "@d1", "field": "tolerance",
            "value": {"symmetric": {"value": 0.1}}
        }),
    ] {
        exec_ok(&mut session, mutation);
    }
    let expected = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        json!({
            "kind": "dimension",
            "id": "d1",
            "dimension": {
                "view": "@v1",
                "kind": "linear",
                "along": [1.0, 0.0, 0.0],
                "a": {"ref": "q1", "role": "start"},
                "b": {"ref": "q2", "role": "end"},
                "text_at": [0.0, -10.0],
                "text": "<> H7",
                "precision": 3,
                "tolerance": {"symmetric": {"value": 0.1}}
            }
        }),
    ]);
    assert_doc(&session, expected);

    for (field, value) in [
        ("text", json!(null)),
        ("precision", json!(null)),
        ("tolerance", json!(null)),
    ] {
        exec_ok(
            &mut session,
            json!({"type": "set_dimension_field", "target": "@d1", "field": field, "value": value}),
        );
    }
    assert_doc(
        &session,
        document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            dimension_feature("d1", "@v1"),
        ]),
    );

    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_dimension_field", "target": "@d1", "field": "text", "value": ""})
        ),
        "a dimension text cannot be empty"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_dimension_field", "target": "@d1", "field": "text", "value": 2})
        ),
        "that value is not valid for that field"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "set_dimension_field", "target": "@d1", "field": "tolerance",
                "value": {"symmetric": {"value": -0.1}}
            })
        ),
        "a symmetric tolerance cannot be negative"
    );
}

#[test]
fn set_dimension_field_swaps_only_a_radial_kind() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "diameter",
            "a": {"ref": "q1", "role": "whole"},
            "text_at": [0, -10]
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "aligned"}),
        ),
        "only radius and diameter can be swapped; redraw the dimension for another kind"
    );
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "radius"}),
    );
    assert_doc(
        &session,
        document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            json!({
                "kind": "dimension",
                "id": "d1",
                "dimension": {
                    "view": "@v1",
                    "kind": "radius",
                    "a": {"ref": "q1", "role": "whole"},
                    "text_at": [0.0, -10.0]
                }
            }),
        ]),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "diameter"}),
    );
    assert_doc(
        &session,
        document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            json!({
                "kind": "dimension",
                "id": "d1",
                "dimension": {
                    "view": "@v1",
                    "kind": "diameter",
                    "a": {"ref": "q1", "role": "whole"},
                    "text_at": [0.0, -10.0]
                }
            }),
        ]),
    );

    let mut linear = view_with_dimension();
    assert_eq!(
        refusal(
            &mut linear,
            json!({"type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "diameter"}),
        ),
        "only radius and diameter can be swapped; redraw the dimension for another kind"
    );

    // A text override that happens to spell a kind is still stored as text.
    let mut text = view_with_dimension();
    exec_ok(
        &mut text,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "text", "value": "radius"}),
    );
    let feature = text.doc().feature("d1").expect("the dimension");
    let crate::doc::features::DrawingFeature::Dimension { dimension, .. } = feature else {
        panic!("not a dimension");
    };
    assert_eq!(dimension.text.as_deref(), Some("radius"));
}

#[test]
fn set_dimension_field_refuses_radius_on_a_two_anchor_diameter() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "diameter",
            "a": {"ref": "q1", "role": {"outline": {"extreme": "x_min"}}},
            "b": {"ref": "q1", "role": {"outline": {"extreme": "x_max"}}},
            "text_at": [0, -10]
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "radius"}),
        ),
        "a radius dimension takes one anchor"
    );
}

#[test]
fn reattach_anchor_replaces_one_end() {
    let mut session = view_with_dimension();
    exec_ok(
        &mut session,
        json!({
            "type": "reattach_anchor", "target": "@d1", "which": "b",
            "anchor": {"ref": "q9", "role": {"outline": {"extreme": "x_max"}}}
        }),
    );
    let expected = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        json!({
            "kind": "dimension",
            "id": "d1",
            "dimension": {
                "view": "@v1",
                "kind": "linear",
                "along": [1.0, 0.0, 0.0],
                "a": {"ref": "q1", "role": "start"},
                "b": {"ref": "q9", "role": {"outline": {"extreme": "x_max"}}},
                "text_at": [0.0, -10.0]
            }
        }),
    ]);
    assert_doc(&session, expected);
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "reattach_anchor", "target": "@d1", "which": "a",
                "anchor": {"ref": "", "role": "start"}
            })
        ),
        "an anchor needs a reference"
    );
}

#[test]
fn add_centre_mark_appends_one_to_its_view() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_centre_mark", "id": "m1", "view": "@v1",
            "anchor": {"ref": "q1", "role": "center"}
        }),
    );
    let expected = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        json!({
            "kind": "centre_mark",
            "id": "m1",
            "centre_mark": {
                "view": "@v1",
                "anchor": {"ref": "q1", "role": "center"}
            }
        }),
    ]);
    assert_doc(&session, expected);
}

#[test]
fn add_centre_mark_refuses_a_duplicate_anchor_and_a_bad_role() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_centre_mark", "id": "m1", "view": "@v1",
            "anchor": {"ref": "q1", "role": "center"}
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_centre_mark", "view": "@v1",
                "anchor": {"ref": "q1", "role": "center"}
            }),
        ),
        "That circle already has a centre mark."
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_centre_mark", "id": "m2", "view": "@v1",
            "anchor": {"ref": "q2", "role": "axis"}
        }),
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_centre_mark", "view": "@v1",
                "anchor": {"ref": "q2", "role": "axis"}
            }),
        ),
        "That face already has a centre line."
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_centre_mark", "view": "@v1",
                "anchor": {"ref": "q3", "role": "whole"}
            }),
        ),
        "a centre mark anchor must be a circle centre or a face axis"
    );
}

#[test]
fn reattach_anchor_on_a_centre_mark_replaces_its_anchor() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_centre_mark", "id": "m1", "view": "@v1",
            "anchor": {"ref": "q1", "role": "center"}
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "reattach_anchor", "target": "@m1",
            "anchor": {"ref": "q2", "role": "axis"}
        }),
    );
    let expected = document(vec![
        first_sheet_feature(),
        base_view_feature("v1", "@s1"),
        json!({
            "kind": "centre_mark",
            "id": "m1",
            "centre_mark": {
                "view": "@v1",
                "anchor": {"ref": "q2", "role": "axis"}
            }
        }),
    ]);
    assert_doc(&session, expected);
}

#[test]
fn a_centre_mark_is_a_view_dependent_the_cascade_takes() {
    let mut session = session();
    for mutation in [
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
        json!({
            "type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 40
        }),
        json!({
            "type": "add_centre_mark", "id": "m1", "view": "@v1",
            "anchor": {"ref": "q1", "role": "center"}
        }),
        json!({
            "type": "add_centre_mark", "id": "m2", "view": "@v2",
            "anchor": {"ref": "q2", "role": "center"}
        }),
    ] {
        exec_ok(&mut session, mutation);
    }
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "delete_feature", "target": "@v1", "cascade": false})
        ),
        "base view 1 has 1 projected view and 2 centre marks"
    );
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v1", "cascade": true}),
    );
    assert_eq!(ids(&session), vec!["s1".to_string()]);
}

#[test]
fn a_dimension_is_a_view_dependent_the_cascade_takes() {
    let mut session = view_with_dimension();
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "delete_feature", "target": "@v1", "cascade": false})
        ),
        "base view 1 has 1 dimension"
    );
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v1", "cascade": true}),
    );
    assert_eq!(ids(&session), vec!["s1".to_string()]);

    // A dimension on its own deletes without a cascade.
    let mut session = view_with_dimension();
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@d1", "cascade": false}),
    );
    assert_eq!(ids(&session), vec!["s1".to_string(), "v1".to_string()]);
}

#[test]
fn reattach_refuses_before_writing_an_angle_vertex() {
    let mut session = session();
    for mutation in [
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "angle",
            "a": {"ref": "q1", "role": "whole"},
            "b": {"ref": "q2", "role": "whole"},
            "text_at": [10, 10]
        }),
    ] {
        exec_ok(&mut session, mutation);
    }
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "reattach_anchor", "target": "@d1", "which": "a",
                "anchor": {"ref": "q9", "role": "vertex"}
            })
        ),
        "an angle dimension needs two line anchors"
    );
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "reattach_anchor", "target": "@d1", "which": "b",
                "anchor": {"ref": "q9", "role": "vertex"}
            })
        ),
        "an angle dimension needs two line anchors"
    );
}

#[test]
fn an_angle_takes_keeps_and_drops_its_rays() {
    let mut session = view_with_dimension();
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d2", "view": "@v1", "kind": "angle",
            "a": {"ref": "q1", "role": "whole"}, "b": {"ref": "q2", "role": "whole"},
            "text_at": [10, 10]
        }),
    );
    let set = |target: &str, value: serde_json::Value| {
        json!({
            "type": "set_dimension_field", "target": target, "field": "rays", "value": value
        })
    };
    let rays = |session: &super::DrawingSession| match session.doc().feature("d2") {
        Some(crate::doc::features::DrawingFeature::Dimension { dimension, .. }) => dimension.rays,
        _ => panic!("the angle is in the drawing"),
    };
    assert_eq!(rays(&session), None, "a new angle follows its text");

    // Stored as unit vectors.
    exec_ok(&mut session, set("@d2", json!([[-2, 0, 0], [0, 3, 4]])));
    let held = Some([[-1.0, 0.0, 0.0], [0.0, 0.6, 0.8]]);
    assert_eq!(rays(&session), held);

    exec_ok(
        &mut session,
        json!({
            "type": "reattach_anchor", "target": "@d2", "which": "b",
            "anchor": {"ref": "q9", "role": "whole"}
        }),
    );
    assert_eq!(rays(&session), held, "a re-picked side keeps them");

    for (target, value, message) in [
        (
            "@d2",
            json!([[0, 0, 0], [0, 1, 0]]),
            "an angle's ray must be a finite nonzero vector",
        ),
        (
            "@d2",
            json!([0, 1, 0]),
            "that value is not valid for that field",
        ),
        (
            "@d1",
            json!([[1, 0, 0], [0, 1, 0]]),
            "only an angle dimension takes `rays`",
        ),
        ("@d1", json!(null), "only an angle dimension takes `rays`"),
    ] {
        assert_eq!(refusal(&mut session, set(target, value)), message);
    }
    assert_eq!(rays(&session), held, "a refusal writes nothing");

    // The pair is no value for a field that takes one vector.
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "set_dimension_field", "target": "@d1", "field": "along",
                "value": [[1, 0, 0], [0, 1, 0]]
            })
        ),
        "that value is not valid for that field"
    );

    exec_ok(&mut session, set("@d2", json!(null)));
    assert_eq!(rays(&session), None);
}

#[test]
fn validation_refuses_rays_that_are_no_direction_or_on_another_kind() {
    let codes = |kind: &str, rays: serde_json::Value| {
        let mut feature = dimension_feature("d1", "@v1");
        feature["dimension"]["kind"] = json!(kind);
        if kind != "linear" {
            feature["dimension"]
                .as_object_mut()
                .expect("the dimension")
                .remove("along");
        }
        feature["dimension"]["rays"] = rays;
        let doc: crate::doc::DrawingDoc = serde_json::from_value(document(vec![
            first_sheet_feature(),
            base_view_feature("v1", "@s1"),
            feature,
        ]))
        .expect("the drawing parses");
        doc_core::document::Document::validate(&doc, &crate::context::DrawingContext::standard())
            .into_iter()
            .map(|diagnostic| diagnostic.code)
            .collect::<Vec<_>>()
    };
    let good = json!([[1, 0, 0], [0, 1, 0]]);
    assert!(codes("angle", good.clone()).is_empty());
    assert_eq!(codes("angle", json!([[1, 0, 0], [0, 0, 0]])), ["bad-rays"]);
    assert_eq!(codes("linear", good), ["extra-rays"]);
}
