//! Detail-view clipping: the parent's styled primitives cut to the detail
//! circle, rescaled and translated to the detail's own sheet position.
//!
//! The clip is pure `geom-core` curve intersection plus a containment test per
//! piece. Picks keep the parent's 3D identity (the same minted query) but name
//! the detail as their view, so a dimension picked here anchors against the
//! parent's tables while its text lands in the detail.

use export_2d::{Primitive, Style};

use geom_core::curve_intersect::{closed_form, intersect_curves, Curve as GCurve, Hit};
use geom_core::Vec2;

use crate::annotate::thread::thread_pick;
use crate::layout::Placement;

use super::{DerivedGeometry, PickTarget};

/// One clipped piece and whether it came from a circle primitive.
struct CirclePiece {
    centre: Vec2,
    radius: f64,
    start: f64,
    end: f64,
}

const FULL_TURN: f64 = std::f64::consts::TAU;

fn sweep_of(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(FULL_TURN);
    if sweep <= 1e-12 {
        FULL_TURN
    } else {
        sweep
    }
}

fn inside(point: Vec2, centre: Vec2, radius: f64) -> bool {
    (point[0] - centre[0]).hypot(point[1] - centre[1]) <= radius + 1e-9
}

/// Clip one circle/arc to the clip circle. Intersections of the two carriers
/// split the arc; a piece is kept when its midpoint is inside.
fn clip_arc(
    centre: Vec2,
    radius: f64,
    start: f64,
    end: f64,
    clip_centre: Vec2,
    clip_radius: f64,
) -> Vec<CirclePiece> {
    let mut angles: Vec<f64> = vec![start];
    for (_, _, point) in closed_form::cc(
        centre[0],
        centre[1],
        radius,
        clip_centre[0],
        clip_centre[1],
        clip_radius,
    ) {
        angles.push((point[1] - centre[1]).atan2(point[0] - centre[0]));
    }
    let sweep = sweep_of(start, end);
    let mut offsets: Vec<f64> = angles
        .into_iter()
        .map(|angle| (angle - start).rem_euclid(FULL_TURN))
        .filter(|offset| *offset <= sweep + 1e-9)
        .collect();
    offsets.push(0.0);
    offsets.push(sweep);
    offsets.sort_by(|a, b| a.total_cmp(b));
    offsets.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    let mut out = Vec::new();
    for pair in offsets.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if b - a <= 1e-9 {
            continue;
        }
        let middle = start + (a + b) * 0.5;
        let point = [
            centre[0] + radius * middle.cos(),
            centre[1] + radius * middle.sin(),
        ];
        if inside(point, clip_centre, clip_radius) {
            out.push(CirclePiece {
                centre,
                radius,
                start: start + a,
                end: start + b,
            });
        }
    }
    out
}

/// Clip one ellipse arc to the clip circle; `intersect_curves` gives the
/// ellipse parameter of each crossing.
#[allow(clippy::too_many_arguments)]
fn clip_ellipse(
    centre: Vec2,
    a: f64,
    b: f64,
    rotation: f64,
    t0: f64,
    t1: f64,
    clip_centre: Vec2,
    clip_radius: f64,
) -> Vec<(f64, f64)> {
    let curve = GCurve::Ellipse {
        c: centre,
        a,
        b,
        theta: rotation.to_degrees(),
    };
    let clip = GCurve::Circle {
        c: clip_centre,
        r: clip_radius,
    };
    let sweep = sweep_of(t0, t1);
    let mut offsets: Vec<f64> = intersect_curves(&curve, &clip)
        .into_iter()
        .map(|hit: Hit| {
            let t = if (hit.t_a - t0).abs() < 1e-12 {
                t0
            } else {
                hit.t_a
            };
            (t - t0).rem_euclid(sweep)
        })
        .filter(|offset| *offset <= sweep + 1e-9)
        .collect();
    offsets.push(0.0);
    offsets.push(sweep);
    offsets.sort_by(|a, b| a.total_cmp(b));
    offsets.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    let (sin_r, cos_r) = rotation.sin_cos();
    let point_at = |t: f64| {
        let (sin_t, cos_t) = t.sin_cos();
        let ax = a * cos_t;
        let by = b * sin_t;
        [
            centre[0] + ax * cos_r - by * sin_r,
            centre[1] + ax * sin_r + by * cos_r,
        ]
    };
    let mut out = Vec::new();
    for pair in offsets.windows(2) {
        let ta = t0 + pair[0];
        let tb = t0 + pair[1];
        if tb - ta <= 1e-9 {
            continue;
        }
        if inside(point_at((ta + tb) * 0.5), clip_centre, clip_radius) {
            out.push((ta, tb));
        }
    }
    out
}

