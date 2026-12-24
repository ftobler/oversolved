//! The editing surfaces over anchors: what a canvas click means, and the
//! predicate search MCP uses to build a dimension without a click.
//!
//! Both are pure over one projection and its placement; neither mutates the
//! document or guesses geometry. A click that lands on nothing returns `None`.

use serde::Deserialize;

use crate::doc::features::{Anchor, AnchorRole, Extreme};
use crate::frames::ViewFrame;
use crate::layout::{curve_bbox, Bbox, Placement};
use crate::projection::{EdgeGeom, Projection, SurfaceFacts};
use crate::render::PickTarget;
use crate::resolutions::ResolutionStore;

use super::anchor::{
    edge_geometry, edge_on, edge_on_span, face_on, outline, project, resolve, AnchorClass,
    AnchorGeometry,
};
use super::leader::nearest_on_curve;
use super::outline::offered;
use super::thread_anchor::{centre_mark_anchor, thread};

/// What a click anchors to, plus its projected geometry and, when it names a
/// whole line, a straight outline or a drawn centre line, that line's two ends
/// in sheet millimetres.
#[derive(Clone, Debug)]
pub struct AnchorAt {
    pub anchor: Anchor,
    pub geometry: Option<AnchorGeometry>,
    pub span: Option<[[f64; 2]; 2]>,
}

