//! Dimension values, refusals, resolution states, text and anchor selection
//! over the real `DVP1` fixtures.

use std::collections::HashMap;
use std::path::Path;

use crate::annotate::{
    self, AnchorPredicate, AnchorSource, AxisOrientation, DimensionContext, DimensionStatus,
};
use crate::doc::features::{
    Anchor, AnchorRole, BaseViewDef, CentreMarkDef, DimKind, DimensionDef, DrawingFeature, Extreme,
    LengthUnit, NamedView, SourceKind, SourceRef, Tolerance, ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::layout::{plan_views, Placement};
use crate::projection::{decode, EdgeGeom, Projection};
use crate::render::{projection_requests_with_store, Deriver, PickTarget, ProjectionStore};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

const SOURCE: &str = "part-demo";
const GENERATION: &str = "g1";

fn fixture(name: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(format!("{name}.dvp"));
    let bytes =
        std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    decode(&bytes).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn doc_and_placement(projection: &Projection, named: NamedView) -> (DrawingDoc, Placement) {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(DrawingFeature::BaseView {
        id: "v1".to_string(),
        label: Some("Front".to_string()),
        visible: None,
        base_view: BaseViewDef {
            sheet: Ref::new("s1"),
            source: SourceRef {
                doc_id: SOURCE.to_string(),
                kind: SourceKind::Part,
            },
            orientation: ViewOrientation::Named { named },
            scale: None,
            at: [200.0, 150.0],
            label_offset: None,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances: None,
            _legacy_centre_marks: None,
        },
    });
    let mut projections: HashMap<String, &Projection> = HashMap::new();
    projections.insert("v1".to_string(), projection);
    let placement = plan_views(&doc, &projections)
        .into_iter()
        .find(|placement| placement.id == "v1")
        .expect("the view is placed");
    (doc, placement)
}

fn resolved(store: &mut ResolutionStore, query: &str) {
    store.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: query.to_string(),
            status: ResolutionStatus::Resolved,
            minted: Some(query.to_string()),
            instance: None,
            message: None,
        }],
    );
}

fn minted(projection: &Projection, edge: usize) -> String {
    projection
        .edge_query(&projection.edges[edge])
        .expect("the edge is named")
        .to_string()
}

fn face_minted(projection: &Projection, face: usize) -> String {
    projection
        .face_query(&projection.faces[face])
        .expect("the face is named")
        .to_string()
}

fn anchor(query: &str, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: query.to_string(),
        role,
        instance: None,
    }
}

/// A dimension kind as these tests spell it: `H` and `V` are a `linear`
/// dimension along the view's sheet right and sheet up (the parity cases of
/// the model-direction `linear` kind).
#[derive(Clone, Copy)]
enum Kind {
    H,
    V,
    Of(DimKind),
}

impl From<DimKind> for Kind {
    fn from(kind: DimKind) -> Self {
        Kind::Of(kind)
    }
}

/// The stored kind and `along` a test kind means in `frame`.
fn kind_along(kind: Kind, frame: crate::frames::ViewFrame) -> (DimKind, Option<[f64; 3]>) {
    match kind {
        Kind::H => (DimKind::Linear, Some(frame.x)),
        Kind::V => (DimKind::Linear, Some(frame.y)),
        Kind::Of(kind) => (kind, None),
    }
}

fn def_of(
    kind: Kind,
    frame: crate::frames::ViewFrame,
    a: Anchor,
    b: Option<Anchor>,
    text_at: [f64; 2],
) -> DimensionDef {
    let (kind, along) = kind_along(kind, frame);
    DimensionDef {
        view: Ref::new("v1"),
        kind,
        along,
        rays: None,
        space: None,
        a,
        b,
        text_at,
        text: None,
        precision: None,
        tolerance: None,
        last: None,
    }
}

