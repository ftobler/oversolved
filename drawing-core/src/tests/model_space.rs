//! Dimension values are model-space quantities: principal views measure in
//! their plane, axonometric views in true 3D, and a dimension's `space`
//! overrides either. The part is the user's wedge block, 30 wide, 21.96 tall
//! at its left end and 10 deep, its top sloping down to the right; the same
//! model-space rows serve every view, as the projection's 3D tables do.

use std::collections::HashMap;

use serde_json::json;

use crate::annotate::{self, DimensionContext, DimensionStatus};
use crate::doc::features::{
    Anchor, AnchorRole, BaseViewDef, DimKind, DimensionDef, DrawingFeature, Extreme, LengthUnit,
    MeasureSpace, NamedView, ProjectedSide, ProjectedViewDef, SourceKind, SourceRef,
    ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::{plan_views, Placement};
use crate::projection::{
    Body, Curve2d, EdgeGeom, EdgeRow, FaceRow, Frame, Projection, Segment, SurfaceFacts, Vec3,
    VertexRow,
};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

use super::{exec_ok, session};

pub(super) const SOURCE: &str = "part-demo";
pub(super) const GENERATION: &str = "g1";
/// The wedge's right end height: the 31.06 slope over 30 drops 8.045.
pub(super) const RIGHT_HEIGHT: f64 = 21.96 - 8.045;
const BORE_ORIGIN: Vec3 = [15.0, 7.0, 0.0];
pub(super) const BORE_RADIUS: f64 = 3.0;
const TILTED_AXIS: Vec3 = [
    0.0,
    std::f64::consts::FRAC_1_SQRT_2,
    std::f64::consts::FRAC_1_SQRT_2,
];

fn vertices() -> Vec<(&'static str, Vec3)> {
    vec![
        ("fbl", [0.0, 0.0, 10.0]),
        ("fbr", [30.0, 0.0, 10.0]),
        ("ftr", [30.0, RIGHT_HEIGHT, 10.0]),
        ("ftl", [0.0, 21.96, 10.0]),
        ("bbl", [0.0, 0.0, 0.0]),
        ("bbr", [30.0, 0.0, 0.0]),
    ]
}

fn point(name: &str) -> Vec3 {
    vertices()
        .into_iter()
        .find(|(id, _)| *id == name)
        .map(|(_, point)| point)
        .expect("a wedge vertex")
}

/// The wedge's model-space tables: named vertices, line edges, a bore circle
/// on the front face (axis Z), a circle on a 45 degree tilted axis, a
/// spline edge and the bore's cylinder face.
pub(super) fn wedge() -> Projection {
    let mut strings = vec!["body".to_string()];
    let mut name = |text: &str| {
        strings.push(text.to_string());
        (strings.len() - 1) as u32
    };
    let vertices: Vec<VertexRow> = vertices()
        .into_iter()
        .map(|(id, point)| VertexRow {
            body: 0,
            query: name(id),
            point,
        })
        .collect();
    let line = |start: &str, end: &str| EdgeGeom::Line {
        start: point(start),
        end: point(end),
    };
    let mut edges: Vec<EdgeRow> = [
        ("bottom", line("fbl", "fbr")),
        ("left", line("fbl", "ftl")),
        ("slope", line("ftl", "ftr")),
        ("depth", line("fbl", "bbl")),
        ("right", line("fbr", "ftr")),
        ("back_bottom", line("bbl", "bbr")),
        (
            "hole",
            EdgeGeom::Circle {
                center: [15.0, 7.0, 10.0],
                radius: BORE_RADIUS,
                axis: [0.0, 0.0, 1.0],
                x_axis: [1.0, 0.0, 0.0],
                angle_start: 0.0,
                angle_end: std::f64::consts::TAU,
            },
        ),
        (
            "tilted",
            EdgeGeom::Circle {
                center: [15.0, 15.0, 5.0],
                radius: 2.0,
                axis: TILTED_AXIS,
                x_axis: [1.0, 0.0, 0.0],
                angle_start: 0.0,
                angle_end: std::f64::consts::TAU,
            },
        ),
        (
            "tilted_arc",
            EdgeGeom::Circle {
                center: [15.0, 15.0, 5.0],
                radius: 2.0,
                axis: TILTED_AXIS,
                x_axis: [1.0, 0.0, 0.0],
                angle_start: 0.0,
                angle_end: std::f64::consts::FRAC_PI_2,
            },
        ),
    ]
    .into_iter()
    .map(|(id, geom)| EdgeRow {
        body: 0,
        query: name(id),
        geom,
    })
    .collect();
    edges.push(EdgeRow {
        body: 0,
        query: name("curve"),
        geom: EdgeGeom::Spline {
            points: vec![[0.0, 0.0, 0.0], [1.0, 2.0, 0.0], [3.0, 0.0, 0.0]],
        },
    });
    let faces = vec![
        FaceRow {
            body: 0,
            query: name("bore"),
            facts: SurfaceFacts::Cylinder {
                origin: BORE_ORIGIN,
                axis: [0.0, 0.0, 1.0],
                radius: BORE_RADIUS,
            },
        },
        FaceRow {
            body: 0,
            query: name("blob"),
            facts: SurfaceFacts::Freeform {
                centroid: [15.0, 30.0, 5.0],
                normal: [0.0, 1.0, 0.0],
            },
        },
    ];
    Projection {
        version: crate::projection::DVP_VERSION,
        unit_to_mm: 1.0,
        frame: Frame {
            origin: [0.0, 0.0, 0.0],
            dir: [0.0, 0.0, -1.0],
            x_dir: [1.0, 0.0, 0.0],
        },
        strings,
        bodies: vec![Body {
            id: 0,
            instance_path: None,
        }],
        edges,
        vertices,
        faces,
        segments: Vec::new(),
        regions: Vec::new(),
        threads: Vec::new(),
        depth_extent: None,
        hlr_ms: 0.0,
    }
}

pub(super) fn base_view(id: &str, orientation: ViewOrientation) -> DrawingFeature {
    DrawingFeature::BaseView {
        id: id.to_string(),
        label: None,
        visible: None,
        base_view: BaseViewDef {
            sheet: Ref::new("s1"),
            source: SourceRef {
                doc_id: SOURCE.to_string(),
                kind: SourceKind::Part,
            },
            orientation,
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
    }
}

/// The placement of view `id` in a drawing holding `features`, every view
/// reading the one wedge projection.
fn placement_in(projection: &Projection, features: Vec<DrawingFeature>, id: &str) -> Placement {
    let mut doc = DrawingDoc::new_default();
    doc.features.extend(features);
    let projections: HashMap<String, &Projection> = doc
        .features
        .iter()
        .filter(|feature| feature.is_view())
        .map(|feature| (feature.id().to_string(), projection))
        .collect();
    plan_views(&doc, &projections)
        .into_iter()
        .find(|placement| placement.id == id)
        .expect("the view is placed")
}

pub(super) fn named(projection: &Projection, named: NamedView) -> Placement {
    placement_in(
        projection,
        vec![base_view("v1", ViewOrientation::Named { named })],
        "v1",
    )
}

/// A diagonal projected view, the front view's isometric from above right.
fn diagonal(projection: &Projection) -> Placement {
    placement_in(
        projection,
        vec![
            base_view(
                "v1",
                ViewOrientation::Named {
                    named: NamedView::Front,
                },
            ),
            DrawingFeature::ProjectedView {
                id: "v2".to_string(),
                label: None,
                visible: None,
                projected_view: ProjectedViewDef {
                    parent: Ref::new("v1"),
                    from: ProjectedSide::AboveRight,
                    offset: None,
                    shift: Some([85.0, 85.0]),
                    hidden_lines: None,
                    tangent_edges: None,
                    _legacy_centre_marks: None,
                },
            },
        ],
        "v2",
    )
}

pub(super) fn store(projection: &Projection) -> ResolutionStore {
    let mut store = ResolutionStore::default();
    store.merge(
        SOURCE,
        GENERATION,
        projection
            .strings
            .iter()
            .skip(1)
            .map(|query| ResolutionRow {
                query: query.clone(),
                status: ResolutionStatus::Resolved,
                minted: Some(query.clone()),
                instance: None,
                message: None,
            })
            .collect::<Vec<_>>(),
    );
    store
}

fn anchor(query: &str, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: query.to_string(),
        role,
        instance: None,
    }
}

pub(super) fn def(kind: DimKind, a: Anchor, b: Option<Anchor>) -> DimensionDef {
    DimensionDef {
        view: Ref::new("v1"),
        kind,
        along: None,
        rays: None,
        space: None,
        a,
        b,
        text_at: [5.0, -15.0],
        text: None,
        precision: None,
        tolerance: None,
        last: None,
    }
}

pub(super) fn measure(
    projection: &Projection,
    placement: &Placement,
    def: &DimensionDef,
) -> annotate::DimensionOut {
    let store = store(projection);
    annotate::dimension(&DimensionContext {
        id: "d1",
        def,
        projection: Some(projection),
        generation: Some(GENERATION),
        source_doc_id: SOURCE,
        resolutions: &store,
        placement,
        cut_depth: None,
        unit: LengthUnit::Mm,
        dimension_label: "Dimension 1".to_string(),
        view_label: "View".to_string(),
        last: None,
    })
}

pub(super) fn value_of(projection: &Projection, placement: &Placement, def: &DimensionDef) -> f64 {
    let out = measure(projection, placement, def);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    out.value.expect("a value")
}

pub(super) fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-9,
        "expected {expected}, got {actual}"
    );
}

