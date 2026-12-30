//! Drawn outlines as dimension elements: a straight silhouette is a line named
//! by the ruling it lies on, a sphere's is its circle. Every click goes through
//! a rendered pick, so pick and resolve are tested against each other.

use crate::annotate::{
    self, AnchorAt, AnchorGeometry, AnchorPredicate, AnchorSource, DimensionContext,
    DimensionStatus,
};
use crate::doc::features::{
    Anchor, AnchorRole, DetailViewDef, DimKind, DrawingFeature, Extreme, LengthUnit, MeasureSpace,
    NamedView, Ratio, ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::{
    Body, Curve2d, EdgeGeom, EdgeRow, FaceRow, Projection, Segment, SurfaceFacts,
};
use crate::render::{projection_requests_with_store, Deriver, PickTarget, ProjectionStore};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

use super::model_space::{
    base_view, def, measure, named, store, value_of, wedge, GENERATION, SOURCE,
};

const VISIBLE_OUTLINE: u8 = 17;
const HIDDEN_OUTLINE: u8 = 16;

/// A projection holding only `faces` and their outline segments, each naming
/// its face by index.
fn part(faces: &[(&str, SurfaceFacts)], segments: &[(u32, u8, Curve2d)]) -> Projection {
    let mut projection = wedge();
    projection.strings.truncate(1);
    projection.edges.clear();
    projection.vertices.clear();
    projection.faces.clear();
    for (name, facts) in faces {
        projection.strings.push(name.to_string());
        projection.faces.push(FaceRow {
            body: 0,
            query: projection.strings.len() as u32 - 1,
            facts: facts.clone(),
        });
    }
    projection.segments = segments
        .iter()
        .map(|(source, class, curve)| Segment {
            class: *class,
            source_kind: 1,
            source: *source,
            curve: curve.clone(),
        })
        .collect();
    projection
}

fn cylinder(origin: [f64; 3], axis: [f64; 3], radius: f64) -> SurfaceFacts {
    SurfaceFacts::Cylinder {
        origin,
        axis,
        radius,
    }
}

fn line(p0: [f64; 2], p1: [f64; 2]) -> Curve2d {
    Curve2d::Line { p0, p1 }
}

fn outline(face: &str, extreme: Extreme) -> Anchor {
    Anchor {
        r#ref: face.to_string(),
        role: AnchorRole::Outline { extreme },
        instance: None,
    }
}

/// The drawing of `projection` seen from the front, with a detail of it.
fn rendered(projection: &Projection) -> Deriver {
    rendered_with_hidden_lines(projection, None)
}

fn rendered_with_hidden_lines(projection: &Projection, hidden_lines: Option<bool>) -> Deriver {
    let mut doc = DrawingDoc::new_default();
    let mut view = base_view(
        "v1",
        ViewOrientation::Named {
            named: NamedView::Front,
        },
    );
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.hidden_lines = hidden_lines;
    }
    doc.features.push(view);
    doc.features.push(DrawingFeature::DetailView {
        id: "v2".to_string(),
        label: None,
        visible: None,
        detail_view: DetailViewDef {
            parent: Ref::new("v1"),
            center: [0.0, 0.0],
            radius: 500.0,
            scale: Ratio(2, 1),
            sheet: Ref::new("s1"),
            at: [300.0, 80.0],
            label_offset: None,
            circle_label: None,
            letter: None,
        },
    });
    let resolutions = store(projection);
    let mut projections = ProjectionStore::default();
    let key = projection_requests_with_store(&doc, &projections, &resolutions)
        .iter()
        .find(|request| request.view == "v1")
        .expect("the view requests a projection")
        .key
        .clone();
    projections.insert_decoded("v1", &key, GENERATION, projection.clone());
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut projections, &resolutions);
    deriver
}

fn placement_of(deriver: &Deriver, view: &str) -> Placement {
    deriver
        .model()
        .views
        .iter()
        .find(|candidate| candidate.id == view)
        .expect("the view is derived")
        .placement
        .clone()
}