fn context<'a>(
    def: &'a DimensionDef,
    projection: &'a Projection,
    placement: &'a Placement,
    store: &'a ResolutionStore,
    unit: LengthUnit,
) -> DimensionContext<'a> {
    DimensionContext {
        id: "d1",
        def,
        projection: Some(projection),
        generation: Some(GENERATION),
        source_doc_id: SOURCE,
        resolutions: store,
        placement,
        cut_depth: None,
        unit,
        dimension_label: "Dimension 1".to_string(),
        view_label: "Front".to_string(),
        last: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn measure(
    projection: &Projection,
    placement: &Placement,
    store: &ResolutionStore,
    kind: impl Into<Kind>,
    a: Anchor,
    b: Option<Anchor>,
    text_at: [f64; 2],
    unit: LengthUnit,
) -> annotate::DimensionOut {
    let def = def_of(kind.into(), placement.frame, a, b, text_at);
    annotate::dimension(&context(&def, projection, placement, store, unit))
}

fn close(actual: Option<f64>, expected: f64) {
    let actual = actual.expect("a measured value");
    assert!(
        (actual - expected).abs() <= 1e-9,
        "expected {expected}, got {actual}"
    );
}

#[test]
fn box_front_linear_values_are_the_modelled_ten_and_twenty() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let left = minted(&projection, 5);
    let right = minted(&projection, 8);
    let bottom = minted(&projection, 1);
    for query in [&left, &right, &bottom] {
        resolved(&mut store, query);
    }
    let horizontal = measure(
        &projection,
        &placement,
        &store,
        Kind::H,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(horizontal.status, DimensionStatus::Ok);
    close(horizontal.value, 10.0);
    assert_eq!(horizontal.text.as_deref(), Some("10"));

    let vertical = measure(
        &projection,
        &placement,
        &store,
        Kind::V,
        anchor(&left, AnchorRole::Start),
        Some(anchor(&left, AnchorRole::End)),
        [-15.0, 10.0],
        LengthUnit::Mm,
    );
    assert_eq!(vertical.status, DimensionStatus::Ok);
    close(vertical.value, 20.0);

    // One anchor on a line measures the line's own projected extent.
    let line = measure(
        &projection,
        &placement,
        &store,
        DimKind::Aligned,
        anchor(&bottom, AnchorRole::Whole),
        None,
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(line.status, DimensionStatus::Ok);
    close(line.value, 10.0);
}

#[test]
fn a_face_on_circle_measures_its_diameter_and_a_side_on_one_refuses() {
    let projection = fixture("box-hole-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let hole = minted(&projection, 12);
    resolved(&mut store, &hole);
    let diameter = measure(
        &projection,
        &placement,
        &store,
        DimKind::Diameter,
        anchor(&hole, AnchorRole::Whole),
        None,
        [0.0, 0.0],
        LengthUnit::Mm,
    );
    assert_eq!(diameter.status, DimensionStatus::Ok);
    close(diameter.value, 8.0);
    assert_eq!(diameter.text.as_deref(), Some("\u{00d8}8"));

    let side = fixture("box-hole-top");
    let (_doc, placement) = doc_and_placement(&side, NamedView::Top);
    let mut store = ResolutionStore::default();
    let circle = minted(&side, 12);
    resolved(&mut store, &circle);
    let refused = measure(
        &side,
        &placement,
        &store,
        DimKind::Radius,
        anchor(&circle, AnchorRole::Whole),
        None,
        [0.0, 0.0],
        LengthUnit::Mm,
    );
    assert_eq!(refused.status, DimensionStatus::Error);
    assert_eq!(
        refused.message.as_deref(),
        Some("Radius needs the circle seen face on in this view")
    );
}

#[test]
fn face_on_accepts_the_solver_tolerance_and_rejects_an_oblique_axis() {
    use crate::annotate::anchor::face_on;
    let n = [0.0, 0.0, 1.0];
    assert!(face_on([0.0, 1e-8, 1.0], n));
    assert!(face_on([0.0, 0.0, -1.0], n));
    assert!(!face_on([0.0, 1e-4, 1.0], n));
}

#[test]
fn a_circle_edge_class_follows_its_projection() {
    use crate::annotate::anchor::AnchorClass;
    let cases = [
        ("box-hole-front", NamedView::Front, AnchorClass::Circle),
        ("box-hole-top", NamedView::Top, AnchorClass::Line),
        ("box-hole-iso", NamedView::Iso, AnchorClass::Ellipse),
        ("fillet-block-front", NamedView::Front, AnchorClass::Arc),
    ];
    for (name, named, expected) in cases {
        let projection = fixture(name);
        let edge = projection
            .edges
            .iter()
            .position(|row| matches!(row.geom, EdgeGeom::Circle { .. }))
            .expect("a circle edge");
        let query = minted(&projection, edge);
        let (_doc, placement) = doc_and_placement(&projection, named);
        let mut store = ResolutionStore::default();
        resolved(&mut store, &query);
        let answer = crate::annotate::anchor::resolve(
            &anchor(&query, AnchorRole::Whole),
            Some(&projection),
            placement.frame,
            Some(GENERATION),
            SOURCE,
            &store,
            placement.scale,
        );
        let geometry = answer.geometry.expect("resolved geometry");
        assert_eq!(geometry.class, expected, "{name}");
        match expected {
            AnchorClass::Circle | AnchorClass::Arc => {
                assert!(geometry.circle.is_some(), "{name}");
                assert!(geometry.span.is_none(), "{name}");
            }
            AnchorClass::Line => {
                assert!(geometry.circle.is_none(), "{name}");
                let span = geometry.span.expect("the edge-on circle's diameter");
                let length =
                    ((span[1][0] - span[0][0]).powi(2) + (span[1][1] - span[0][1]).powi(2)).sqrt();
                close(Some(length), 8.0);
            }
            AnchorClass::Ellipse => {
                assert!(geometry.circle.is_none(), "{name}");
                assert!(geometry.line.is_none(), "{name}");
                assert!(geometry.span.is_none(), "{name}");
            }
            _ => {}
        }
    }
}

#[test]
fn swapping_a_diameter_to_a_radius_halves_the_derived_value() {
    let projection = fixture("box-hole-front");
    let (mut doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let hole = minted(&projection, 12);
    doc.features.push(DrawingFeature::Dimension {
        id: "d1".to_string(),
        label: None,
        visible: None,
        dimension: def_of(
            DimKind::Diameter.into(),
            placement.frame,
            anchor(&hole, AnchorRole::Whole),
            None,
            [0.0, 0.0],
        ),
    });
    let mut session =
        doc_core::session::Session::new(doc, crate::context::DrawingContext::standard(), 7);
    let mutation: crate::mutations::DrawingMutation = serde_json::from_value(serde_json::json!({
        "type": "set_dimension_field", "target": "@d1", "field": "kind", "value": "radius"
    }))
    .expect("the mutation parses");
    session.execute(&mutation).expect("the swap is accepted");
    let Some(DrawingFeature::Dimension { dimension, .. }) = session.doc().feature("d1") else {
        panic!("the dimension is still there");
    };
    let mut store = ResolutionStore::default();
    resolved(&mut store, &hole);
    let value = annotate::dimension(&context(
        dimension,
        &projection,
        &placement,
        &store,
        LengthUnit::Mm,
    ));
    assert_eq!(value.status, DimensionStatus::Ok);
    close(value.value, 4.0);
    assert_eq!(value.text.as_deref(), Some("R4"));
}

#[test]
fn a_diameter_on_a_circle_a_hair_off_face_on_measures() {
    let mut projection = fixture("box-hole-front");
    let edge = projection
        .edges
        .iter()
        .position(|row| matches!(row.geom, EdgeGeom::Circle { .. }))
        .expect("a circle edge");
    if let EdgeGeom::Circle { axis, .. } = &mut projection.edges[edge].geom {
        *axis = [0.0, 1e-8, 1.0];
    }
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let hole = minted(&projection, edge);
    resolved(&mut store, &hole);
    let diameter = measure(
        &projection,
        &placement,
        &store,
        DimKind::Diameter,
        anchor(&hole, AnchorRole::Whole),
        None,
        [0.0, 0.0],
        LengthUnit::Mm,
    );
    assert_eq!(
        diameter.status,
        DimensionStatus::Ok,
        "{:?}",
        diameter.message
    );
    close(diameter.value, 8.0);
}

#[test]
fn a_nearly_face_on_circle_takes_a_centre_mark() {
    let mut projection = fixture("box-hole-front");
    let edge = projection
        .edges
        .iter()
        .position(|row| matches!(row.geom, EdgeGeom::Circle { .. }))
        .expect("a circle edge");
    if let EdgeGeom::Circle { axis, .. } = &mut projection.edges[edge].geom {
        *axis = [0.0, 1e-8, 1.0];
    }
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let circle = minted(&projection, edge);
    let pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: circle.clone(),
        instance: None,
    };
    let centre = placement.model_to_sheet(edge_centre(&projection, edge));
    let anchor = annotate::centre_mark_anchor_at(&pick, &placement, &projection, centre)
        .expect("a nearly face-on circle takes a centre mark");
    assert_eq!(anchor.role, AnchorRole::Center);
    assert_eq!(anchor.r#ref, circle);
}

#[test]
fn an_edge_on_circle_pick_behaves_like_a_whole_line() {
    use crate::annotate::anchor::AnchorClass;
    let projection = fixture("box-hole-top");
    let edge = projection
        .edges
        .iter()
        .position(|row| matches!(row.geom, EdgeGeom::Circle { .. }))
        .expect("a circle edge");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Top);
    let pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: minted(&projection, edge),
        instance: None,
    };
    let hit = annotate::anchor_at(&pick, &placement, &projection, [0.0, 0.0]).expect("anchor");
    assert_eq!(hit.anchor.role, AnchorRole::Whole);
    assert_eq!(hit.geometry.expect("geometry").class, AnchorClass::Line);
    let span = hit.span.expect("a whole edge-on circle carries its span");
    let length = ((span[1][0] - span[0][0]).powi(2) + (span[1][1] - span[0][1]).powi(2)).sqrt();
    assert!((length - 8.0 * placement.scale).abs() < 1e-9, "{length}");
}

#[test]
fn an_edge_on_circle_pick_exposes_its_line_and_point_roles() {
    use crate::annotate::anchor::AnchorClass;
    let projection = fixture("box-hole-top");
    let edge = projection
        .edges
        .iter()
        .position(|row| matches!(row.geom, EdgeGeom::Circle { .. }))
        .expect("a circle edge");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Top);
    let pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: minted(&projection, edge),
        instance: None,
    };
    let whole = annotate::anchor_at(&pick, &placement, &projection, [0.0, 0.0]).expect("anchor");
    assert_eq!(whole.anchor.role, AnchorRole::Whole);
    let geometry = whole.geometry.expect("geometry");
    assert_eq!(geometry.class, AnchorClass::Line);
    let line = geometry.line.expect("an edge-on circle carries a line");
    let model_span = geometry.span.expect("the projected diameter");
    assert!((line.point[0] - model_span[0][0]).abs() < 1e-12);
    assert!((line.point[1] - model_span[0][1]).abs() < 1e-12);
    let dx = model_span[1][0] - model_span[0][0];
    let dy = model_span[1][1] - model_span[0][1];
    let length = (dx * dx + dy * dy).sqrt();
    assert!((line.dir[0] - dx / length).abs() < 1e-12);
    assert!((line.dir[1] - dy / length).abs() < 1e-12);

    let sheet_span = whole.span.expect("a whole edge-on circle carries its span");
    let sheet_mid = [
        (sheet_span[0][0] + sheet_span[1][0]) * 0.5,
        (sheet_span[0][1] + sheet_span[1][1]) * 0.5,
    ];
    let model_mid = [
        (model_span[0][0] + model_span[1][0]) * 0.5,
        (model_span[0][1] + model_span[1][1]) * 0.5,
    ];
    for (label, click, role, expected_point) in [
        ("start", sheet_span[0], AnchorRole::Start, model_span[0]),
        ("end", sheet_span[1], AnchorRole::End, model_span[1]),
        ("mid", sheet_mid, AnchorRole::Mid, model_mid),
    ] {
        let hit = annotate::anchor_at(&pick, &placement, &projection, click)
            .unwrap_or_else(|| panic!("{label} anchor"));
        assert_eq!(hit.anchor.role, role, "{label}");
        assert_eq!(hit.span, None, "{label}");
        let role_geometry = hit.geometry.expect("role geometry");
        assert!(role_geometry.line.is_some(), "{label}");
        assert!(
            (role_geometry.point[0] - expected_point[0]).abs() < 1e-12,
            "{label}"
        );
        assert!(
            (role_geometry.point[1] - expected_point[1]).abs() < 1e-12,
            "{label}"
        );
    }
}