fn distance(a: Vec3, b: Vec3) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn vertex(name: &str) -> Anchor {
    anchor(name, AnchorRole::Vertex)
}

pub(super) fn whole(name: &str) -> Anchor {
    anchor(name, AnchorRole::Whole)
}

fn slope_length() -> f64 {
    distance(point("ftl"), point("ftr"))
}

#[test]
fn a_principal_view_ignores_depth_and_an_axonometric_view_reads_true_3d() {
    let projection = wedge();
    let corners = def(DimKind::Aligned, vertex("fbl"), Some(vertex("bbr")));
    // Front: the visible distance between a front and a back corner.
    close(
        value_of(&projection, &named(&projection, NamedView::Front), &corners),
        30.0,
    );
    // Isometric: the true distance through the depth.
    let true_distance = distance(point("fbl"), point("bbr"));
    close(
        value_of(&projection, &named(&projection, NamedView::Iso), &corners),
        true_distance,
    );
}

#[test]
fn only_a_view_square_to_a_model_axis_is_principal() {
    for side in [
        NamedView::Front,
        NamedView::Back,
        NamedView::Top,
        NamedView::Bottom,
        NamedView::Left,
        NamedView::Right,
    ] {
        assert!(ViewFrame::named(side).is_principal(), "{side:?}");
        for from in [
            ProjectedSide::Left,
            ProjectedSide::Right,
            ProjectedSide::Above,
            ProjectedSide::Below,
        ] {
            let projected = ViewFrame::projected(ViewFrame::named(side), from);
            assert!(projected.is_principal(), "{side:?} from {from:?}");
        }
        let diagonal = ViewFrame::projected(ViewFrame::named(side), ProjectedSide::BelowLeft);
        assert!(!diagonal.is_principal(), "{side:?} diagonal");
    }
    assert!(!ViewFrame::named(NamedView::Iso).is_principal());
    let along_axis = ViewFrame::custom([0.0, -1.0, 0.0], [0.0, 0.0, 1.0]).expect("a frame");
    assert!(along_axis.is_principal());
    let oblique = ViewFrame::custom([1.0, 1.0, 0.0], [0.0, 0.0, 1.0]).expect("a frame");
    assert!(!oblique.is_principal());
}