/// Clip a segment to the clip circle, keeping the parts inside. Returns the
/// kept pieces as parameter intervals.
fn clip_segment(a: Vec2, b: Vec2, clip_centre: Vec2, clip_radius: f64) -> Vec<(f64, f64)> {
    let mut cuts: Vec<f64> = vec![0.0, 1.0];
    for (t, _, _) in closed_form::lc(a, b, clip_centre[0], clip_centre[1], clip_radius) {
        cuts.push(t);
    }
    cuts.sort_by(|a, b| a.total_cmp(b));
    cuts.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    let mut out = Vec::new();
    for pair in cuts.windows(2) {
        let t0 = pair[0];
        let t1 = pair[1];
        if t1 - t0 <= 1e-9 {
            continue;
        }
        let mid = [
            a[0] + (b[0] - a[0]) * (t0 + t1) * 0.5,
            a[1] + (b[1] - a[1]) * (t0 + t1) * 0.5,
        ];
        if inside(mid, clip_centre, clip_radius) {
            out.push((t0, t1));
        }
    }
    out
}

/// Clip one parent primitive to its circle and map it into the detail's sheet
/// coordinates. `scale` is the detail's sheet millimetres per parent sheet
/// millimetre, and `at` the detail's placed centre.
#[allow(clippy::too_many_arguments)]
fn clip_primitive(
    primitive: &Primitive,
    clip_centre: Vec2,
    clip_radius: f64,
    scale: f64,
    at: Vec2,
    style_of: &dyn Fn(&Style) -> Style,
) -> Vec<Primitive> {
    let place = |point: Vec2| -> Vec2 {
        [
            at[0] + (point[0] - clip_centre[0]) * scale,
            at[1] + (point[1] - clip_centre[1]) * scale,
        ]
    };
    match primitive {
        Primitive::Line { a, b, style } => clip_segment(*a, *b, clip_centre, clip_radius)
            .into_iter()
            .map(|(t0, t1)| {
                let p0 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
                let p1 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
                Primitive::Line {
                    a: place(p0),
                    b: place(p1),
                    style: style_of(style),
                }
            })
            .collect(),
        Primitive::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            style,
        } => clip_arc(
            *centre,
            *radius,
            *start_angle,
            *end_angle,
            clip_centre,
            clip_radius,
        )
        .into_iter()
        .map(|piece| Primitive::Arc {
            centre: place(piece.centre),
            radius: piece.radius * scale,
            start_angle: piece.start,
            end_angle: piece.end,
            ccw: *ccw,
            style: style_of(style),
        })
        .collect(),
        Primitive::Circle {
            centre,
            radius,
            style,
        } => clip_arc(*centre, *radius, 0.0, FULL_TURN, clip_centre, clip_radius)
            .into_iter()
            .map(|piece| {
                if piece.end - piece.start >= FULL_TURN - 1e-9 {
                    Primitive::Circle {
                        centre: place(piece.centre),
                        radius: piece.radius * scale,
                        style: style_of(style),
                    }
                } else {
                    Primitive::Arc {
                        centre: place(piece.centre),
                        radius: piece.radius * scale,
                        start_angle: piece.start,
                        end_angle: piece.end,
                        ccw: true,
                        style: style_of(style),
                    }
                }
            })
            .collect(),
        Primitive::EllipseArc {
            centre,
            a,
            b,
            rotation,
            start_angle,
            end_angle,
            style,
        } => clip_ellipse(
            *centre,
            *a,
            *b,
            *rotation,
            *start_angle,
            *end_angle,
            clip_centre,
            clip_radius,
        )
        .into_iter()
        .map(|(t0, t1)| Primitive::EllipseArc {
            centre: place(*centre),
            a: a * scale,
            b: b * scale,
            rotation: *rotation,
            start_angle: t0,
            end_angle: t1,
            style: style_of(style),
        })
        .collect(),
        Primitive::LwPolyline {
            points,
            closed,
            style,
        } => {
            let mut out = Vec::new();
            // A polyline is trimmed segment by segment; a contiguous run of
            // kept pieces becomes one polyline so a chain stays one shape.
            let mut run: Vec<Vec2> = Vec::new();
            let flush = |run: &mut Vec<Vec2>, out: &mut Vec<Primitive>| {
                if run.len() >= 2 {
                    out.push(Primitive::LwPolyline {
                        points: run.iter().map(|point| place(*point)).collect(),
                        closed: false,
                        style: style_of(style),
                    });
                }
                run.clear();
            };
            for edge in points.windows(2) {
                let pieces = clip_segment(edge[0], edge[1], clip_centre, clip_radius);
                if pieces.is_empty() {
                    flush(&mut run, &mut out);
                    continue;
                }
                for (index, (t0, t1)) in pieces.iter().enumerate() {
                    let p0 = [
                        edge[0][0] + (edge[1][0] - edge[0][0]) * t0,
                        edge[0][1] + (edge[1][1] - edge[0][1]) * t0,
                    ];
                    let p1 = [
                        edge[0][0] + (edge[1][0] - edge[0][0]) * t1,
                        edge[0][1] + (edge[1][1] - edge[0][1]) * t1,
                    ];
                    if index == 0 && !run.is_empty() {
                        // The run carried on from the previous edge only when
                        // this piece starts where that one ended.
                        let end = *run.last().expect("a non-empty run");
                        if (end[0] - p0[0]).abs() > 1e-9 || (end[1] - p0[1]).abs() > 1e-9 {
                            flush(&mut run, &mut out);
                        }
                    } else if index > 0 {
                        flush(&mut run, &mut out);
                    }
                    if run.is_empty() {
                        run.push(p0);
                    }
                    run.push(p1);
                }
            }
            flush(&mut run, &mut out);
            if *closed && out.is_empty() && points.len() >= 2 {
                // A wholly inside closed polyline keeps its closure.
                out.push(Primitive::LwPolyline {
                    points: points.iter().map(|point| place(*point)).collect(),
                    closed: true,
                    style: style_of(style),
                });
            }
            out
        }
        Primitive::Spline { .. } | Primitive::Text { .. } => Vec::new(),
    }
}