#[test]
fn a_cylinder_diameter_across_its_two_outlines_reads_ten() {
    let projection = fixture("cylinder-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let cylinder = face_minted(&projection, 2);
    resolved(&mut store, &cylinder);
    let diameter = measure(
        &projection,
        &placement,
        &store,
        DimKind::Diameter,
        anchor(
            &cylinder,
            AnchorRole::Outline {
                extreme: Extreme::XMin,
            },
        ),
        Some(anchor(
            &cylinder,
            AnchorRole::Outline {
                extreme: Extreme::XMax,
            },
        )),
        [0.0, -10.0],
        LengthUnit::Mm,
    );
    assert_eq!(diameter.status, DimensionStatus::Ok);
    close(diameter.value, 10.0);
}

#[test]
fn an_angle_between_two_box_edges_reads_ninety_degrees() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let horizontal = minted(&projection, 1);
    let vertical = minted(&projection, 3);
    resolved(&mut store, &horizontal);
    resolved(&mut store, &vertical);
    let angle = measure(
        &projection,
        &placement,
        &store,
        DimKind::Angle,
        anchor(&horizontal, AnchorRole::Whole),
        Some(anchor(&vertical, AnchorRole::Whole)),
        [6.0, 6.0],
        LengthUnit::Mm,
    );
    assert_eq!(angle.status, DimensionStatus::Ok);
    close(angle.value, 90.0);
    assert_eq!(angle.text.as_deref(), Some("90\u{00b0}"));

    // The arc shares the arrowheads' ink-filled style, and only the heads may
    // show it: a filled arc is a solid segment down to its chord.
    let svg = export_2d::svg::write_group(
        "d1",
        297.0,
        &angle.primitives,
        &crate::style::table(),
        export_2d::svg::Mode::Export,
    );
    let tagged = |tag: &str| {
        svg.lines()
            .filter(|line| line.starts_with(tag))
            .map(str::to_string)
            .collect::<Vec<_>>()
    };
    let (arcs, heads) = (tagged("<path"), tagged("<polygon"));
    assert_eq!((arcs.len(), heads.len()), (1, 2), "{svg}");
    assert!(arcs[0].contains("fill=\"none\""), "{svg}");
    assert!(
        heads.iter().all(|head| head.contains("fill=\"#000000\"")),
        "{svg}"
    );
}