#[test]
fn isometric_edges_read_their_true_lengths_in_both_axonometric_views() {
    let projection = wedge();
    for placement in [named(&projection, NamedView::Iso), diagonal(&projection)] {
        for (edge, length) in [
            ("bottom", 30.0),
            ("left", 21.96),
            ("depth", 10.0),
            ("slope", slope_length()),
        ] {
            let edge_def = def(DimKind::Aligned, whole(edge), None);
            close(value_of(&projection, &placement, &edge_def), length);
        }
        let slope = measure(
            &projection,
            &placement,
            &def(DimKind::Aligned, whole("slope"), None),
        );
        assert_eq!(slope.text.as_deref(), Some("31.06"));
    }
    // The front view reads the same numbers for the edges it shows true size.
    let front = named(&projection, NamedView::Front);
    close(
        value_of(
            &projection,
            &front,
            &def(DimKind::Aligned, whole("bottom"), None),
        ),
        30.0,
    );
    close(
        value_of(
            &projection,
            &front,
            &def(DimKind::Aligned, whole("left"), None),
        ),
        21.96,
    );
    close(
        value_of(
            &projection,
            &front,
            &def(DimKind::Aligned, whole("slope"), None),
        ),
        slope_length(),
    );
}

#[test]
fn space_overrides_the_view_default_both_ways() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    let iso = named(&projection, NamedView::Iso);
    let corners = DimensionDef {
        space: Some(MeasureSpace::Model),
        ..def(DimKind::Aligned, vertex("fbl"), Some(vertex("bbr")))
    };
    close(
        value_of(&projection, &front, &corners),
        distance(point("fbl"), point("bbr")),
    );
    // In the isometric, 2D reads the edge's projected length: 30 times the
    // isometric foreshortening sqrt(2/3).
    let projected = DimensionDef {
        space: Some(MeasureSpace::ViewPlane),
        ..def(DimKind::Aligned, whole("bottom"), None)
    };
    close(
        value_of(&projection, &iso, &projected),
        30.0 * (2.0_f64 / 3.0).sqrt(),
    );
    let cleared = DimensionDef {
        space: None,
        ..projected
    };
    close(value_of(&projection, &iso, &cleared), 30.0);
}

#[test]
fn space_is_written_only_by_the_field_and_cleared_by_null() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": SOURCE, "kind": "part"},
            "orientation": {"named": "iso"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "aligned",
            "a": {"ref": "q1", "role": "whole"}, "text_at": [0, -10]
        }),
    );
    let space = |session: &super::DrawingSession| match session.doc().feature("d1") {
        Some(DrawingFeature::Dimension { dimension, .. }) => dimension.space,
        _ => panic!("the dimension"),
    };
    assert_eq!(space(&session), None, "inserting writes no space");
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "space", "value": "2d"}),
    );
    assert_eq!(space(&session), Some(MeasureSpace::ViewPlane));
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "space", "value": null}),
    );
    assert_eq!(space(&session), None);
    let refused = super::refusal(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "space", "value": "4d"}),
    );
    assert!(refused.contains("\"3d\" or \"2d\""), "{refused}");
}

#[test]
fn linear_reads_the_component_along_its_model_direction() {
    let projection = wedge();
    let along_x = DimensionDef {
        along: Some([1.0, 0.0, 0.0]),
        ..def(DimKind::Linear, vertex("ftl"), Some(vertex("bbr")))
    };
    for placement in [
        named(&projection, NamedView::Front),
        named(&projection, NamedView::Top),
        named(&projection, NamedView::Iso),
        diagonal(&projection),
    ] {
        close(value_of(&projection, &placement, &along_x), 30.0);
    }
    // One line anchor: the component of its own extent.
    let slope_y = DimensionDef {
        along: Some([0.0, 1.0, 0.0]),
        ..def(DimKind::Linear, whole("slope"), None)
    };
    close(
        value_of(&projection, &named(&projection, NamedView::Iso), &slope_y),
        8.045,
    );
}

#[test]
fn linear_along_the_viewing_direction_refuses_with_its_message() {
    let projection = wedge();
    let at_viewer = DimensionDef {
        along: Some([1.0, 1.0, 1.0]),
        ..def(DimKind::Linear, vertex("fbl"), Some(vertex("ftr")))
    };
    let out = measure(&projection, &named(&projection, NamedView::Iso), &at_viewer);
    assert_eq!(out.status, DimensionStatus::Error);
    assert_eq!(
        out.message.as_deref(),
        Some("measures along the viewing direction; it cannot be drawn in this view")
    );
    let depth = DimensionDef {
        along: Some([0.0, 0.0, 1.0]),
        ..at_viewer
    };
    let out = measure(&projection, &named(&projection, NamedView::Front), &depth);
    assert_eq!(out.status, DimensionStatus::Error);
}

/// An angle dimension whose text sits `reach` along the bisector of the two
/// model directions from `vertex`, as the view draws them.
pub(super) fn angle_def(
    placement: &Placement,
    a: &str,
    b: &str,
    vertex: Vec3,
    toward: [Vec3; 2],
) -> DimensionDef {
    let frame = placement.frame;
    let project = |p: Vec3| {
        [
            p[0] * frame.x[0] + p[1] * frame.x[1] + p[2] * frame.x[2],
            p[0] * frame.y[0] + p[1] * frame.y[1] + p[2] * frame.y[2],
        ]
    };
    let v = project(vertex);
    let d1 = project(toward[0]);
    let d2 = project(toward[1]);
    let text = [v[0] + 4.0 * (d1[0] + d2[0]), v[1] + 4.0 * (d1[1] + d2[1])];
    DimensionDef {
        text_at: [text[0] * placement.scale, text[1] * placement.scale],
        ..def(DimKind::Angle, whole(a), Some(whole(b)))
    }
}

