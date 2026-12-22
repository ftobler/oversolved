//! A one-anchor diameter with an `along` direction is a linear diameter: it
//! measures the circle's diameter between its two extremes along that
//! direction and draws (and snaps) like a linear dimension, keeping its `Ø`.
//! The fixtures are the model-space wedge: a bore of radius 3 face on in the
//! front view and a circle of radius 2 on a tilted axis.

use serde_json::json;

use doc_core::document::Document;

use crate::annotate::{self, DimensionContext, DimensionStatus, SnapGeometryKind};
use crate::context::DrawingContext;
use crate::doc::features::{
    DimKind, DimensionDef, DrawingFeature, LengthUnit, NamedView, Standard, ViewOrientation,
};
use crate::doc::DrawingDoc;
use crate::layout::Placement;
use crate::projection::{Projection, Vec3};

use super::model_space::{
    base_view, close, def, measure, named, store, value_of, wedge, whole, BORE_RADIUS, GENERATION,
    SOURCE,
};
use super::{exec_ok, refusal, session};

fn linear_diameter(name: &str, along: Vec3) -> DimensionDef {
    let mut def = def(DimKind::Diameter, whole(name), None);
    def.along = Some(along);
    def
}

/// The sheet-space snap geometry of `def`, the same measurement the draw
/// step lays out.
fn snap_geometry(
    projection: &Projection,
    placement: &Placement,
    def: &DimensionDef,
) -> annotate::SnapGeometry {
    let store = store(projection);
    annotate::dimension_geometry(&DimensionContext {
        id: "d1",
        def,
        projection: Some(projection),
        generation: Some(GENERATION),
        source_doc_id: SOURCE,
        resolutions: &store,
        placement,
        cut_depth: None,
        standard: Standard::Iso,
        unit: LengthUnit::Mm,
        dimension_label: "Dimension 1".to_string(),
        view_label: "View".to_string(),
        last: None,
    })
    .expect("a measured dimension has snap geometry")
}

fn close2(actual: [f64; 2], expected: [f64; 2]) {
    close(actual[0], expected[0]);
    close(actual[1], expected[1]);
}

#[test]
fn a_linear_diameter_measures_across_the_circle_between_its_extremes() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    for (along, ends) in [
        ([1.0, 0.0, 0.0], [[12.0, 7.0], [18.0, 7.0]]),
        ([0.0, 1.0, 0.0], [[15.0, 4.0], [15.0, 10.0]]),
    ] {
        let def = linear_diameter("hole", along);
        close(value_of(&projection, &front, &def), BORE_RADIUS * 2.0);
        let out = measure(&projection, &front, &def);
        assert!(
            out.text
                .as_deref()
                .is_some_and(|text| text.starts_with('\u{00d8}')),
            "{:?}",
            out.text
        );
        let geometry = snap_geometry(&projection, &front, &def);
        assert_eq!(
            geometry.kind,
            SnapGeometryKind::Linear,
            "it snaps as linear"
        );
        close2(geometry.anchors[0], front.model_to_sheet(ends[0]));
        close2(geometry.anchors[1], front.model_to_sheet(ends[1]));
    }
    // Without a direction the same anchor keeps its radial leader.
    let radial = def(DimKind::Diameter, whole("hole"), None);
    close(value_of(&projection, &front, &radial), BORE_RADIUS * 2.0);
    assert_eq!(
        snap_geometry(&projection, &front, &radial).kind,
        SnapGeometryKind::Circle
    );
}

#[test]
fn an_oblique_circle_takes_its_linear_diameter_in_the_circle_plane() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let def = linear_diameter("tilted", [1.0, 0.0, 0.0]);
    close(value_of(&projection, &iso, &def), 4.0);
    let geometry = snap_geometry(&projection, &iso, &def);
    assert_eq!(geometry.kind, SnapGeometryKind::Linear);
    // The model X extremes of the tilted circle (centre (15, 15, 5), r 2).
    let frame = iso.frame;
    let local = |p: Vec3| {
        [
            p[0] * frame.x[0] + p[1] * frame.x[1] + p[2] * frame.x[2],
            p[0] * frame.y[0] + p[1] * frame.y[1] + p[2] * frame.y[2],
        ]
    };
    close2(
        geometry.anchors[0],
        iso.model_to_sheet(local([13.0, 15.0, 5.0])),
    );
    close2(
        geometry.anchors[1],
        iso.model_to_sheet(local([17.0, 15.0, 5.0])),
    );
}