#[test]
fn an_inch_plate_in_a_millimetre_drawing_is_25_4_per_inch() {
    let projection = fixture("inch-plate-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let width = minted(&projection, 1);
    resolved(&mut store, &width);
    let value = measure(
        &projection,
        &placement,
        &store,
        DimKind::Aligned,
        anchor(&width, AnchorRole::Whole),
        None,
        [0.0, -10.0],
        LengthUnit::Mm,
    );
    assert_eq!(value.status, DimensionStatus::Ok);
    let value = value.value.expect("the width");
    assert!((value / 4.0 - 25.4).abs() <= 1e-9, "got {value}");

    // The same plate written in inches keeps its modelled number.
    let inches = measure(
        &projection,
        &placement,
        &store,
        DimKind::Aligned,
        anchor(&width, AnchorRole::Whole),
        None,
        [0.0, -10.0],
        LengthUnit::Inch,
    );
    close(inches.value, 4.0);
}

#[test]
fn an_aligned_dimension_between_two_non_parallel_lines_names_the_angle() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let horizontal = minted(&projection, 1);
    let vertical = minted(&projection, 3);
    resolved(&mut store, &horizontal);
    resolved(&mut store, &vertical);
    let refused = measure(
        &projection,
        &placement,
        &store,
        DimKind::Aligned,
        anchor(&horizontal, AnchorRole::Whole),
        Some(anchor(&vertical, AnchorRole::Whole)),
        [10.0, 10.0],
        LengthUnit::Mm,
    );
    assert_eq!(refused.status, DimensionStatus::Error);
    let message = refused.message.expect("a warning");
    assert!(message.contains("90.0 degrees"), "{message}");
}

#[test]
fn an_outline_tie_is_ambiguous_never_a_pick() {
    let projection = fixture("revolve-torus-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let torus = face_minted(&projection, 0);
    resolved(&mut store, &torus);
    let refused = measure(
        &projection,
        &placement,
        &store,
        Kind::H,
        anchor(
            &torus,
            AnchorRole::Outline {
                extreme: Extreme::XMin,
            },
        ),
        Some(anchor(
            &torus,
            AnchorRole::Outline {
                extreme: Extreme::XMax,
            },
        )),
        [0.0, -10.0],
        LengthUnit::Mm,
    );
    assert_eq!(refused.status, DimensionStatus::Error);
    assert_eq!(
        refused.message.as_deref(),
        Some("Dimension 1 in Front matches more than one element. Delete it and insert a new one.")
    );
}

#[test]
fn a_missing_answer_is_pending_and_an_unresolved_one_is_red() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let left = minted(&projection, 5);
    let right = minted(&projection, 8);

    // No row for the query and no table: pending, never a guess.
    let pending = measure(
        &projection,
        &placement,
        &ResolutionStore::default(),
        Kind::H,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(pending.status, DimensionStatus::Pending);

    let mut store = ResolutionStore::default();
    store.merge(
        SOURCE,
        GENERATION,
        [
            ResolutionRow {
                query: left.clone(),
                status: ResolutionStatus::Resolved,
                minted: Some(left.clone()),
                instance: None,
                message: None,
            },
            ResolutionRow {
                query: right.clone(),
                status: ResolutionStatus::Unresolved,
                minted: None,
                instance: None,
                message: None,
            },
        ],
    );
    let lost = measure(
        &projection,
        &placement,
        &store,
        Kind::H,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(lost.status, DimensionStatus::Error);
    assert_eq!(
        lost.message.as_deref(),
        Some("Dimension 1 in Front lost its reference. Delete it and insert a new one.")
    );

    let mut store = ResolutionStore::default();
    resolved(&mut store, &left);
    store.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: right.clone(),
            status: ResolutionStatus::Ambiguous,
            minted: None,
            instance: None,
            message: None,
        }],
    );
    let ambiguous = measure(
        &projection,
        &placement,
        &store,
        Kind::H,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(ambiguous.status, DimensionStatus::Error);
    assert_eq!(
        ambiguous.message.as_deref(),
        Some("Dimension 1 in Front matches more than one element. Delete it and insert a new one.")
    );
}