#[test]
fn a_right_angled_corner_reads_ninety_in_the_isometric_in_every_sector() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let corner = point("fbl");
    for toward in [
        [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
        [[-1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
        [[-1.0, 0.0, 0.0], [0.0, -1.0, 0.0]],
    ] {
        let angle = angle_def(&iso, "bottom", "left", corner, toward);
        close(value_of(&projection, &iso, &angle), 90.0);
    }
}

#[test]
fn the_wedge_slope_angle_reads_the_same_in_the_front_and_the_isometric() {
    let projection = wedge();
    let corner = point("ftl");
    let down = [0.0, -1.0, 0.0];
    let along_slope = [30.0, RIGHT_HEIGHT - 21.96, 0.0];
    let expected = (8.045_f64 / slope_length()).acos().to_degrees();
    for placement in [
        named(&projection, NamedView::Front),
        named(&projection, NamedView::Iso),
    ] {
        let angle = angle_def(&placement, "left", "slope", corner, [down, along_slope]);
        close(value_of(&projection, &placement, &angle), expected);
        // The neighbouring sector reads the supplement, in 3D as on paper.
        let other = angle_def(
            &placement,
            "slope",
            "left",
            corner,
            [along_slope, [0.0, 1.0, 0.0]],
        );
        close(value_of(&projection, &placement, &other), 180.0 - expected);
    }
}

#[test]
fn an_oblique_circle_refuses_in_a_principal_view_and_measures_in_an_axonometric_one() {
    let projection = wedge();
    let diameter = def(DimKind::Diameter, whole("tilted"), None);
    let front = measure(
        &projection,
        &named(&projection, NamedView::Front),
        &diameter,
    );
    assert_eq!(front.status, DimensionStatus::Error);
    assert_eq!(
        front.message.as_deref(),
        Some("Diameter needs the circle seen face on in this view")
    );
    close(
        value_of(&projection, &named(&projection, NamedView::Iso), &diameter),
        4.0,
    );
    // The front-face hole is an ellipse in the isometric too, still its size.
    let hole = def(DimKind::Radius, whole("hole"), None);
    close(
        value_of(&projection, &named(&projection, NamedView::Iso), &hole),
        3.0,
    );
    // And "3d" reads an oblique circle in a principal view.
    let forced = DimensionDef {
        space: Some(MeasureSpace::Model),
        ..diameter
    };
    close(
        value_of(&projection, &named(&projection, NamedView::Front), &forced),
        4.0,
    );
}

#[test]
fn an_oblique_circle_leader_tip_lies_on_the_projected_ellipse() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let radius = DimensionDef {
        text_at: [40.0, 30.0],
        ..def(DimKind::Radius, whole("hole"), None)
    };
    let out = measure(&projection, &iso, &radius);
    assert_eq!(out.status, DimensionStatus::Ok);
    let tip = out
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            export_2d::Primitive::LwPolyline { points, .. } => points.first().copied(),
            _ => None,
        })
        .expect("the arrowhead");
    // The ellipse is the circle's projection: c + r cos t X' + r sin t Y',
    // with X and Y spanning the hole's plane (axis Z).
    let frame = iso.frame;
    let project = |p: Vec3| {
        [
            p[0] * frame.x[0] + p[1] * frame.x[1] + p[2] * frame.x[2],
            p[0] * frame.y[0] + p[1] * frame.y[1] + p[2] * frame.y[2],
        ]
    };
    let centre = iso.model_to_sheet(project([15.0, 7.0, 10.0]));
    let u = project([BORE_RADIUS * iso.scale, 0.0, 0.0]);
    let v = project([0.0, BORE_RADIUS * iso.scale, 0.0]);
    let d = [tip[0] - centre[0], tip[1] - centre[1]];
    let det = u[0] * v[1] - u[1] * v[0];
    let c = (v[1] * d[0] - v[0] * d[1]) / det;
    let s = (-u[1] * d[0] + u[0] * d[1]) / det;
    close((c * c + s * s).sqrt(), 1.0);
}