/// Click the outline piece number `piece` (in segment order) of `view` at the
/// model view point `at`.
fn click_in(
    deriver: &Deriver,
    projection: &Projection,
    view: &str,
    piece: u32,
    at: [f64; 2],
) -> AnchorAt {
    let placement = placement_of(deriver, view);
    let target = deriver
        .model()
        .picks
        .values()
        .find(|target| {
            matches!(target, PickTarget::Outline { view: target_view, index, .. }
                if target_view == view && *index == piece)
        })
        .expect("the piece is drawn");
    annotate::anchor_at(target, &placement, projection, placement.model_to_sheet(at))
        .expect("an outline anchor")
}

fn click(projection: &Projection, piece: u32, at: [f64; 2]) -> AnchorAt {
    click_in(&rendered(projection), projection, "v1", piece, at)
}

/// What a stored anchor answers later, without the click.
fn resolved(projection: &Projection, anchor: &Anchor) -> AnchorGeometry {
    let placement = named(projection, NamedView::Front);
    annotate::anchor::resolve(
        anchor,
        Some(projection),
        placement.frame,
        Some(GENERATION),
        SOURCE,
        &store(projection),
        placement.scale,
    )
    .geometry
    .expect("the anchor resolves")
}

fn close(got: f64, want: f64) {
    assert!((got - want).abs() <= 1e-9, "got {got}, want {want}");
}

fn close2(got: [f64; 2], want: [f64; 2]) {
    assert!(
        (got[0] - want[0]).hypot(got[1] - want[1]) <= 1e-9,
        "got {got:?}, want {want:?}"
    );
}

/// Whether `span` runs between the two ends, in either direction.
fn spans(span: Option<[[f64; 2]; 2]>, ends: [[f64; 2]; 2]) {
    let [mut a, mut b] = span.expect("a straight outline has a span");
    let reach = |p: [f64; 2]| (p[0] - ends[0][0]).hypot(p[1] - ends[0][1]);
    if reach(a) > reach(b) {
        std::mem::swap(&mut a, &mut b);
    }
    close2(a, ends[0]);
    close2(b, ends[1]);
}

/// A half cylinder of radius 10 whose only silhouette stands `side` of its
/// axis, 20 long.
fn rounded_end(side: [f64; 2]) -> (Projection, [[f64; 2]; 2]) {
    let along = [side[1].abs(), side[0].abs()];
    let base = [side[0] * 30.0, side[1] * 30.0];
    let ends = [base, [base[0] + along[0] * 20.0, base[1] + along[1] * 20.0]];
    let projection = part(
        &[(
            "?end",
            cylinder(
                [side[0] * 20.0, side[1] * 20.0, 0.0],
                [along[0], along[1], 0.0],
                10.0,
            ),
        )],
        &[(0, VISIBLE_OUTLINE, line(ends[0], ends[1]))],
    );
    (projection, ends)
}

#[test]
fn a_rounded_end_names_the_side_its_only_outline_is_on() {
    for (side, extreme, text) in [
        ([1.0, 0.0], Extreme::XMax, "x_max"),
        ([-1.0, 0.0], Extreme::XMin, "x_min"),
        ([0.0, 1.0], Extreme::YMax, "y_max"),
        ([0.0, -1.0], Extreme::YMin, "y_min"),
    ] {
        let (projection, ends) = rounded_end(side);
        let deriver = rendered(&projection);
        // The detail copies the parent's picks and must name the same side.
        for view in ["v1", "v2"] {
            let hit = click_in(&deriver, &projection, view, 0, ends[0]);
            assert_eq!(hit.anchor, outline("?end", extreme), "{view}");
            let geometry = resolved(&projection, &hit.anchor);
            spans(geometry.span, ends);
            close2(
                geometry.point,
                [
                    (ends[0][0] + ends[1][0]) * 0.5,
                    (ends[0][1] + ends[1][1]) * 0.5,
                ],
            );
            let placement = placement_of(&deriver, view);
            spans(hit.span, ends.map(|end| placement.model_to_sheet(end)));
            let info = deriver
                .model()
                .pick_info(&format!("o:{view}:?end:0"))
                .expect("a known pick");
            assert_eq!(info["extreme"], text, "{view}");
        }
    }
}