#[test]
fn hidden_edge_annotations_keep_their_value_and_place_by_default() {
    let projection = fixture("box-hole-front");
    let (mut doc, placement) = doc_and_placement(&projection, NamedView::Front);
    assert!(!placement.options.hidden_lines, "the view never chose");
    let hidden_edge = minted(&projection, 1);
    let hidden_circle = minted(&projection, 12);
    doc.features.push(DrawingFeature::Dimension {
        id: "d1".to_string(),
        label: None,
        visible: None,
        dimension: DimensionDef {
            view: Ref::new("v1"),
            kind: DimKind::Linear,
            along: Some([1.0, 0.0, 0.0]),
            rays: None,
            space: None,
            a: anchor(&hidden_edge, AnchorRole::Whole),
            b: None,
            text_at: [0.0, -10.0],
            text: None,
            precision: None,
            tolerance: None,
            last: None,
        },
    });
    doc.features.push(DrawingFeature::CentreMark {
        id: "m1".to_string(),
        label: None,
        visible: None,
        centre_mark: CentreMarkDef {
            view: Ref::new("v1"),
            anchor: anchor(&hidden_circle, AnchorRole::Center),
            last: None,
        },
    });
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &hidden_edge);
    resolved(&mut resolutions, &hidden_circle);
    let mut projections = ProjectionStore::default();
    let requests = projection_requests_with_store(&doc, &projections, &resolutions);
    projections.note_requests(&requests);
    let request = requests
        .iter()
        .find(|request| request.view == "v1")
        .expect("the view requests a projection");
    projections.insert_decoded("v1", &request.key, GENERATION, projection);
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut projections, &resolutions);
    let model = deriver.model();
    assert!(
        model.views[0]
            .geometry
            .primitives
            .iter()
            .all(|primitive| primitive.style().id != crate::style::HIDDEN),
        "the hidden lines are off"
    );
    let dimension = model
        .dimension_reports
        .iter()
        .find(|report| report.id == "d1")
        .expect("the dimension report");
    assert_eq!(dimension.status, "ok", "{:?}", dimension.message);
    close(dimension.value, 40.0);
    let mark = model
        .centre_mark_reports
        .iter()
        .find(|report| report.id == "m1")
        .expect("the centre mark report");
    assert_eq!(mark.status, "ok", "{:?}", mark.message);
    let drawn_picks: Vec<&str> = model.views[0]
        .dimensions
        .primitives
        .iter()
        .filter_map(|primitive| primitive.style().pick.as_deref())
        .collect();
    assert!(drawn_picks.contains(&"d:d1"));
    assert!(drawn_picks.contains(&"m:m1"));
}

#[test]
fn an_undrawn_element_still_measures() {
    // Both depth edges project to points and have no HLR segment at all.
    let projection = fixture("box-front");
    assert!(
        !projection
            .segments
            .iter()
            .any(|segment| segment.source == 0 || segment.source == 4),
        "the fixture no longer has undrawn depth edges"
    );
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let a = minted(&projection, 0);
    let b = minted(&projection, 4);
    resolved(&mut store, &a);
    resolved(&mut store, &b);
    let value = measure(
        &projection,
        &placement,
        &store,
        Kind::V,
        anchor(&a, AnchorRole::Whole),
        Some(anchor(&b, AnchorRole::Whole)),
        [-15.0, 10.0],
        LengthUnit::Mm,
    );
    assert_eq!(value.status, DimensionStatus::Ok);
    close(value.value, 20.0);
}

#[allow(clippy::too_many_arguments)]
fn text_of(
    projection: &Projection,
    placement: &Placement,
    store: &ResolutionStore,
    text: Option<&str>,
    tolerance: Option<Tolerance>,
    precision: Option<u8>,
    unit: LengthUnit,
) -> annotate::Label {
    let def = DimensionDef {
        text: text.map(str::to_string),
        precision,
        tolerance,
        ..def_of(
            Kind::H,
            placement.frame,
            anchor(&minted(projection, 5), AnchorRole::Mid),
            Some(anchor(&minted(projection, 8), AnchorRole::Mid)),
            [5.0, -15.0],
        )
    };
    annotate::dimension(&context(&def, projection, placement, store, unit))
        .label
        .expect("the text is measured")
}

#[test]
fn a_text_override_substitutes_the_measured_value() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    for edge in [5, 8] {
        resolved(&mut store, &minted(&projection, edge));
    }
    let label = text_of(
        &projection,
        &placement,
        &store,
        Some("<> H7"),
        None,
        None,
        LengthUnit::Mm,
    );
    assert_eq!(label.main, "10 H7");
}