#[test]
fn a_linear_diameter_along_the_circle_axis_refuses() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let out = measure(&projection, &iso, &linear_diameter("hole", [0.0, 0.0, 1.0]));
    assert_eq!(out.status, DimensionStatus::Error);
    assert!(
        out.message
            .as_deref()
            .is_some_and(|message| message.contains("runs along the circle's axis")),
        "{:?}",
        out.message
    );
}

#[test]
fn only_a_one_anchor_diameter_takes_along_besides_linear() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": SOURCE, "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "diameter",
            "along": "view_x", "a": {"ref": "hole", "role": "whole"}, "text_at": [0, 20]
        }),
    );
    let along = |session: &super::DrawingSession| match session.doc().feature("d1") {
        Some(DrawingFeature::Dimension { dimension, .. }) => dimension.along,
        _ => panic!("the dimension"),
    };
    assert_eq!(along(&session), Some([1.0, 0.0, 0.0]));
    for (mutation, expected) in [
        (
            json!({
                "type": "add_dimension", "view": "@v1", "kind": "diameter", "along": "x",
                "a": {"ref": "bore", "role": {"outline": {"extreme": "x_min"}}},
                "b": {"ref": "bore", "role": {"outline": {"extreme": "x_max"}}},
                "text_at": [0, 20]
            }),
            "one-anchor diameter",
        ),
        (
            json!({
                "type": "add_dimension", "view": "@v1", "kind": "radius", "along": "x",
                "a": {"ref": "hole", "role": "whole"}, "text_at": [0, 20]
            }),
            "one-anchor diameter",
        ),
        (
            json!({
                "type": "reattach_anchor", "target": "@d1", "which": "b",
                "anchor": {"ref": "bore", "role": {"outline": {"extreme": "x_max"}}}
            }),
            "a linear diameter takes one anchor",
        ),
    ] {
        let message = refusal(&mut session, mutation);
        assert!(message.contains(expected), "{message}");
    }
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": "y"}),
    );
    assert_eq!(along(&session), Some([0.0, 1.0, 0.0]));
    // Clearing returns it to the radial leader.
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": null}),
    );
    assert_eq!(along(&session), None);
    // A swap to a radius drops the direction a radius cannot carry.
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": "x"}),
    );
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "radius"}),
    );
    assert_eq!(along(&session), None);
    let refused = refusal(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": "x"}),
    );
    assert!(refused.contains("one-anchor diameter"), "{refused}");
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d2", "view": "@v1", "kind": "linear",
            "along": "x", "a": {"ref": "bottom", "role": "whole"}, "text_at": [0, -20]
        }),
    );
    let kept = refusal(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d2", "field": "along", "value": null}),
    );
    assert!(kept.contains("a linear dimension needs one"), "{kept}");
}

#[test]
fn validation_reports_a_direction_on_a_kind_that_takes_none() {
    let codes = |def: DimensionDef| {
        let mut doc = DrawingDoc::new_default(Standard::Iso);
        doc.features.push(base_view(
            "v1",
            ViewOrientation::Named {
                named: NamedView::Front,
            },
        ));
        doc.features.push(DrawingFeature::Dimension {
            id: "d1".to_string(),
            label: None,
            visible: None,
            dimension: def,
        });
        doc.validate(&DrawingContext::standard())
            .into_iter()
            .map(|diagnostic| diagnostic.code)
            .collect::<Vec<_>>()
    };
    assert!(codes(linear_diameter("hole", [1.0, 0.0, 0.0])).is_empty());
    let mut radius = def(DimKind::Radius, whole("hole"), None);
    radius.along = Some([1.0, 0.0, 0.0]);
    assert_eq!(codes(radius), vec!["extra-along".to_string()]);
    assert_eq!(
        codes(linear_diameter("hole", [0.0, 0.0, 0.0])),
        vec!["bad-along".to_string()]
    );
}