/// A full cylinder of radius 5 and length 40 leaning 30 degrees on the sheet,
/// with its two drawn rulings.
fn leaning() -> (Projection, [[[f64; 2]; 2]; 2]) {
    let (sin, cos) = 30.0_f64.to_radians().sin_cos();
    let rulings = [1.0, -1.0].map(|side| {
        let base = [-sin * 5.0 * side, cos * 5.0 * side];
        [base, [base[0] + cos * 40.0, base[1] + sin * 40.0]]
    });
    let projection = part(
        &[("?pin", cylinder([0.0, 0.0, 0.0], [cos, sin, 0.0], 5.0))],
        &[
            (0, VISIBLE_OUTLINE, line(rulings[0][0], rulings[0][1])),
            (0, VISIBLE_OUTLINE, line(rulings[1][0], rulings[1][1])),
        ],
    );
    (projection, rulings)
}

#[test]
fn a_leaning_cylinder_resolves_to_the_ruling_that_was_clicked() {
    let (projection, rulings) = leaning();
    for (piece, ruling) in rulings.into_iter().enumerate() {
        let hits = ruling.map(|end| click(&projection, piece as u32, end).anchor);
        assert_eq!(hits[0], hits[1], "either end names the same element");
        spans(resolved(&projection, &hits[0]).span, ruling);
    }
    // Every extreme names a ruling of a leaning cylinder, not only the pair a
    // click chooses.
    spans(
        resolved(&projection, &outline("?pin", Extreme::XMin)).span,
        rulings[0],
    );
    spans(
        resolved(&projection, &outline("?pin", Extreme::XMax)).span,
        rulings[1],
    );
}

#[test]
fn the_two_rulings_of_a_leaning_cylinder_are_one_diameter_apart() {
    let (projection, _) = leaning();
    let placement = named(&projection, NamedView::Front);
    for space in [MeasureSpace::ViewPlane, MeasureSpace::Model] {
        let mut across = def(
            DimKind::Diameter,
            outline("?pin", Extreme::YMin),
            Some(outline("?pin", Extreme::YMax)),
        );
        across.space = Some(space);
        let out = measure(&projection, &placement, &across);
        assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
        close(out.value.expect("a value"), 10.0);
        assert_eq!(out.text.as_deref(), Some("\u{00d8}10"));
    }
}

#[test]
fn a_cylinder_leaning_out_of_the_view_measures_its_true_length_in_3d() {
    // 45 degrees toward the viewer, 20 long: it draws 20 / sqrt(2) tall. The
    // axis sign is the kernel's choice and must not swap the sides.
    let half = std::f64::consts::FRAC_1_SQRT_2;
    for sign in [1.0, -1.0] {
        let axis = [0.0, half * sign, half * sign];
        let projection = part(
            &[("?tilt", cylinder([0.0, 0.0, 0.0], axis, 5.0))],
            &[
                (0, VISIBLE_OUTLINE, line([5.0, 0.0], [5.0, 20.0 * half])),
                (0, VISIBLE_OUTLINE, line([-5.0, 0.0], [-5.0, 20.0 * half])),
            ],
        );
        let right = click(&projection, 0, [5.0, 1.0]).anchor;
        assert_eq!(right, outline("?tilt", Extreme::XMax));
        let left = click(&projection, 1, [-5.0, 1.0]).anchor;
        assert_eq!(left, outline("?tilt", Extreme::XMin));
        let placement = named(&projection, NamedView::Front);
        let mut length = def(DimKind::Aligned, right, None);
        close(value_of(&projection, &placement, &length), 20.0 * half);
        length.space = Some(MeasureSpace::Model);
        close(value_of(&projection, &placement, &length), 20.0);
    }
}