#[test]
fn tolerances_format_per_kind_and_the_unit_sets_the_default_precision() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    for edge in [5, 8] {
        resolved(&mut store, &minted(&projection, edge));
    }
    let symmetric = text_of(
        &projection,
        &placement,
        &store,
        None,
        Some(Tolerance::Symmetric { value: 0.1 }),
        None,
        LengthUnit::Mm,
    );
    assert_eq!(symmetric.main, "10");
    assert_eq!(symmetric.suffix.as_deref(), Some("\u{00b1}0.10"));

    let deviation = text_of(
        &projection,
        &placement,
        &store,
        None,
        Some(Tolerance::Deviation {
            upper: 0.1,
            lower: -0.05,
        }),
        None,
        LengthUnit::Mm,
    );
    assert_eq!(deviation.above.as_deref(), Some("+0.10"));
    assert_eq!(deviation.below.as_deref(), Some("-0.05"));

    let limits = text_of(
        &projection,
        &placement,
        &store,
        None,
        Some(Tolerance::Limits {
            upper: 0.1,
            lower: -0.1,
        }),
        None,
        LengthUnit::Mm,
    );
    assert_eq!(limits.above.as_deref(), Some("10.10"));
    assert_eq!(limits.below.as_deref(), Some("9.90"));

    let tenth = text_of(
        &projection,
        &placement,
        &store,
        None,
        None,
        Some(1),
        LengthUnit::Mm,
    );
    assert_eq!(tenth.main, "10.0");

    let inch = text_of(
        &projection,
        &placement,
        &store,
        None,
        None,
        None,
        LengthUnit::Inch,
    );
    // 10 mm in an inch drawing is 0.394 inches at three decimals.
    assert_eq!(inch.main, "0.394");
}

#[test]
fn select_anchors_narrows_edges_circles_and_outlines() {
    let front = fixture("box-front");
    let horizontal = annotate::select_anchors(
        &front,
        crate::frames::ViewFrame::named(NamedView::Front),
        &AnchorPredicate {
            source: Some(AnchorSource::Edge),
            orientation: Some(AxisOrientation::Horizontal),
            longest: Some(true),
            ..Default::default()
        },
    );
    assert!(!horizontal.is_empty());
    // The longest horizontal edges are the two 10 mm bottom edges (front and
    // back); both are Whole anchors.
    assert!(!horizontal.is_empty());
    assert!(horizontal
        .iter()
        .all(|anchor| anchor.role == AnchorRole::Whole));

    let circles = annotate::select_anchors(
        &fixture("box-hole-front"),
        crate::frames::ViewFrame::named(NamedView::Front),
        &AnchorPredicate {
            source: Some(AnchorSource::Circle),
            radius: Some(4.0),
            ..Default::default()
        },
    );
    assert_eq!(circles.len(), 2, "the hole's two circular edges");

    // Arcs are circles for the select predicate: a fillet block has two arcs.
    let arcs = annotate::select_anchors(
        &fixture("fillet-block-front"),
        crate::frames::ViewFrame::named(NamedView::Front),
        &AnchorPredicate {
            source: Some(AnchorSource::Circle),
            radius: Some(3.0),
            ..Default::default()
        },
    );
    assert_eq!(arcs.len(), 2, "the fillet block's two arcs");

    let outline = annotate::select_anchors(
        &fixture("cylinder-front"),
        crate::frames::ViewFrame::named(NamedView::Front),
        &AnchorPredicate {
            source: Some(AnchorSource::Outline),
            extreme: Some(Extreme::XMin),
            ..Default::default()
        },
    );
    assert_eq!(outline.len(), 1);
    assert!(matches!(
        outline[0].role,
        AnchorRole::Outline {
            extreme: Extreme::XMin
        }
    ));
}

#[test]
fn a_click_names_an_end_its_midpoint_or_a_circle_centre() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let left = minted(&projection, 5);
    let pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: left,
        instance: None,
    };
    let (start, end) = edge_ends(&projection, 5);
    let start = placement.model_to_sheet(start);
    let end = placement.model_to_sheet(end);
    let mid = [(start[0] + end[0]) * 0.5, (start[1] + end[1]) * 0.5];
    let hit = annotate::anchor_at(&pick, &placement, &projection, start).expect("an anchor");
    assert!(
        matches!(hit.anchor.role, AnchorRole::Start | AnchorRole::End),
        "{:?}",
        hit.anchor.role
    );
    let hit = annotate::anchor_at(&pick, &placement, &projection, mid).expect("an anchor");
    assert_eq!(hit.anchor.role, AnchorRole::Mid);

    let hole = fixture("box-hole-front");
    let (_doc, hole_placement) = doc_and_placement(&hole, NamedView::Front);
    let circle = minted(&hole, 12);
    let circle_pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: circle,
        instance: None,
    };
    let centre = hole_placement.model_to_sheet(edge_centre(&hole, 12));
    let hit = annotate::anchor_at(&circle_pick, &hole_placement, &hole, centre).expect("an anchor");
    assert_eq!(hit.anchor.role, AnchorRole::Center);
}

#[test]
fn a_whole_line_click_carries_its_sheet_span_and_a_point_role_carries_none() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let left = minted(&projection, 5);
    let pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: left,
        instance: None,
    };
    let (start, end) = edge_ends(&projection, 5);
    let sheet_start = placement.model_to_sheet(start);
    let sheet_end = placement.model_to_sheet(end);
    let mid = [
        (sheet_start[0] + sheet_end[0]) * 0.5,
        (sheet_start[1] + sheet_end[1]) * 0.5,
    ];
    // A quarter along the line is off the two ends and the midpoint, so the
    // pick names the whole edge.
    let along = [
        mid[0] + (sheet_end[0] - sheet_start[0]) * 0.25,
        mid[1] + (sheet_end[1] - sheet_start[1]) * 0.25,
    ];
    let whole = annotate::anchor_at(&pick, &placement, &projection, along).expect("a whole line");
    assert_eq!(whole.anchor.role, AnchorRole::Whole);
    assert_eq!(whole.span, Some([sheet_start, sheet_end]));

    for (label, click, role) in [
        ("start", sheet_start, AnchorRole::Start),
        ("end", sheet_end, AnchorRole::End),
        ("mid", mid, AnchorRole::Mid),
    ] {
        let point =
            annotate::anchor_at(&pick, &placement, &projection, click).expect("a point role");
        assert_eq!(point.anchor.role, role, "{label}");
        assert_eq!(point.span, None, "{label}");
    }
}