#[test]
fn an_oblique_arc_radius_leader_overreaches_the_drawn_arc() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let frame = iso.frame;
    let project = |p: Vec3| {
        [
            p[0] * frame.x[0] + p[1] * frame.x[1] + p[2] * frame.x[2],
            p[0] * frame.y[0] + p[1] * frame.y[1] + p[2] * frame.y[2],
        ]
    };
    let centre3 = [15.0, 15.0, 5.0];
    let x_axis = [1.0, 0.0, 0.0];
    // The tilted circle's own axes, in model space and then in view 2D.
    let y_raw = [
        TILTED_AXIS[1] * x_axis[2] - TILTED_AXIS[2] * x_axis[1],
        TILTED_AXIS[2] * x_axis[0] - TILTED_AXIS[0] * x_axis[2],
        TILTED_AXIS[0] * x_axis[1] - TILTED_AXIS[1] * x_axis[0],
    ];
    let y_len = (y_raw[0] * y_raw[0] + y_raw[1] * y_raw[1] + y_raw[2] * y_raw[2]).sqrt();
    let y_axis = [y_raw[0] / y_len, y_raw[1] / y_len, y_raw[2] / y_len];
    let point_on = |angle: f64| {
        let (sin, cos) = angle.sin_cos();
        project([
            centre3[0] + 2.0 * (cos * x_axis[0] + sin * y_axis[0]),
            centre3[1] + 2.0 * (cos * x_axis[1] + sin * y_axis[1]),
            centre3[2] + 2.0 * (cos * x_axis[2] + sin * y_axis[2]),
        ])
    };
    let centre = project(centre3);
    let angle_of = |point: [f64; 2]| (point[1] - centre[1]).atan2(point[0] - centre[0]);
    let u = project(x_axis);
    let v = project(y_axis);
    let det = u[0] * v[1] - u[1] * v[0];
    let first = point_on(0.0);
    let last = point_on(std::f64::consts::FRAC_PI_2);
    let (from, to) = if det > 0.0 {
        (first, last)
    } else {
        (last, first)
    };
    let start = angle_of(from).rem_euclid(std::f64::consts::TAU);
    let end = angle_of(to).rem_euclid(std::f64::consts::TAU);
    let sweep = (end - start).rem_euclid(std::f64::consts::TAU);
    // The text sits past the arc's end, well outside the projected ellipse;
    // the leader should butt against the end of the arc, not the full
    // ellipse where the text ray meets it.
    let text_angle = start + sweep + 0.3 * (std::f64::consts::TAU - sweep);
    let text = [
        centre[0] + 20.0 * text_angle.cos(),
        centre[1] + 20.0 * text_angle.sin(),
    ];
    let radius = DimensionDef {
        text_at: text,
        ..def(DimKind::Radius, whole("tilted_arc"), None)
    };
    let out = measure(&projection, &iso, &radius);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    let tip = out
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            export_2d::Primitive::LwPolyline { points, .. } => points.first().copied(),
            _ => None,
        })
        .expect("the arrowhead");
    // The leader stays straight toward the text: the tip lies on the line
    // from the projected centre to the text point, not at the arc's end.
    let sheet_centre = iso.model_to_sheet(centre);
    let sheet_text = iso.to_sheet(text);
    let toward = [
        sheet_text[0] - sheet_centre[0],
        sheet_text[1] - sheet_centre[1],
    ];
    let along = [tip[0] - sheet_centre[0], tip[1] - sheet_centre[1]];
    let length = toward[0].hypot(toward[1]);
    assert!(
        (toward[0] * along[1] - toward[1] * along[0]).abs() / length <= 1e-6,
        "the arrow left the text direction: tip {tip:?}"
    );
    // One elliptical extension overreaches the drawn arc from its end, 2 mm
    // of arc clear of it.
    let arc_end = iso.model_to_sheet(point_on(std::f64::consts::FRAC_PI_2));
    let extensions: Vec<_> = out
        .primitives
        .iter()
        .filter_map(|primitive| match primitive {
            export_2d::Primitive::EllipseArc {
                centre,
                a,
                b,
                rotation,
                start_angle,
                end_angle,
                ..
            } => Some((*centre, *a, *b, *rotation, *start_angle, *end_angle)),
            _ => None,
        })
        .collect();
    assert_eq!(extensions.len(), 1, "one extension: {:?}", out.primitives);
    let (c, a, b, rotation, start, end) = extensions[0];
    let point = |t: f64| {
        let (x, y) = (a * t.cos(), b * t.sin());
        [
            c[0] + x * rotation.cos() - y * rotation.sin(),
            c[1] + x * rotation.sin() + y * rotation.cos(),
        ]
    };
    let gap = |p: [f64; 2]| (p[0] - arc_end[0]).hypot(p[1] - arc_end[1]);
    let near = gap(point(start)).min(gap(point(end)));
    assert!(
        (near - crate::style::EXTENSION_GAP_MM).abs() <= 0.1,
        "the extension starts {near} mm from the arc end"
    );
}

#[test]
fn a_cylinder_outline_keeps_its_side_view_value_and_lifts_onto_its_ruling() {
    let mut projection = wedge();
    let right = named(&projection, NamedView::Right);
    let outline = def(
        DimKind::Aligned,
        anchor(
            "bore",
            AnchorRole::Outline {
                extreme: Extreme::YMax,
            },
        ),
        Some(vertex("fbl")),
    );
    // The side view reads the in-plane distance, from the ruling at y = 10.
    close(
        value_of(&projection, &right, &outline),
        (100.0_f64 + 100.0).sqrt(),
    );

    // In the isometric the outline is an HLR piece; give the bore its two
    // projected rulings and resolve the upper one.
    let iso = named(&projection, NamedView::Iso);
    let frame = iso.frame;
    let project = |p: Vec3| {
        [
            p[0] * frame.x[0] + p[1] * frame.x[1] + p[2] * frame.x[2],
            p[0] * frame.y[0] + p[1] * frame.y[1] + p[2] * frame.y[2],
        ]
    };
    let across = {
        let c = [-frame.n[1], frame.n[0], 0.0];
        let length = (c[0] * c[0] + c[1] * c[1]).sqrt();
        [c[0] / length, c[1] / length, 0.0]
    };
    for sign in [-1.0, 1.0] {
        let base = [
            BORE_ORIGIN[0] + sign * BORE_RADIUS * across[0],
            BORE_ORIGIN[1] + sign * BORE_RADIUS * across[1],
            BORE_ORIGIN[2],
        ];
        projection.segments.push(Segment {
            class: 1,
            source_kind: 1,
            source: 0,
            curve: Curve2d::Line {
                p0: project(base),
                p1: project([base[0], base[1], base[2] + 10.0]),
            },
        });
    }
    let answer = crate::annotate::anchor::resolve(
        &anchor(
            "bore",
            AnchorRole::Outline {
                extreme: Extreme::YMax,
            },
        ),
        Some(&projection),
        frame,
        Some(GENERATION),
        SOURCE,
        &store(&projection),
        iso.scale,
    );
    let geometry = answer.geometry.expect("the outline resolves");
    let model = geometry.model;
    assert!(model.has_depth());
    close(project(model.point)[0], geometry.point[0]);
    close(project(model.point)[1], geometry.point[1]);
    let off_axis = [
        model.point[0] - BORE_ORIGIN[0],
        model.point[1] - BORE_ORIGIN[1],
    ];
    close(
        (off_axis[0].powi(2) + off_axis[1].powi(2)).sqrt(),
        BORE_RADIUS,
    );
    // The outline is the bore's ruling, a line along Z: a corner measures to
    // the line, not to one point on it.
    let corner = point("bbl");
    let to_corner = def(
        DimKind::Aligned,
        anchor(
            "bore",
            AnchorRole::Outline {
                extreme: Extreme::YMax,
            },
        ),
        Some(vertex("bbl")),
    );
    close(
        value_of(&projection, &iso, &to_corner),
        (model.point[0] - corner[0]).hypot(model.point[1] - corner[1]),
    );
}