#[test]
fn a_diameter_reads_the_axis_of_the_instance_it_names() {
    // One part placed twice, upright and lying down: both faces carry the same
    // query.
    let mut projection = part(
        &[
            ("?pin", cylinder([0.0, 0.0, 0.0], [0.0, 1.0, 0.0], 5.0)),
            ("?pin", cylinder([50.0, 0.0, 0.0], [1.0, 0.0, 0.0], 5.0)),
        ],
        &[
            (0, VISIBLE_OUTLINE, line([5.0, 0.0], [5.0, 20.0])),
            (0, VISIBLE_OUTLINE, line([-5.0, 0.0], [-5.0, 20.0])),
            (1, VISIBLE_OUTLINE, line([50.0, 5.0], [70.0, 5.0])),
            (1, VISIBLE_OUTLINE, line([50.0, -5.0], [70.0, -5.0])),
        ],
    );
    projection.strings.extend(["one".into(), "two".into()]);
    let paths = projection.strings.len() as u32 - 2;
    projection.bodies = vec![
        Body {
            id: 0,
            instance_path: Some(paths),
        },
        Body {
            id: 0,
            instance_path: Some(paths + 1),
        },
    ];
    projection.faces[1].body = 1;
    let on = |instance: &str, extreme: Extreme| Anchor {
        instance: Some(instance.to_string()),
        ..outline("?pin", extreme)
    };
    let mut resolutions = ResolutionStore::default();
    resolutions.merge(
        SOURCE,
        GENERATION,
        ["one", "two"].map(|instance| ResolutionRow {
            query: "?pin".to_string(),
            status: ResolutionStatus::Resolved,
            minted: Some("?pin".to_string()),
            instance: Some(instance.to_string()),
            message: None,
        }),
    );
    let placement = named(&projection, NamedView::Front);
    let measured = |a: Anchor, b: Anchor| {
        annotate::dimension(&DimensionContext {
            id: "d1",
            def: &def(DimKind::Diameter, a, Some(b)),
            projection: Some(&projection),
            generation: Some(GENERATION),
            source_doc_id: SOURCE,
            resolutions: &resolutions,
            placement: &placement,
            cut_depth: None,
            unit: LengthUnit::Mm,
            dimension_label: "Dimension 1".to_string(),
            view_label: "View".to_string(),
            last: None,
        })
    };
    let lying = measured(on("two", Extreme::YMin), on("two", Extreme::YMax));
    assert_eq!(lying.status, DimensionStatus::Ok, "{:?}", lying.message);
    close(lying.value.expect("a value"), 10.0);
    let across = measured(on("one", Extreme::XMin), on("two", Extreme::YMax));
    assert_eq!(across.status, DimensionStatus::Error);
}

#[test]
fn outlines_of_two_mated_parts_stay_parallel_through_pose_noise() {
    let noise = 1e-8;
    let projection = part(
        &[
            ("?a", cylinder([0.0, 0.0, 0.0], [0.0, 1.0, 0.0], 5.0)),
            ("?b", cylinder([40.0, 0.0, 0.0], [noise, 1.0, 0.0], 5.0)),
        ],
        &[
            (0, VISIBLE_OUTLINE, line([-5.0, 0.0], [-5.0, 30.0])),
            (1, VISIBLE_OUTLINE, line([45.0, 0.0], [45.0, 30.0])),
        ],
    );
    let apart = def(
        DimKind::Aligned,
        outline("?a", Extreme::XMin),
        Some(outline("?b", Extreme::XMax)),
    );
    let placement = named(&projection, NamedView::Front);
    let value = value_of(&projection, &placement, &apart);
    assert!((value - 50.0).abs() <= 1e-6, "got {value}");
}

#[test]
fn an_outline_spans_every_piece_of_its_ruling() {
    // One ruling in three pieces with a gap, visible and hidden, and the other
    // ruling shorter.
    let projection = part(
        &[("?wall", cylinder([0.0, 0.0, 0.0], [0.0, 1.0, 0.0], 5.0))],
        &[
            (0, VISIBLE_OUTLINE, line([5.0, 4.0], [5.0, 0.0])),
            (0, HIDDEN_OUTLINE, line([5.0, 4.0], [5.0, 9.0])),
            (0, VISIBLE_OUTLINE, line([5.0, 15.0], [5.0, 12.0])),
            (0, VISIBLE_OUTLINE, line([-5.0, 2.0], [-5.0, 7.0])),
        ],
    );
    let derived = rendered_with_hidden_lines(&projection, Some(true));
    for (piece, at) in [(0, [5.0, 1.0]), (2, [5.0, 14.0])] {
        let hit = click_in(&derived, &projection, "v1", piece, at);
        assert_eq!(hit.anchor, outline("?wall", Extreme::XMax));
        let geometry = hit.geometry.expect("the ruling");
        spans(geometry.span, [[5.0, 0.0], [5.0, 15.0]]);
        close2(geometry.point, [5.0, 7.5]);
    }
    spans(
        resolved(&projection, &outline("?wall", Extreme::XMin)).span,
        [[-5.0, 2.0], [-5.0, 7.0]],
    );
}