#[test]
fn a_slanted_line_whole_anchor_measures_its_x_extent_along_view_x() {
    let mut projection = fixture("box-front");
    let query = minted(&projection, 5);
    // Replace one edge with a slanted front-view segment, 10 across and 5 up.
    projection.edges[5].geom = EdgeGeom::Line {
        start: [0.0, 0.0, 0.0],
        end: [10.0, 5.0, 0.0],
    };
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    resolved(&mut store, &query);
    let horizontal = measure(
        &projection,
        &placement,
        &store,
        Kind::H,
        anchor(&query, AnchorRole::Whole),
        None,
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(horizontal.status, DimensionStatus::Ok);
    close(horizontal.value, 10.0);
}

/// An edge's two projected endpoints, in view 2D.
fn edge_ends(projection: &Projection, edge: usize) -> ([f64; 2], [f64; 2]) {
    use crate::projection::EdgeGeom;
    let frame = crate::frames::ViewFrame::named(NamedView::Front);
    let project = |point: [f64; 3]| {
        [
            point[0] * frame.x[0] + point[1] * frame.x[1] + point[2] * frame.x[2],
            point[0] * frame.y[0] + point[1] * frame.y[1] + point[2] * frame.y[2],
        ]
    };
    match &projection.edges[edge].geom {
        EdgeGeom::Line { start, end } => (project(*start), project(*end)),
        _ => ([0.0, 0.0], [0.0, 0.0]),
    }
}

fn edge_centre(projection: &Projection, edge: usize) -> [f64; 2] {
    use crate::projection::EdgeGeom;
    let frame = crate::frames::ViewFrame::named(NamedView::Front);
    match &projection.edges[edge].geom {
        EdgeGeom::Circle { center, .. } => [
            center[0] * frame.x[0] + center[1] * frame.x[1] + center[2] * frame.x[2],
            center[0] * frame.y[0] + center[1] * frame.y[1] + center[2] * frame.y[2],
        ],
        _ => [0.0, 0.0],
    }
}

#[test]
fn a_pending_generation_is_never_resolved_against_stale_geometry() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let left = minted(&projection, 5);
    let right = minted(&projection, 8);
    resolved(&mut store, &left);
    resolved(&mut store, &right);
    let def = def_of(
        Kind::H,
        placement.frame,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [5.0, -15.0],
    );
    let out = annotate::dimension(&DimensionContext {
        generation: None,
        ..context(&def, &projection, &placement, &store, LengthUnit::Mm)
    });
    assert_eq!(out.status, DimensionStatus::Pending);
    assert_eq!(
        out.primitives.len(),
        1,
        "a pending dimension keeps a pickable mark"
    );
    assert!(matches!(
        &out.primitives[0],
        export_2d::Primitive::Text { text, style, .. }
            if text == "?" && style.pick.as_deref() == Some("d:d1")
    ));
}

#[test]
fn a_curved_outline_click_names_the_side_it_landed_on() {
    let projection = fixture("revolve-torus-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let face = face_minted(&projection, 0);
    // A sheet-space bbox around the view: the render model's outline bbox is
    // already sheet millimetres.
    let pick = PickTarget::Outline {
        view: "v1".to_string(),
        face: face.clone(),
        index: 0,
        bbox: crate::layout::Bbox {
            min: [195.0, 140.0],
            max: [205.0, 160.0],
        },
        extreme: None,
        instance: None,
    };
    let cases = [
        ([195.0, 150.0], Extreme::XMin),
        ([205.0, 150.0], Extreme::XMax),
        ([200.0, 145.0], Extreme::YMin),
        ([200.0, 155.0], Extreme::YMax),
    ];
    for (click, extreme) in cases {
        let hit =
            annotate::anchor_at(&pick, &placement, &projection, click).expect("an outline anchor");
        assert_eq!(
            hit.anchor.role,
            AnchorRole::Outline { extreme },
            "{click:?}"
        );
        assert_eq!(hit.anchor.r#ref, face);
        assert_eq!(hit.span, None);
    }
}

#[test]
fn centre_mark_anchor_at_classifies_circles_cylinders_and_refuses_lines() {
    let hole = fixture("box-hole-front");
    let (_doc, placement) = doc_and_placement(&hole, NamedView::Front);
    let circle = minted(&hole, 12);
    let pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: circle.clone(),
        instance: None,
    };
    let centre = placement.model_to_sheet(edge_centre(&hole, 12));
    let anchor = annotate::centre_mark_anchor_at(&pick, &placement, &hole, centre)
        .expect("a circle takes a centre mark");
    assert_eq!(anchor.role, AnchorRole::Center);
    assert_eq!(anchor.r#ref, circle);

    let cylinder = fixture("cylinder-front");
    let (_doc, placement) = doc_and_placement(&cylinder, NamedView::Front);
    let face = face_minted(&cylinder, 2);
    let outline_pick = PickTarget::Outline {
        view: "v1".to_string(),
        face: face.clone(),
        index: 0,
        bbox: crate::layout::Bbox {
            min: [195.0, 140.0],
            max: [205.0, 160.0],
        },
        extreme: None,
        instance: None,
    };
    let anchor =
        annotate::centre_mark_anchor_at(&outline_pick, &placement, &cylinder, [200.0, 150.0])
            .expect("a cylinder silhouette takes a centre line");
    assert_eq!(anchor.role, AnchorRole::Axis);
    assert_eq!(anchor.r#ref, face);

    let box_front = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&box_front, NamedView::Front);
    let line = minted(&box_front, 5);
    let line_pick = PickTarget::Edge {
        view: "v1".to_string(),
        minted: line,
        instance: None,
    };
    let (start, end) = edge_ends(&box_front, 5);
    let start = placement.model_to_sheet(start);
    let end = placement.model_to_sheet(end);
    let mid = [(start[0] + end[0]) * 0.5, (start[1] + end[1]) * 0.5];
    assert!(
        annotate::centre_mark_anchor_at(&line_pick, &placement, &box_front, mid).is_none(),
        "a line edge is not a centre mark target"
    );
}

#[test]
fn a_pending_and_an_unresolved_anchor_is_red() {
    let projection = fixture("box-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let left = minted(&projection, 5);
    let right = minted(&projection, 8);
    let mut store = ResolutionStore::default();
    // Left has no answer (pending), right is unresolved.
    store.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: right.clone(),
            status: ResolutionStatus::Unresolved,
            minted: None,
            instance: None,
            message: None,
        }],
    );
    let out = measure(
        &projection,
        &placement,
        &store,
        Kind::H,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [5.0, -15.0],
        LengthUnit::Mm,
    );
    assert_eq!(
        out.status,
        DimensionStatus::Error,
        "a failure outranks pending"
    );
    assert_eq!(
        out.message.as_deref(),
        Some("Dimension 1 in Front lost its reference. Delete it and insert a new one.")
    );
}