#[test]
fn a_section_cut_point_lifts_onto_its_cut_plane_and_projects_back() {
    use crate::annotate::model::{lift_at, Depth3, Model3};
    let frame = ViewFrame::named(NamedView::Right);
    let mut model = Model3 {
        point: lift_at(frame, [4.0, -2.5], 0.0),
        line: None,
        span: None,
        circle: None,
        depth: Depth3::OnCutPlane,
    };
    model.place_at_depth(frame.n, 12.0);
    assert!(model.has_depth());
    let p = model.point;
    let dot = |a: Vec3, b: Vec3| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    close(dot(p, frame.x), 4.0);
    close(dot(p, frame.y), -2.5);
    close(dot(p, frame.n), 12.0);

    // An outline whose depth the view cannot recover is not moved onto a cut
    // plane: it stays unknown and still refuses a 3D dimension.
    let mut unknown = Model3 {
        point: lift_at(frame, [4.0, -2.5], 0.0),
        line: None,
        span: None,
        circle: None,
        depth: Depth3::Unknown,
    };
    let before = unknown.point;
    unknown.place_at_depth(frame.n, 12.0);
    assert!(!unknown.has_depth());
    assert_eq!(unknown.point, before);
}

#[test]
fn a_section_cut_edge_dimension_uses_the_cut_plane_depth() {
    use std::path::Path;

    use crate::doc::features::{LineOrientation, SectionLine, SectionViewDef, Side};
    use crate::render::{projection_requests_with_store, Deriver, ProjectionStore};

    let fixture = |name: &str| {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join(format!("{name}.dvp"));
        let bytes =
            std::fs::read(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        crate::projection::decode(&bytes).unwrap_or_else(|error| panic!("{name}: {error}"))
    };
    let parent = fixture("box-hole-front");
    let section = fixture("box-hole-section");

    // The cut bottom face at y = 0 is cut into one curve along its x = 20
    // edge; the visible far-left edge sits at x = 0 behind the cut plane.
    let cut_query = section
        .faces
        .iter()
        .find_map(|face| {
            let query = section.face_query(face)?;
            query
                .contains("sk1/bottom@cls_yn:flatface")
                .then(|| query.to_string())
        })
        .expect("the bottom face query");
    let edge_query = section
        .edges
        .iter()
        .find_map(|edge| match &edge.geom {
            EdgeGeom::Line { start, end }
                if *start == [0.0, 0.0, 0.0] && *end == [0.0, 0.0, 10.0] =>
            {
                Some(section.edge_query(edge).expect("an edge query").to_string())
            }
            _ => None,
        })
        .expect("the far-left visible edge");

    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view(
        "v1",
        ViewOrientation::Named {
            named: NamedView::Front,
        },
    ));
    doc.features.push(DrawingFeature::SectionView {
        id: "v2".to_string(),
        label: None,
        visible: None,
        section_view: SectionViewDef {
            parent: Ref::new("v1"),
            line: SectionLine::At {
                orientation: LineOrientation::Vertical,
                position: 0.0,
            },
            from: Side::Right,
            offset: 60.0,
            letter: Some("A".to_string()),
            hidden_lines: None,
            uncut: None,
            ends: None,
            at: None,
            label_offset: None,
            line_labels: None,
            last: None,
        },
    });
    doc.features.push(DrawingFeature::Dimension {
        id: "d1".to_string(),
        label: None,
        visible: None,
        dimension: DimensionDef {
            view: Ref::new("v2"),
            kind: DimKind::Aligned,
            along: None,
            rays: None,
            space: Some(MeasureSpace::Model),
            a: anchor(&cut_query, AnchorRole::SectionEdge(Default::default())),
            b: Some(anchor(&edge_query, AnchorRole::Whole)),
            text_at: [5.0, -15.0],
            text: None,
            precision: None,
            tolerance: None,
            last: None,
        },
    });

    let resolutions = store(&section);
    let mut projections = ProjectionStore::default();
    let requests = projection_requests_with_store(&doc, &projections, &resolutions);
    let parent_request = requests
        .iter()
        .find(|request| request.view == "v1")
        .expect("the parent requests a projection");
    projections.insert_decoded("v1", &parent_request.key, GENERATION, parent);

    let requests = projection_requests_with_store(&doc, &projections, &resolutions);
    let section_request = requests
        .iter()
        .find(|request| request.view == "v2")
        .expect("the section requests a projection");
    let plane = section_request
        .section
        .as_ref()
        .expect("the section carries a cut plane");
    assert_eq!(plane.normal, [1.0, 0.0, 0.0]);
    close(plane.origin[0], 20.0);
    projections.insert_decoded("v2", &section_request.key, GENERATION, section);

    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut projections, &resolutions);
    let report = deriver
        .model()
        .dimension_reports
        .iter()
        .find(|report| report.id == "d1")
        .expect("the dimension report");
    assert_eq!(report.status, "ok", "{:?}", report.message);
    assert_eq!(report.space, "3d");
    assert_eq!(report.space_default, "2d");
    // The cut midpoint is [20, 0, 5] on the cut plane and the far edge's
    // midpoint is [0, 0, 5], so the true 3D distance is the 20 mm cut depth.
    close(report.value.expect("a measured value"), 20.0);
}