#[test]
fn an_outline_with_no_drawn_piece_keeps_its_analytic_point() {
    // HLR drops a hidden silhouette that falls on a seam.
    let projection = part(
        &[("?bore", cylinder([0.0, 0.0, 0.0], [0.0, 1.0, 0.0], 5.0))],
        &[(0, HIDDEN_OUTLINE, line([-5.0, 0.0], [-5.0, 9.0]))],
    );
    let geometry = resolved(&projection, &outline("?bore", Extreme::XMax));
    close2(geometry.point, [5.0, 0.0]);
    assert_eq!(geometry.span, None);
    assert!(geometry.line.is_none());
}

#[test]
fn one_outline_measures_its_length_and_two_their_distance() {
    let projection = part(
        &[
            ("?low", cylinder([0.0, 0.0, 3.0], [0.0, 1.0, 0.0], 5.0)),
            (
                "?high",
                cylinder([40.0, 100.0, -7.0], [0.0, -1.0, 0.0], 8.0),
            ),
        ],
        &[
            (0, VISIBLE_OUTLINE, line([-5.0, 0.0], [-5.0, 12.0])),
            (0, VISIBLE_OUTLINE, line([5.0, 0.0], [5.0, 12.0])),
            (1, VISIBLE_OUTLINE, line([32.0, 70.0], [32.0, 100.0])),
            (1, VISIBLE_OUTLINE, line([48.0, 70.0], [48.0, 100.0])),
        ],
    );
    let placement = named(&projection, NamedView::Front);
    let low = outline("?low", Extreme::XMin);
    let length = def(DimKind::Aligned, low.clone(), None);
    close(value_of(&projection, &placement, &length), 12.0);
    let apart = def(DimKind::Aligned, low, Some(outline("?high", Extreme::XMax)));
    close(value_of(&projection, &placement, &apart), 53.0);
}

#[test]
fn a_cone_outline_is_its_drawn_line_and_keeps_its_reference_diameter() {
    let projection = part(
        &[(
            "?taper",
            SurfaceFacts::Cone {
                origin: [0.0, 0.0, 0.0],
                axis: [0.0, 1.0, 0.0],
                radius: 6.0,
                semi_angle: 0.5_f64.atan(),
            },
        )],
        &[
            (0, VISIBLE_OUTLINE, line([6.0, 0.0], [2.0, 8.0])),
            (0, VISIBLE_OUTLINE, line([-2.0, 8.0], [-6.0, 0.0])),
        ],
    );
    let right = click(&projection, 0, [2.0, 8.0]).anchor;
    assert_eq!(right, outline("?taper", Extreme::XMax));
    spans(resolved(&projection, &right).span, [[6.0, 0.0], [2.0, 8.0]]);
    let left = outline("?taper", Extreme::XMin);
    let placement = named(&projection, NamedView::Front);
    let slant = def(DimKind::Aligned, right.clone(), None);
    close(value_of(&projection, &placement, &slant), 80.0_f64.sqrt());
    let across = def(DimKind::Diameter, right.clone(), Some(left.clone()));
    close(value_of(&projection, &placement, &across), 12.0);
    let taper = def(DimKind::Angle, right, Some(left));
    let out = measure(&projection, &placement, &taper);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
}

#[test]
fn a_cone_leaning_out_of_the_view_keeps_its_reference_diameter() {
    // Its two sides are drawn over different heights, which must not leak into
    // the value.
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let mut projection = part(
        &[(
            "?taper",
            SurfaceFacts::Cone {
                origin: [0.0, 0.0, 0.0],
                axis: [0.0, half, half],
                radius: 6.0,
                semi_angle: 0.2,
            },
        )],
        &[
            (0, VISIBLE_OUTLINE, line([5.8, 0.4], [3.0, 8.0])),
            (0, VISIBLE_OUTLINE, line([-5.8, 0.4], [-5.0, 2.6])),
        ],
    );
    let across = def(
        DimKind::Diameter,
        outline("?taper", Extreme::XMin),
        Some(outline("?taper", Extreme::XMax)),
    );
    let placement = named(&projection, NamedView::Front);
    close(value_of(&projection, &placement, &across), 12.0);

    // The reference circle is off a leaning cone's drawn side, so a parallel
    // edge measures to the side itself: 10 across from it here.
    let along = [3.0 - 5.8, 8.0 - 0.4];
    let length = f64::hypot(along[0], along[1]);
    let offset = [10.0 * along[1] / length, -10.0 * along[0] / length];
    projection.strings.push("?edge".to_string());
    projection.edges.push(EdgeRow {
        body: 0,
        query: projection.strings.len() as u32 - 1,
        geom: EdgeGeom::Line {
            start: [5.8 + offset[0], 0.4 + offset[1], 0.0],
            end: [3.0 + offset[0], 8.0 + offset[1], 0.0],
        },
    });
    let edge = Anchor {
        r#ref: "?edge".to_string(),
        role: AnchorRole::Whole,
        instance: None,
    };
    let gap = def(
        DimKind::Aligned,
        outline("?taper", Extreme::XMax),
        Some(edge),
    );
    close(value_of(&projection, &placement, &gap), 10.0);
}