#[test]
fn anchor_roles_resolve_outline_vertex_and_axis() {
    let front = fixture("box-front");
    let (_doc, front_placement) = doc_and_placement(&front, NamedView::Front);
    let mut store = ResolutionStore::default();
    let vertex = front
        .vertex_query(&front.vertices[0])
        .expect("the vertex is named")
        .to_string();
    resolved(&mut store, &vertex);
    let answer = crate::annotate::anchor::resolve(
        &anchor(&vertex, AnchorRole::Vertex),
        Some(&front),
        front_placement.frame,
        Some(GENERATION),
        SOURCE,
        &store,
        front_placement.scale,
    );
    assert_eq!(answer.state, crate::annotate::anchor::AnchorState::Resolved);
    assert_eq!(
        answer.geometry.expect("a point").class,
        crate::annotate::anchor::AnchorClass::Point
    );

    let cylinder = fixture("cylinder-front");
    let (_doc, placement) = doc_and_placement(&cylinder, NamedView::Front);
    let face = face_minted(&cylinder, 2);
    let mut store = ResolutionStore::default();
    resolved(&mut store, &face);
    let outline = crate::annotate::anchor::resolve(
        &anchor(
            &face,
            AnchorRole::Outline {
                extreme: Extreme::XMin,
            },
        ),
        Some(&cylinder),
        placement.frame,
        Some(GENERATION),
        SOURCE,
        &store,
        placement.scale,
    );
    assert_eq!(
        outline.geometry.expect("an outline").class,
        crate::annotate::anchor::AnchorClass::Outline
    );
    let axis = crate::annotate::anchor::resolve(
        &anchor(&face, AnchorRole::Axis),
        Some(&cylinder),
        placement.frame,
        Some(GENERATION),
        SOURCE,
        &store,
        placement.scale,
    );
    let axis = axis.geometry.expect("an axis");
    assert_eq!(axis.class, crate::annotate::anchor::AnchorClass::Axis);
    assert!(axis.line.is_some());
}

#[test]
fn a_diameter_across_two_faces_is_refused() {
    let projection = fixture("revolve-cone-front");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Front);
    let mut store = ResolutionStore::default();
    let cone = face_minted(&projection, 1);
    let cylinder = face_minted(&projection, 2);
    resolved(&mut store, &cone);
    resolved(&mut store, &cylinder);
    let out = measure(
        &projection,
        &placement,
        &store,
        DimKind::Diameter,
        anchor(
            &cone,
            AnchorRole::Outline {
                extreme: Extreme::XMin,
            },
        ),
        Some(anchor(
            &cylinder,
            AnchorRole::Outline {
                extreme: Extreme::XMax,
            },
        )),
        [0.0, -10.0],
        LengthUnit::Mm,
    );
    assert_eq!(out.status, DimensionStatus::Error);
    assert_eq!(
        out.message.as_deref(),
        Some("diameter across outlines needs two extremes of one cylindrical face")
    );
}

#[test]
fn a_diameter_seen_edge_on_names_itself() {
    let projection = fixture("box-hole-top");
    let (_doc, placement) = doc_and_placement(&projection, NamedView::Top);
    let mut store = ResolutionStore::default();
    let circle = minted(&projection, 12);
    resolved(&mut store, &circle);
    let refused = measure(
        &projection,
        &placement,
        &store,
        DimKind::Diameter,
        anchor(&circle, AnchorRole::Whole),
        None,
        [0.0, 0.0],
        LengthUnit::Mm,
    );
    assert_eq!(refused.status, DimensionStatus::Error);
    assert_eq!(
        refused.message.as_deref(),
        Some("Diameter needs the circle seen face on in this view")
    );
}