/// The role a click on an edge names: an end within two sheet millimetres is
/// Start or End, the midpoint is Mid, a face-on circle's centre is Center (an
/// edge-on circle's projected centre is a Mid point on its line), and any
/// other click names the whole edge.
pub fn anchor_at(
    pick: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<AnchorAt> {
    let (anchor, geometry) = clicked_cut_edge(pick, placement, projection, click)
        .or_else(|| anchor_at_with_geometry(pick, placement, projection, click))?;
    let span = geometry
        .as_ref()
        .filter(|geometry| match geometry.class {
            AnchorClass::Line => {
                matches!(anchor.role, AnchorRole::Whole | AnchorRole::Thread { .. })
            }
            // A straight outline is a line of the drawing like an edge.
            AnchorClass::Outline => true,
            _ => false,
        })
        .and_then(|geometry| geometry.span)
        .map(|[a, b]| [placement.model_to_sheet(a), placement.model_to_sheet(b)]);
    Some(AnchorAt {
        anchor,
        geometry,
        span,
    })
}

/// What a click on a centre mark anchors to: the mark's own stored anchor, as
/// it resolves now. A cross names its circle's centre and not the circle; a
/// centre line names an axis with the two drawn ends as its span. `None` while
/// the anchor does not resolve.
pub fn marked_anchor(
    anchor: &Anchor,
    placement: &Placement,
    projection: &Projection,
    generation: &str,
    resolutions: &ResolutionStore,
) -> Option<AnchorAt> {
    let mut geometry = resolve(
        anchor,
        Some(projection),
        placement.frame,
        Some(generation),
        placement.source.doc_id.as_str(),
        resolutions,
        placement.scale,
    )
    .geometry?;
    if anchor.role == AnchorRole::Center {
        geometry.class = AnchorClass::Point;
        geometry.circle = None;
    }
    let span = geometry
        .span
        .map(|span| span.map(|end| placement.model_to_sheet(end)));
    Some(AnchorAt {
        anchor: anchor.clone(),
        geometry: Some(geometry),
        span,
    })
}

/// The clicked one of several cut edges of a face, named by the side it lies
/// furthest on. `None` when the face has only one, or when the clicked one is
/// the outermost on no side, so the anchor stays ambiguous rather than wrong.
fn clicked_cut_edge(
    pick: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<(Anchor, Option<AnchorGeometry>)> {
    let PickTarget::SectionEdge { face, instance, .. } = pick else {
        return None;
    };
    let pieces = super::anchor::cut_pieces(projection, face, instance.as_deref());
    if pieces.len() < 2 {
        return None;
    }
    let at = placement.sheet_to_model(click);
    let clicked = pieces
        .into_iter()
        .map(|piece| &piece.curve)
        .min_by(|a, b| {
            let gap =
                |curve| nearest_on_curve(curve, at).map_or(f64::INFINITY, |p| distance(p, at));
            gap(a).total_cmp(&gap(b))
        })?;
    let bbox = curve_bbox(clicked);
    let size = bbox.size();
    let mut sides = [Extreme::YMin, Extreme::YMax, Extreme::XMin, Extreme::XMax];
    // A side the edge faces squarely is the one that keeps naming it.
    if size[0] < size[1] {
        sides.rotate_left(2);
    }
    sides.into_iter().find_map(|extreme| {
        let geometry = super::anchor::section_edge(
            projection,
            placement.frame,
            face,
            Some(extreme),
            placement.scale,
            instance.as_deref(),
        )
        .geometry?;
        let own = nearest_on_curve(clicked, geometry.point)?;
        (distance(own, geometry.point) * placement.scale <= 1e-6).then(|| {
            (
                Anchor {
                    r#ref: face.clone(),
                    role: AnchorRole::SectionEdge {
                        extreme: Some(extreme),
                    },
                    instance: instance.clone(),
                },
                Some(geometry),
            )
        })
    })
}

/// [`anchor_at`]'s geometry without the span, for callers that only store the
/// anchor.
pub fn anchor_at_with_geometry(
    pick: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<(Anchor, Option<super::anchor::AnchorGeometry>)> {
    match pick {
        PickTarget::Edge {
            minted, instance, ..
        } => {
            let edge = projection.edges.iter().find(|row| {
                projection.body_matches_instance(row.body, instance.as_deref())
                    && projection.edge_query(row) == Some(minted)
            })?;
            let role = match &edge.geom {
                EdgeGeom::Line { start, end } => {
                    let a = placement.model_to_sheet(project(placement.frame, *start));
                    let b = placement.model_to_sheet(project(placement.frame, *end));
                    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                    if distance(a, click) <= 2.0 {
                        AnchorRole::Start
                    } else if distance(b, click) <= 2.0 {
                        AnchorRole::End
                    } else if distance(mid, click) <= 2.0 {
                        AnchorRole::Mid
                    } else {
                        AnchorRole::Whole
                    }
                }
                EdgeGeom::Circle {
                    center,
                    radius,
                    axis,
                    ..
                } => {
                    if edge_on(*axis, placement.frame.n) {
                        if let Some([a, b]) = edge_on_span(placement.frame, *center, *radius, *axis)
                        {
                            let a = placement.model_to_sheet(a);
                            let b = placement.model_to_sheet(b);
                            let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                            if distance(a, click) <= 2.0 {
                                AnchorRole::Start
                            } else if distance(b, click) <= 2.0 {
                                AnchorRole::End
                            } else if distance(mid, click) <= 2.0 {
                                AnchorRole::Mid
                            } else {
                                AnchorRole::Whole
                            }
                        } else {
                            AnchorRole::Whole
                        }
                    } else {
                        let centre = placement.model_to_sheet(project(placement.frame, *center));
                        if distance(centre, click) <= 2.0 {
                            AnchorRole::Center
                        } else {
                            AnchorRole::Whole
                        }
                    }
                }
                _ => AnchorRole::Whole,
            };
            let geometry = edge_geometry(placement.frame, edge.body, &edge.geom, &role)
                .and_then(|answer| answer.geometry);
            Some((
                Anchor {
                    r#ref: minted.clone(),
                    role,
                    instance: instance.clone(),
                },
                geometry,
            ))
        }
        PickTarget::SectionEdge { face, instance, .. } => {
            let answer = super::anchor::section_edge(
                projection,
                placement.frame,
                face,
                None,
                placement.scale,
                instance.as_deref(),
            );
            Some((
                Anchor {
                    r#ref: face.clone(),
                    role: AnchorRole::SectionEdge { extreme: None },
                    instance: instance.clone(),
                },
                answer.geometry,
            ))
        }
        PickTarget::Outline {
            face,
            bbox,
            extreme,
            instance,
            ..
        } => {
            // The render model's outline bbox is already sheet millimetres
            // (`bbox_of` runs on the transformed curve), and the click is too.
            let face_index = projection.faces.iter().position(|row| {
                projection.body_matches_instance(row.body, instance.as_deref())
                    && projection.face_query(row) == Some(face)
            });
            let face_bbox = face_index
                .and_then(|index| face_outline_bbox(projection, placement, index))
                .unwrap_or(*bbox);
            let extreme = extreme.unwrap_or_else(|| outline_extreme(*bbox, face_bbox, click));
            let answer = outline(
                projection,
                placement.frame,
                face,
                extreme,
                placement.scale,
                instance.as_deref(),
            );
            Some((
                Anchor {
                    r#ref: face.clone(),
                    role: AnchorRole::Outline { extreme },
                    instance: instance.clone(),
                },
                answer.geometry,
            ))
        }
        PickTarget::Thread {
            face,
            part,
            instance,
            ..
        } => {
            let answer = thread(
                projection,
                placement.frame,
                face,
                *part,
                instance.as_deref(),
            )?;
            Some((
                Anchor {
                    r#ref: face.clone(),
                    role: AnchorRole::Thread { part: *part },
                    instance: instance.clone(),
                },
                answer.geometry,
            ))
        }
        _ => None,
    }
}

/// What a centre-mark click on `pick` anchors to: a face-on circle edge becomes
/// a `center` anchor and a side-on cylinder or cone face becomes an `axis`
/// anchor. A thread line stands for the bore under it. Anything else returns
/// `None`, so the tool never guesses geometry.
pub fn centre_mark_anchor_at(
    pick: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<Anchor> {
    if let PickTarget::Thread { face, instance, .. } = pick {
        return centre_mark_anchor(projection, placement.frame, face, instance.as_deref());
    }
    let (anchor, geometry) = anchor_at_with_geometry(pick, placement, projection, click)?;
    let geometry = geometry?;
    match geometry.class {
        AnchorClass::Circle | AnchorClass::Arc => {
            let axis = geometry.axis?;
            if !face_on(axis, placement.frame.n) {
                return None;
            }
            Some(Anchor {
                role: AnchorRole::Center,
                ..anchor
            })
        }
        AnchorClass::Outline => {
            let PickTarget::Outline { face, instance, .. } = pick else {
                return None;
            };
            let row = projection.faces.iter().find(|row| {
                projection.body_matches_instance(row.body, instance.as_deref())
                    && projection.face_query(row) == Some(face)
            })?;
            let axis = match &row.facts {
                SurfaceFacts::Cylinder { axis, .. } | SurfaceFacts::Cone { axis, .. } => *axis,
                _ => return None,
            };
            let frame = placement.frame;
            let projected = [
                axis[0] * frame.x[0] + axis[1] * frame.x[1] + axis[2] * frame.x[2],
                axis[0] * frame.y[0] + axis[1] * frame.y[1] + axis[2] * frame.y[2],
            ];
            if !projected[0].is_finite() || !projected[1].is_finite() {
                return None;
            }
            if (projected[0] * projected[0] + projected[1] * projected[1]).sqrt() <= 1e-12 {
                return None;
            }
            Some(Anchor {
                role: AnchorRole::Axis,
                ..anchor
            })
        }
        _ => None,
    }
}

/// The element source a predicate searches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnchorSource {
    Edge,
    Circle,
    Vertex,
    Outline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AxisOrientation {
    Horizontal,
    Vertical,
}

/// A `select_anchors` predicate. Every field is optional; a missing field
/// matches everything, so an empty predicate lists the view's anchors.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnchorPredicate {
    #[serde(default)]
    pub source: Option<AnchorSource>,
    #[serde(default)]
    pub visible: Option<bool>,
    #[serde(default)]
    pub orientation: Option<AxisOrientation>,
    #[serde(default)]
    pub extreme: Option<Extreme>,
    #[serde(default)]
    pub longest: Option<bool>,
    #[serde(default)]
    pub radius: Option<f64>,
    /// Narrow to one assembly instance handle path.
    #[serde(default)]
    pub instance: Option<String>,
}

/// The anchors a predicate matches, in projection table order. `longest` and
/// `extreme` narrow the matches after the other tests, so a caller can ask for
/// the longest horizontal edge, not every long edge.
pub fn select_anchors(
    projection: &Projection,
    frame: ViewFrame,
    predicate: &AnchorPredicate,
) -> Vec<Anchor> {
    let visible_source = |kind: u8, source: u32| {
        projection.segments.iter().any(|segment| {
            segment.source_kind == kind && segment.source == source && segment.class & 0x01 != 0
        })
    };
    let hidden_source = |kind: u8, source: u32| {
        projection.segments.iter().any(|segment| {
            segment.source_kind == kind && segment.source == source && segment.class & 0x01 == 0
        })
    };
    let wanted_visible = predicate.visible;
    let instance_ok = |body: u32| {
        predicate
            .instance
            .as_deref()
            .map(|wanted| projection.body_matches_instance(body, Some(wanted)))
            .unwrap_or(true)
    };
    let instance_of = |body: u32| {
        projection
            .bodies
            .get(body as usize)
            .and_then(|row| projection.body_instance_path(row))
            .map(str::to_string)
    };
    let mut matched: Vec<(Anchor, f64, [f64; 2])> = Vec::new();
    match predicate.source {
        Some(AnchorSource::Vertex) | None => {
            // A vertex row carries no HLR class of its own, so a visibility
            // test does not narrow it; the edge predicates do.
            if predicate.orientation.is_none() && predicate.radius.is_none() {
                for vertex in &projection.vertices {
                    if !instance_ok(vertex.body) {
                        continue;
                    }
                    let Some(query) = projection.vertex_query(vertex) else {
                        continue;
                    };
                    matched.push((
                        Anchor {
                            r#ref: query.to_string(),
                            role: AnchorRole::Vertex,
                            instance: instance_of(vertex.body),
                        },
                        0.0,
                        project(frame, vertex.point),
                    ));
                }
            }
        }
        _ => {}
    }
    if matches!(
        predicate.source,
        Some(AnchorSource::Edge) | Some(AnchorSource::Circle) | None
    ) {
        for (index, edge) in projection.edges.iter().enumerate() {
            if !instance_ok(edge.body) {
                continue;
            }
            let is_circle = matches!(edge.geom, EdgeGeom::Circle { .. });
            let is_line = matches!(edge.geom, EdgeGeom::Line { .. });
            match predicate.source {
                Some(AnchorSource::Edge) if !is_line => continue,
                Some(AnchorSource::Circle) if !is_circle => continue,
                _ => {}
            }
            if let Some(want) = wanted_visible {
                let visible = visible_source(0, index as u32);
                let hidden = hidden_source(0, index as u32);
                if want != visible || (!want && !hidden) {
                    continue;
                }
            }
            let Some(query) = projection.edge_query(edge) else {
                continue;
            };
            let Some(answer) = edge_geometry(frame, edge.body, &edge.geom, &AnchorRole::Whole)
            else {
                continue;
            };
            let Some(geometry) = answer.geometry else {
                continue;
            };
            if let Some(orientation) = predicate.orientation {
                let Some(span) = geometry.span else {
                    continue;
                };
                let dx = (span[1][0] - span[0][0]).abs();
                let dy = (span[1][1] - span[0][1]).abs();
                let horizontal = dx >= dy;
                if (orientation == AxisOrientation::Horizontal) != horizontal {
                    continue;
                }
            }
            if let Some(radius) = predicate.radius {
                let Some(circle) = geometry.circle else {
                    continue;
                };
                if (circle.radius - radius).abs() > 1e-6 {
                    continue;
                }
            }
            matched.push((
                Anchor {
                    r#ref: query.to_string(),
                    role: AnchorRole::Whole,
                    instance: instance_of(edge.body),
                },
                span_length(&geometry),
                geometry.point,
            ));
        }
    }
    if predicate.source == Some(AnchorSource::Outline) {
        for (index, face) in projection.faces.iter().enumerate() {
            if !instance_ok(face.body) {
                continue;
            }
            if !visible_source(1, index as u32) && !hidden_source(1, index as u32) {
                continue;
            }
            if let Some(want) = wanted_visible {
                let visible = visible_source(1, index as u32);
                let hidden = hidden_source(1, index as u32);
                if want != visible || (!want && !hidden) {
                    continue;
                }
            }
            let Some(query) = projection.face_query(face) else {
                continue;
            };
            let instance = instance_of(face.body);
            // The scale only weighs a tie between two pieces, so model units do.
            for (extreme, geometry) in offered(
                projection,
                frame,
                index,
                query,
                instance.as_deref(),
                1.0,
                predicate.extreme,
            ) {
                matched.push((
                    Anchor {
                        r#ref: query.to_string(),
                        role: AnchorRole::Outline { extreme },
                        instance: instance.clone(),
                    },
                    span_length(&geometry),
                    geometry.point,
                ));
            }
        }
    }
    if predicate.longest == Some(true) {
        let longest = matched
            .iter()
            .map(|(_, length, _)| *length)
            .fold(f64::NEG_INFINITY, f64::max);
        matched.retain(|(_, length, _)| (length - longest).abs() <= 1e-9);
    }
    if let Some(extreme) = predicate.extreme {
        if predicate.source != Some(AnchorSource::Outline) {
            let axis = extreme.axis();
            let want_min = extreme.sign() < 0.0;
            let best = matched.iter().map(|(_, _, point)| point[axis]).fold(
                if want_min {
                    f64::INFINITY
                } else {
                    f64::NEG_INFINITY
                },
                |seen, value| {
                    if want_min {
                        seen.min(value)
                    } else {
                        seen.max(value)
                    }
                },
            );
            matched.retain(|(_, _, point)| (point[axis] - best).abs() <= 1e-6);
        }
    }
    matched.into_iter().map(|(anchor, _, _)| anchor).collect()
}

/// The bbox of every outline piece of one face, in sheet millimetres.
fn face_outline_bbox(
    projection: &Projection,
    placement: &Placement,
    face_index: usize,
) -> Option<Bbox> {
    let mut face: Option<Bbox> = None;
    for segment in projection
        .segments
        .iter()
        .filter(|segment| segment.source_kind == 1 && segment.source as usize == face_index)
    {
        let piece = crate::layout::curve_bbox(&segment.curve);
        if !piece.min[0].is_finite() {
            continue;
        }
        let a = placement.model_to_sheet(piece.min);
        let b = placement.model_to_sheet(piece.max);
        face = Some(match face {
            Some(mut seen) => {
                seen.include(a);
                seen.include(b);
                seen
            }
            None => Bbox { min: a, max: b },
        });
    }
    face
}

/// Which extreme an outline pick names on a face whose outline has no closed
/// form ([`super::outline::piece_extreme`] answers the others). A straight
/// silhouette has no width or height, so it names the side of the face it lies
/// on instead of the clicked end; a curved piece follows the click away from
/// the face centre.
pub(crate) fn outline_extreme(piece_bbox: Bbox, face_bbox: Bbox, click: [f64; 2]) -> Extreme {
    const STRAIGHT: f64 = 0.01;
    let size = piece_bbox.size();
    if size[0] < STRAIGHT && size[1] >= STRAIGHT {
        let centre = (piece_bbox.min[0] + piece_bbox.max[0]) * 0.5;
        let nearer_min = centre - face_bbox.min[0] <= face_bbox.max[0] - centre;
        return if nearer_min {
            Extreme::XMin
        } else {
            Extreme::XMax
        };
    }
    if size[1] < STRAIGHT && size[0] >= STRAIGHT {
        let centre = (piece_bbox.min[1] + piece_bbox.max[1]) * 0.5;
        let nearer_min = centre - face_bbox.min[1] <= face_bbox.max[1] - centre;
        return if nearer_min {
            Extreme::YMin
        } else {
            Extreme::YMax
        };
    }
    let centre = face_bbox.centre();
    let dx = click[0] - centre[0];
    let dy = click[1] - centre[1];
    if dx.abs() >= dy.abs() {
        if dx < 0.0 {
            Extreme::XMin
        } else {
            Extreme::XMax
        }
    } else if dy < 0.0 {
        Extreme::YMin
    } else {
        Extreme::YMax
    }
}

/// How long an element draws as a line; zero for anything else.
fn span_length(geometry: &AnchorGeometry) -> f64 {
    geometry.span.map_or(0.0, |[a, b]| distance(a, b))
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bbox(min: [f64; 2], max: [f64; 2]) -> Bbox {
        Bbox { min, max }
    }

    #[test]
    fn outline_extreme_reads_a_straight_piece_from_its_side_of_the_face() {
        let face = bbox([-5.0, -5.0], [5.0, 5.0]);
        let vertical_left = bbox([-5.0, -4.0], [-5.0, 4.0]);
        let vertical_right = bbox([5.0, -4.0], [5.0, 4.0]);
        let horizontal_bottom = bbox([-4.0, -5.0], [4.0, -5.0]);
        let horizontal_top = bbox([-4.0, 5.0], [4.0, 5.0]);
        // The clicks sit near a line's end, where the old rule picked the
        // horizontal extreme from the click alone.
        assert_eq!(
            outline_extreme(vertical_left, face, [-5.0, 4.9]),
            Extreme::XMin
        );
        assert_eq!(
            outline_extreme(vertical_right, face, [5.0, 4.9]),
            Extreme::XMax
        );
        assert_eq!(
            outline_extreme(horizontal_bottom, face, [4.9, -5.0]),
            Extreme::YMin
        );
        assert_eq!(
            outline_extreme(horizontal_top, face, [4.9, 5.0]),
            Extreme::YMax
        );
    }

    #[test]
    fn outline_extreme_reads_an_arc_from_the_click_quadrant_against_the_face() {
        let face = bbox([-5.0, -5.0], [5.0, 5.0]);
        let arc = bbox([1.0, 1.0], [4.0, 4.0]);
        assert_eq!(outline_extreme(arc, face, [-4.0, 1.0]), Extreme::XMin);
        assert_eq!(outline_extreme(arc, face, [4.0, 1.0]), Extreme::XMax);
        assert_eq!(outline_extreme(arc, face, [1.0, -4.0]), Extreme::YMin);
        assert_eq!(outline_extreme(arc, face, [1.0, 4.0]), Extreme::YMax);
    }
}