#[test]
fn a_spline_or_a_freeform_outline_refuses_instead_of_measuring_in_the_plane() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let spline = measure(
        &projection,
        &iso,
        &def(DimKind::Aligned, whole("curve"), None),
    );
    assert_eq!(spline.status, DimensionStatus::Error);
    assert!(
        spline
            .message
            .as_deref()
            .is_some_and(|message| message.contains("spline")),
        "{:?}",
        spline.message
    );
    // A freeform outline has no closed-form depth: 3D refuses and says so.
    let mut with_outline = projection.clone();
    with_outline.segments.push(Segment {
        class: 1,
        source_kind: 1,
        source: 1,
        curve: Curve2d::Line {
            p0: [0.0, 20.0],
            p1: [10.0, 25.0],
        },
    });
    let outline = def(
        DimKind::Aligned,
        anchor(
            "blob",
            AnchorRole::Outline {
                extreme: Extreme::YMax,
            },
        ),
        Some(vertex("fbl")),
    );
    let out = measure(&with_outline, &iso, &outline);
    assert_eq!(out.status, DimensionStatus::Error);
    assert!(
        out.message
            .as_deref()
            .is_some_and(|message| message.contains("no model depth")),
        "{:?}",
        out.message
    );
}

#[test]
fn a_value_does_not_move_with_the_view_scale_or_position() {
    let projection = wedge();
    for base in [
        named(&projection, NamedView::Front),
        named(&projection, NamedView::Iso),
    ] {
        let corners = def(DimKind::Aligned, vertex("ftl"), Some(vertex("bbr")));
        let before = value_of(&projection, &base, &corners);
        let moved = Placement {
            scale: base.scale * 2.5,
            at: [base.at[0] + 40.0, base.at[1] - 15.0],
            origin_on_sheet: [
                base.origin_on_sheet[0] + 40.0,
                base.origin_on_sheet[1] - 15.0,
            ],
            ..base.clone()
        };
        close(value_of(&projection, &moved, &corners), before);
    }
}

#[test]
fn a_stored_sheet_axis_kind_no_longer_loads() {
    let error = serde_json::from_value::<DimensionDef>(json!({
        "view": "@v1", "kind": "linear_h",
        "a": {"ref": "q1", "role": "whole"}, "text_at": [0, 0]
    }))
    .expect_err("linear_h is gone");
    assert!(error.to_string().contains("linear_h"), "{error}");
}

#[test]
fn add_dimension_resolves_along_and_refuses_a_missing_or_stray_one() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": SOURCE, "kind": "part"},
            "orientation": {"named": "iso"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "linear",
            "along": "view_x", "a": {"ref": "q1", "role": "whole"}, "text_at": [0, -10]
        }),
    );
    let along = |session: &super::DrawingSession| match session.doc().feature("d1") {
        Some(DrawingFeature::Dimension { dimension, .. }) => dimension.along.expect("an along"),
        _ => panic!("the dimension"),
    };
    let iso_x = ViewFrame::named(NamedView::Iso).x;
    for (stored, expected) in along(&session).into_iter().zip(iso_x) {
        close(stored, expected);
    }
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": [0, 0, 2]}),
    );
    assert_eq!(along(&session), [0.0, 0.0, 1.0]);
    exec_ok(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": "y"}),
    );
    assert_eq!(along(&session), [0.0, 1.0, 0.0]);
    let missing = super::refusal(
        &mut session,
        json!({
            "type": "add_dimension", "view": "@v1", "kind": "linear",
            "a": {"ref": "q1", "role": "whole"}, "text_at": [0, -10]
        }),
    );
    assert!(missing.contains("needs `along`"), "{missing}");
    let stray = super::refusal(
        &mut session,
        json!({
            "type": "add_dimension", "view": "@v1", "kind": "aligned", "along": "x",
            "a": {"ref": "q1", "role": "whole"}, "text_at": [0, -10]
        }),
    );
    assert!(stray.contains("only a linear dimension"), "{stray}");
    let zero = super::refusal(
        &mut session,
        json!({"type": "set_dimension_field", "target": "@d1", "field": "along", "value": [0, 0, 0]}),
    );
    assert!(zero.contains("finite nonzero"), "{zero}");
}

#[test]
fn an_axonometric_linear_dimension_extends_along_a_projected_model_axis() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    // Along X between two bottom corners; the text sits off toward model -Y,
    // so the extension lines run along projected Y, not sheet-perpendicular.
    let frame = iso.frame;
    let project = |p: Vec3| {
        [
            p[0] * frame.x[0] + p[1] * frame.x[1] + p[2] * frame.x[2],
            p[0] * frame.y[0] + p[1] * frame.y[1] + p[2] * frame.y[2],
        ]
    };
    let text = project([15.0, -8.0, 10.0]);
    let linear = DimensionDef {
        along: Some([1.0, 0.0, 0.0]),
        text_at: [text[0] * iso.scale, text[1] * iso.scale],
        ..def(DimKind::Linear, vertex("fbl"), Some(vertex("fbr")))
    };
    let out = measure(&projection, &iso, &linear);
    assert_eq!(out.status, DimensionStatus::Ok);
    close(out.value.expect("a value"), 30.0);
    let y_axis = project([0.0, 1.0, 0.0]);
    let start = iso.model_to_sheet(project(point("fbl")));
    let extension = out
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            export_2d::Primitive::Line { a, b, .. }
                if ((a[0] - start[0]) * y_axis[1] - (a[1] - start[1]) * y_axis[0]).abs() < 1e-6
                    && (a[0] - start[0]).hypot(a[1] - start[1]) > 1e-6 =>
            {
                Some([b[0] - a[0], b[1] - a[1]])
            }
            _ => None,
        })
        .expect("an extension line from the first corner along projected Y");
    let cross = extension[0] * y_axis[1] - extension[1] * y_axis[0];
    assert!(
        cross.abs() < 1e-6,
        "the extension runs along projected Y: {extension:?}"
    );
}