#[test]
fn a_sphere_outline_is_its_circle_wherever_it_is_clicked() {
    let half = |from: f64| Curve2d::Arc {
        center: [3.0, 4.0],
        radius: 9.0,
        angle_start: from,
        angle_end: from + std::f64::consts::PI,
    };
    let projection = part(
        &[(
            "?ball",
            SurfaceFacts::Sphere {
                origin: [3.0, 4.0, 5.0],
                axis: [0.0, 1.0, 0.0],
                radius: 9.0,
            },
        )],
        &[
            (0, VISIBLE_OUTLINE, half(0.0)),
            (0, VISIBLE_OUTLINE, half(std::f64::consts::PI)),
        ],
    );
    let top = click(&projection, 0, [3.0, 13.0]);
    let bottom = click(&projection, 1, [3.0, -5.0]);
    assert_eq!(top.anchor, bottom.anchor, "one circle, one element");
    let geometry = top.geometry.expect("the circle");
    let circle = geometry.circle.expect("a sphere's outline is a circle");
    close2(circle.centre, [3.0, 4.0]);
    close(circle.radius, 9.0);
    close2(geometry.point, [3.0, 4.0]);
    for view in [NamedView::Front, NamedView::Iso] {
        let placement = named(&projection, view);
        let diameter = def(DimKind::Diameter, top.anchor.clone(), None);
        close(value_of(&projection, &placement, &diameter), 18.0);
    }
}

fn selected(projection: &Projection, extreme: Option<Extreme>) -> Vec<Extreme> {
    annotate::select_anchors(
        projection,
        ViewFrame::named(NamedView::Front),
        &AnchorPredicate {
            source: Some(AnchorSource::Outline),
            extreme,
            ..Default::default()
        },
    )
    .into_iter()
    .map(|anchor| match anchor.role {
        AnchorRole::Outline { extreme } => extreme,
        role => panic!("an outline role, got {role:?}"),
    })
    .collect()
}

#[test]
fn selection_offers_only_the_outlines_a_face_has() {
    let (one_sided, _) = rounded_end([1.0, 0.0]);
    assert_eq!(selected(&one_sided, Some(Extreme::XMin)), []);
    assert_eq!(selected(&one_sided, Some(Extreme::XMax)), [Extreme::XMax]);
    assert_eq!(selected(&one_sided, None), [Extreme::XMax]);

    // A whole rim proves the face goes all the way round, so the side HLR did
    // not draw is there.
    let mut bore = one_sided.clone();
    bore.strings.push("rim".to_string());
    bore.edges.push(EdgeRow {
        body: 0,
        query: bore.strings.len() as u32 - 1,
        geom: EdgeGeom::Circle {
            center: [20.0, 20.0, 0.0],
            radius: 10.0,
            axis: [0.0, -1.0, 0.0],
            x_axis: [1.0, 0.0, 0.0],
            angle_start: 0.0,
            angle_end: std::f64::consts::TAU,
        },
    });
    assert_eq!(selected(&bore, Some(Extreme::XMin)), [Extreme::XMin]);
    assert_eq!(selected(&bore, None), [Extreme::XMin, Extreme::XMax]);

    // The same rim further along the axis belongs to another boss.
    if let EdgeGeom::Circle { center, .. } = &mut bore.edges[0].geom {
        center[1] = 60.0;
    }
    assert_eq!(selected(&bore, None), [Extreme::XMax]);
}