/// The detail's geometry: the parent's styled primitives clipped to the circle
/// and mapped through the detail's scale and position. The parent's pick ids
/// are rewritten to name the detail, so every pick in the detail stays one 3D
/// identity on the parent's tables.
pub(super) fn detail_geometry(
    placement: &Placement,
    parent: &Placement,
    parent_geometry: &DerivedGeometry,
) -> DerivedGeometry {
    // The detail's `box_centre` is the circle centre in the parent's model
    // units (the authored centre divided by the parent scale); the circle the
    // parent draws sits at the authored view-local sheet point, so map it
    // through the parent's model-to-sheet transform, not its origin offset.
    let circle_centre = parent.model_to_sheet(placement.box_centre);
    let parent_radius = placement.box_size[0] * parent.scale * 0.5;
    let radius = parent_radius;
    let scale = placement.scale / parent.scale;
    let detail_id = placement.id.clone();
    let parent_id = parent.id.clone();
    let rewrite = |style: &Style| -> Style {
        let pick = style.pick.clone();
        let pick = pick.map(|pick| {
            let prefix = format!("e:{parent_id}:");
            if let Some(rest) = pick.strip_prefix(&prefix) {
                return format!("e:{detail_id}:{rest}");
            }
            let prefix = format!("o:{parent_id}:");
            if let Some(rest) = pick.strip_prefix(&prefix) {
                return format!("o:{detail_id}:{rest}");
            }
            let prefix = format!("s:{parent_id}:");
            if let Some(rest) = pick.strip_prefix(&prefix) {
                return format!("s:{detail_id}:{rest}");
            }
            let prefix = format!("h:{parent_id}:");
            if let Some(rest) = pick.strip_prefix(&prefix) {
                return format!("h:{detail_id}:{rest}");
            }
            pick
        });
        Style {
            id: style.id,
            layer: style.layer.clone(),
            pick,
            colour: style.colour,
        }
    };
    let mut primitives = Vec::new();
    for primitive in &parent_geometry.primitives {
        primitives.extend(clip_primitive(
            primitive,
            circle_centre,
            radius,
            scale,
            placement.at,
            &rewrite,
        ));
    }
    // The parent's own pick targets carry the outline bboxes, so copy them and
    // rename only the view they belong to.
    let mut picks: Vec<(String, PickTarget)> = Vec::new();
    for (_pick, target) in &parent_geometry.picks {
        let renamed = match target {
            PickTarget::Edge {
                minted, instance, ..
            } => (
                match instance {
                    Some(path) => format!("e:{}:{}:{}", placement.id, path, minted),
                    None => format!("e:{}:{}", placement.id, minted),
                },
                PickTarget::Edge {
                    view: placement.id.clone(),
                    minted: minted.clone(),
                    instance: instance.clone(),
                },
            ),
            PickTarget::Outline {
                face,
                index,
                bbox,
                extreme,
                instance,
                ..
            } => (
                match instance {
                    Some(path) => format!("o:{}:{}:{}:{}", placement.id, path, face, index),
                    None => format!("o:{}:{}:{}", placement.id, face, index),
                },
                PickTarget::Outline {
                    view: placement.id.clone(),
                    face: face.clone(),
                    index: *index,
                    // The parent's bbox is parent sheet millimetres; map it
                    // through the same clip-scale-place as its pieces so an
                    // extreme pick in the detail lands on the right side.
                    bbox: crate::layout::Bbox {
                        min: [
                            placement.at[0] + (bbox.min[0] - circle_centre[0]) * scale,
                            placement.at[1] + (bbox.min[1] - circle_centre[1]) * scale,
                        ],
                        max: [
                            placement.at[0] + (bbox.max[0] - circle_centre[0]) * scale,
                            placement.at[1] + (bbox.max[1] - circle_centre[1]) * scale,
                        ],
                    },
                    extreme: *extreme,
                    instance: instance.clone(),
                },
            ),
            PickTarget::SectionEdge { face, instance, .. } => (
                match instance {
                    Some(path) => format!("s:{}:{}:{}", placement.id, path, face),
                    None => format!("s:{}:{}", placement.id, face),
                },
                PickTarget::SectionEdge {
                    view: placement.id.clone(),
                    face: face.clone(),
                    instance: instance.clone(),
                },
            ),
            PickTarget::Thread {
                face,
                part,
                instance,
                ..
            } => (
                thread_pick(&placement.id, instance.as_deref(), face, *part),
                PickTarget::Thread {
                    view: placement.id.clone(),
                    face: face.clone(),
                    part: *part,
                    instance: instance.clone(),
                },
            ),
            PickTarget::View { .. } => (
                format!("v:{}", placement.id),
                PickTarget::View {
                    view: placement.id.clone(),
                },
            ),
            _ => continue,
        };
        picks.push(renamed);
    }
    picks.push((
        format!("v:{}", placement.id),
        PickTarget::View {
            view: placement.id.clone(),
        },
    ));
    picks.sort_by(|a, b| a.0.cmp(&b.0));
    picks.dedup_by(|a, b| a.0 == b.0);
    DerivedGeometry {
        primitives,
        status: parent_geometry.status,
        picks,
        // A detail draws the parent's lines, so its silent losses are the
        // parent's.
        drops: parent_geometry.drops,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{HlrAlgo, NamedView, SourceKind, SourceRef};
    use crate::layout::Placement;
    use crate::render::{RenderDrops, ViewStatus};
    use crate::style;
    use export_2d::Style;

    fn placement(id: &str, at: [f64; 2], scale: f64, box_centre: [f64; 2]) -> Placement {
        Placement {
            id: id.to_string(),
            projection_view: if id == "d1" {
                "v1".to_string()
            } else {
                id.to_string()
            },
            sheet: "s1".to_string(),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            frame: crate::frames::ViewFrame::named(NamedView::Front),
            at,
            scale,
            box_centre,
            box_size: [20.0, 10.0],
            origin_on_sheet: [at[0] - scale * box_centre[0], at[1] - scale * box_centre[1]],
            options: crate::style::LineOptions::default(),
            algo: HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn line(a: [f64; 2], b: [f64; 2], pick: &str) -> Primitive {
        Primitive::Line {
            a,
            b,
            style: Style::new(style::VISIBLE, "VISIBLE").with_pick(Some(pick.to_string())),
        }
    }

    #[test]
    fn a_detail_keeps_only_the_pieces_inside_its_circle() {
        let parent = placement("v1", [0.0, 0.0], 1.0, [0.0, 0.0]);
        let detail = placement("d1", [100.0, 50.0], 5.0, [0.0, 0.0]);
        let mut geometry = DerivedGeometry {
            primitives: vec![
                // Through the circle: its outer thirds are cut away.
                line([-20.0, 0.0], [20.0, 0.0], "e:v1:q1"),
                // Entirely outside: nothing survives.
                line([20.0, 20.0], [30.0, 20.0], "e:v1:q2"),
            ],
            status: ViewStatus::Ok,
            picks: vec![
                (
                    "e:v1:q1".to_string(),
                    PickTarget::Edge {
                        view: "v1".to_string(),
                        minted: "q1".to_string(),
                        instance: None,
                    },
                ),
                (
                    "e:v1:q2".to_string(),
                    PickTarget::Edge {
                        view: "v1".to_string(),
                        minted: "q2".to_string(),
                        instance: None,
                    },
                ),
            ],
            drops: RenderDrops::default(),
        };
        geometry.picks.retain(|(pick, _)| pick == "e:v1:q1");
        let out = detail_geometry(&detail, &parent, &geometry);
        assert_eq!(out.primitives.len(), 1, "only the crossing line survives");
        match &out.primitives[0] {
            Primitive::Line { a, b, .. } => {
                assert!((a[0] - 50.0).abs() <= 1e-6, "left end at the circle: {a:?}");
                assert!(
                    (b[0] - 150.0).abs() <= 1e-6,
                    "right end at the circle: {b:?}"
                );
                assert!((a[1] - 50.0).abs() <= 1e-6);
            }
            other => panic!("expected the clipped line, got {other:?}"),
        }
        let pick = out
            .picks
            .iter()
            .find(|(pick, _)| pick.starts_with("e:"))
            .expect("the parent edge pick");
        assert_eq!(pick.0, "e:d1:q1", "the pick names the detail view");
        assert!(out.picks.iter().any(|(pick, _)| pick == "v:d1"));
    }

    #[test]
    fn a_detail_clips_at_the_authored_centre_on_a_scaled_parent() {
        // The authored centre is parent sheet millimetres; the detail's box
        // centre is the same point in the parent's model units. A 2:1 parent
        // with a centre away from the model origin catches a clip that reads
        // the box centre as sheet millimetres.
        let parent = placement("v1", [0.0, 0.0], 2.0, [10.0, 0.0]);
        let mut detail = placement("d1", [100.0, 50.0], 1.0, [5.0, 0.0]);
        detail.box_size = [5.0, 5.0];
        // The authored centre [10, 0] is parent sheet [-10, 0]. This piece is
        // inside the circle there and outside the circle at the model origin.
        let geometry = DerivedGeometry {
            primitives: vec![line([-7.0, 0.0], [-6.0, 0.0], "e:v1:q1")],
            status: ViewStatus::Ok,
            picks: vec![(
                "e:v1:q1".to_string(),
                PickTarget::Edge {
                    view: "v1".to_string(),
                    minted: "q1".to_string(),
                    instance: None,
                },
            )],
            drops: RenderDrops::default(),
        };
        let out = detail_geometry(&detail, &parent, &geometry);
        assert_eq!(
            out.primitives.len(),
            1,
            "the piece inside the authored circle survives"
        );
        match &out.primitives[0] {
            Primitive::Line { a, b, .. } => {
                assert!((a[0] - 101.5).abs() <= 1e-6, "mapped left end: {a:?}");
                assert!((b[0] - 102.0).abs() <= 1e-6, "mapped right end: {b:?}");
            }
            other => panic!("expected the clipped line, got {other:?}"),
        }
    }

    #[test]
    fn a_detail_of_a_section_rewrites_section_edge_picks() {
        let parent = placement("v1", [0.0, 0.0], 1.0, [0.0, 0.0]);
        let detail = placement("d1", [100.0, 50.0], 1.0, [0.0, 0.0]);
        let geometry = DerivedGeometry {
            primitives: vec![line([-1.0, 0.0], [1.0, 0.0], "s:v1:wall")],
            status: ViewStatus::Ok,
            picks: vec![(
                "s:v1:wall".to_string(),
                PickTarget::SectionEdge {
                    view: "v1".to_string(),
                    face: "wall".to_string(),
                    instance: None,
                },
            )],
            drops: RenderDrops::default(),
        };
        let out = detail_geometry(&detail, &parent, &geometry);
        assert_eq!(out.primitives.len(), 1);
        let pick = out.primitives[0].style().pick.as_deref();
        assert_eq!(pick, Some("s:d1:wall"), "the primitive names the detail");
        let target = out
            .picks
            .iter()
            .find(|(pick, _)| pick == "s:d1:wall")
            .map(|(_, target)| target)
            .expect("the section-edge pick target");
        assert!(
            matches!(target, PickTarget::SectionEdge { view, face, .. } if view == "d1" && face == "wall"),
            "the target names the detail and keeps the face: {target:?}"
        );
        assert!(
            !out.picks.iter().any(|(pick, _)| pick == "s:v1:wall"),
            "no pick still names the parent section"
        );
    }
}