/// The kind the dimension tool would insert with the text at `model` (a model
/// point, projected into the view).
pub(super) fn inferred_at(
    projection: &Projection,
    placement: &Placement,
    a: &Anchor,
    b: Option<&Anchor>,
    model: Vec3,
) -> annotate::InferredKind {
    let frame = placement.frame;
    let local = [
        model[0] * frame.x[0] + model[1] * frame.x[1] + model[2] * frame.x[2],
        model[0] * frame.y[0] + model[1] * frame.y[1] + model[2] * frame.y[2],
    ];
    annotate::infer_kind(
        projection,
        placement,
        Some(GENERATION),
        SOURCE,
        &store(projection),
        a,
        b,
        placement.model_to_sheet(local),
    )
    .expect("the anchors resolve")
}

#[test]
fn a_principal_placement_takes_the_sketcher_box_rule() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    let a = vertex("fbl");
    let b = vertex("ftr");
    // Straight below the pair's box: linear along sheet x, model X in the front.
    let below = inferred_at(&projection, &front, &a, Some(&b), [15.0, -20.0, 10.0]);
    assert_eq!(below.kind, DimKind::Linear);
    assert_eq!(below.along, Some(front.frame.x));
    // Straight beside it: linear along sheet y.
    let beside = inferred_at(&projection, &front, &a, Some(&b), [60.0, 7.0, 10.0]);
    assert_eq!(beside.kind, DimKind::Linear);
    assert_eq!(beside.along, Some(front.frame.y));
    // A diagonal corner and the box's inside: the direct distance.
    for corner in [[60.0, 40.0, 10.0], [-20.0, -20.0, 10.0], [15.0, 7.0, 10.0]] {
        let direct = inferred_at(&projection, &front, &a, Some(&b), corner);
        assert_eq!(direct.kind, DimKind::Aligned, "{corner:?}");
        assert_eq!(direct.along, None);
    }
}

#[test]
fn an_axonometric_placement_scores_projected_model_axes_and_aligned() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let frame = iso.frame;
    let a = vertex("fbl");
    let b = vertex("ftr");
    let middle = [15.0, 6.9575, 10.0];
    let text_at = |offset: [f64; 2]| -> Vec3 {
        [
            middle[0] + offset[0] * frame.x[0] + offset[1] * frame.y[0],
            middle[1] + offset[0] * frame.x[1] + offset[1] * frame.y[1],
            middle[2] + offset[0] * frame.x[2] + offset[1] * frame.y[2],
        ]
    };
    let projected = |separation: Vec3| -> [f64; 2] {
        [
            separation[0] * frame.x[0] + separation[1] * frame.x[1] + separation[2] * frame.x[2],
            separation[0] * frame.y[0] + separation[1] * frame.y[1] + separation[2] * frame.y[2],
        ]
    };
    let perpendicular = |direction: [f64; 2]| -> [f64; 2] {
        let length = direction[0].hypot(direction[1]);
        [-direction[1] / length, direction[0] / length]
    };
    let scale = |direction: [f64; 2], length: f64| -> [f64; 2] {
        [direction[0] * length, direction[1] * length]
    };
    let separation = [
        point("ftr")[0] - point("fbl")[0],
        point("ftr")[1] - point("fbl")[1],
        point("ftr")[2] - point("fbl")[2],
    ];
    // Across the pair itself: aligned reads the true 3D distance.
    let across_pair = perpendicular(projected(separation));
    let aligned = inferred_at(
        &projection,
        &iso,
        &a,
        Some(&b),
        text_at(scale(across_pair, 20.0)),
    );
    assert_eq!(aligned.kind, DimKind::Aligned);
    // Across the projection of model X: linear along X.
    let across_x = perpendicular(projected([1.0, 0.0, 0.0]));
    let along_x = inferred_at(
        &projection,
        &iso,
        &a,
        Some(&b),
        text_at(scale(across_x, 20.0)),
    );
    assert_eq!(along_x.kind, DimKind::Linear);
    assert_eq!(along_x.along, Some([1.0, 0.0, 0.0]));
    // Across the projection of model Y: linear along Y.
    let across_y = perpendicular(projected([0.0, 1.0, 0.0]));
    let along_y = inferred_at(
        &projection,
        &iso,
        &a,
        Some(&b),
        text_at(scale(across_y, 20.0)),
    );
    assert_eq!(along_y.kind, DimKind::Linear);
    assert_eq!(along_y.along, Some([0.0, 1.0, 0.0]));
    // A single edge along one model axis reads its own length, aligned, even
    // when the text sits across its projection.
    let edge = inferred_at(
        &projection,
        &iso,
        &whole("bottom"),
        None,
        text_at(scale(perpendicular(projected([1.0, 0.0, 0.0])), 20.0)),
    );
    assert_eq!(edge.kind, DimKind::Aligned);
    // A sloped edge offers its X and Y components; text across projected X
    // selects X.
    let slope = inferred_at(&projection, &iso, &whole("slope"), None, [15.0, 40.0, 10.0]);
    assert_eq!(slope.kind, DimKind::Linear);
    assert_eq!(slope.along, Some([1.0, 0.0, 0.0]));
}

#[test]
fn an_unresolved_anchor_leaves_the_placement_to_the_host() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let answer = annotate::infer_kind(
        &projection,
        &iso,
        Some(GENERATION),
        SOURCE,
        &store(&projection),
        &vertex("fbl"),
        Some(&vertex("not-in-this-build")),
        [0.0, 0.0],
    );
    assert_eq!(answer, None);
}
