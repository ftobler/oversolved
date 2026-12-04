//! The editing surfaces over anchors: what a canvas click means, and the
//! predicate search MCP uses to build a dimension without a click.
//!
//! Both are pure over one projection and its placement; neither mutates the
//! document or guesses geometry. A click that lands on nothing returns `None`.

use serde::Deserialize;

use crate::doc::features::{Anchor, AnchorRole, Extreme};
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::{EdgeGeom, Projection};
use crate::render::PickTarget;

use super::anchor::{edge_geometry, project};

/// The role a click on an edge names: an end within two sheet millimetres is
/// Start or End, the midpoint is Mid, a circle's centre is Center, and any
/// other click names the whole edge.
pub fn anchor_at(
    pick: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<Anchor> {
    anchor_at_with_geometry(pick, placement, projection, click).map(|(anchor, _)| anchor)
}

/// [`anchor_at`] plus the element's projected geometry, which a dimension tool
/// reads for the picked point and the shape (line, circle, outline).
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
                EdgeGeom::Circle { center, .. } => {
                    let centre = placement.model_to_sheet(project(placement.frame, *center));
                    if distance(centre, click) <= 2.0 {
                        AnchorRole::Center
                    } else {
                        AnchorRole::Whole
                    }
                }
                _ => AnchorRole::Whole,
            };
            let geometry = edge_geometry(placement.frame, &edge.geom, &role)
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
            instance,
            ..
        } => {
            // The render model's outline bbox is already sheet millimetres
            // (`bbox_of` runs on the transformed curve), and the click is too.
            let centre = bbox.centre();
            let dx = click[0] - centre[0];
            let dy = click[1] - centre[1];
            let extreme = if dx.abs() >= dy.abs() {
                if dx < 0.0 {
                    Extreme::XMin
                } else {
                    Extreme::XMax
                }
            } else if dy < 0.0 {
                Extreme::YMin
            } else {
                Extreme::YMax
            };
            Some((
                Anchor {
                    r#ref: face.clone(),
                    role: AnchorRole::Outline { extreme },
                    instance: instance.clone(),
                },
                None,
            ))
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
            let Some(answer) = edge_geometry(frame, &edge.geom, &AnchorRole::Whole) else {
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
            let length = geometry
                .span
                .map(|span| {
                    ((span[1][0] - span[0][0]).powi(2) + (span[1][1] - span[0][1]).powi(2)).sqrt()
                })
                .unwrap_or(0.0);
            matched.push((
                Anchor {
                    r#ref: query.to_string(),
                    role: AnchorRole::Whole,
                    instance: instance_of(edge.body),
                },
                length,
                geometry.point,
            ));
        }
    }
    if predicate.source == Some(AnchorSource::Outline) {
        let extreme = predicate.extreme.unwrap_or(Extreme::XMin);
        for (index, face) in projection.faces.iter().enumerate() {
            if !instance_ok(face.body) {
                continue;
            }
            let pieces: Vec<&crate::projection::Curve2d> = projection
                .segments
                .iter()
                .filter(|segment| segment.source_kind == 1 && segment.source as usize == index)
                .map(|segment| &segment.curve)
                .collect();
            if pieces.is_empty() {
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
            let axis = extreme.axis();
            let want_min = extreme.sign() < 0.0;
            let mut best: Option<f64> = None;
            for curve in &pieces {
                let bbox = crate::layout::curve_bbox(curve);
                if !bbox.min[0].is_finite() {
                    continue;
                }
                let value = if want_min {
                    bbox.min[axis]
                } else {
                    bbox.max[axis]
                };
                best = Some(match best {
                    None => value,
                    Some(seen) if want_min => seen.min(value),
                    Some(seen) => seen.max(value),
                });
            }
            let Some(value) = best else {
                continue;
            };
            matched.push((
                Anchor {
                    r#ref: query.to_string(),
                    role: AnchorRole::Outline { extreme },
                    instance: instance_of(face.body),
                },
                value.abs(),
                [0.0, 0.0],
            ));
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

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt()
}
