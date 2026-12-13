//! The material-versus-void rule for the traced DCEL faces.
//!
//! Every traced face is a connected region of the plane cut by the sketch's
//! curves, and every one of them is an AREA: the arrangement decided it, so a
//! line across a washer yields four areas (two ring pieces, two bore pieces),
//! not two rings with the bore's pieces held back as holes. There is no
//! even/odd alternation of the fill over nested shells and no hole region. The
//! bore of an unsliced washer is its own area exactly as a sliced bore's pieces
//! are; when the ring and the bore are separate components the ring carries the
//! bore's loop as a hole wire (`subdivide_loops` / `loop_containment`, in
//! `trace`), and once a line splits both, the pieces are independent areas.
//!
//! The one thing this pass decides is whether a traced face is MATERIAL at all.
//! A face can be a region the arrangement fenced off between input loops with
//! nothing filling it: the centre of a frame of four rectangles, the gap
//! between three tangent circles. The material test asks whether a point
//! strictly inside the face lies inside any CLOSED INPUT CHAIN: a closed
//! carrier (a circle, a full ellipse, a spline whose ends merged back onto its
//! start) or a line/arc loop the sketch actually draws (`drawn`). A face inside
//! none of them is a void, and is published as a void region instead of a
//! surface. A face that borders the open plane is never a void: it is part of
//! the drawing's silhouette, which is what keeps a frame's rectangles and a
//! slot corner from disappearing with the holes they enclose.
//!
//! A carrier wholly nested inside the face is a loop the face contains (a drawn
//! circle in its void), not a chain that fills it, so it is skipped. The drawn
//! loops are likewise skipped when they are the face's own boundary or nested
//! inside it.

use std::collections::HashMap;

use super::super::profile_loops::{loop_pts, point_in_polygon, BoundaryEdge, EdgeGeom, Vec2};
use super::super::TOL_TOPOLOGY_MERGE as MERGE;
use super::chains::{face_interior_probe, ClosedChain, FaceMeta};
use super::{Split, SurfaceOut, TopoEntity};
use crate::fit_spline::FitSpline;
use crate::radians;
use crate::MIN_SEMI_AXIS_SQ;

/// Polygon resolution for a spline shell: uniform samples per cubic. A spline
/// has no closed-form region test, and the containment question needs an
/// absolute resolution (a hairline gap must not flip a nesting), so the sample
/// count is sized for the sagitta rather than for a look: 256 points on a
/// cubic of radius `r` leave a sagitta under `r / 13000`.
const SPLINE_CHAIN_SAMPLES: usize = 256;

/// Samples per arc when a traced face's own boundary is read against the
/// shells. The carriers' tests are exact for circles and ellipses and carry
/// their own tolerance for a spline polygon, so this only has to land points
/// on every side of a face, concave or not.
const FACE_CHAIN_SAMPLES: usize = 64;

/// The closed carrier of one chain: the region test that decides whether a
/// point lies strictly inside it.
enum Carrier {
    Circle {
        c: Vec2,
        r: f64,
    },
    Ellipse {
        c: Vec2,
        a: f64,
        b: f64,
        theta: f64,
    },
    /// A spline shell, sampled: exact algebra is not available for a cubic.
    Polygon(Vec<Vec2>),
}

impl Carrier {
    /// Strictly inside, no margin: a point right at the boundary is a contact.
    fn holds(&self, p: Vec2) -> bool {
        match *self {
            Carrier::Circle { c, r } => (p[0] - c[0]).hypot(p[1] - c[1]) < r,
            Carrier::Ellipse { c, a, b, theta } => conic_residual(c, a, b, theta, p) < 0.0,
            Carrier::Polygon(ref pts) => point_in_polygon(p, pts),
        }
    }

    /// Sample points of the shell, used to ask whether the shell lies entirely
    /// inside a face.
    fn samples(&self) -> Vec<Vec2> {
        match *self {
            Carrier::Circle { c, r } => {
                // A polygon is enough for a nested shell's sample points: it
                // is inscribed, so it under-reports by the sagitta, and the
                // nesting question only cares that a whole shell is inside.
                (0..SPLINE_CHAIN_SAMPLES)
                    .map(|k| {
                        let t = 2.0 * std::f64::consts::PI * k as f64 / SPLINE_CHAIN_SAMPLES as f64;
                        [c[0] + r * t.cos(), c[1] + r * t.sin()]
                    })
                    .collect()
            }
            Carrier::Ellipse { c, a, b, theta } => {
                let cr = radians(theta).cos();
                let sr = radians(theta).sin();
                (0..SPLINE_CHAIN_SAMPLES)
                    .map(|k| {
                        let t = 2.0 * std::f64::consts::PI * k as f64 / SPLINE_CHAIN_SAMPLES as f64;
                        let ax = a * t.cos();
                        let ay = b * t.sin();
                        [c[0] + ax * cr - ay * sr, c[1] + ax * sr + ay * cr]
                    })
                    .collect()
            }
            Carrier::Polygon(ref pts) => pts.clone(),
        }
    }

    /// True when the whole shell lies inside `face`: a nested loop, not a loop
    /// the face belongs to. Used by the material probe so a nested circle's
    /// interior cannot be mistaken for the chain that fills its container.
    fn nested_in(&self, face: &[Vec2]) -> bool {
        let samples = self.samples();
        !samples.is_empty() && samples.iter().all(|&p| point_in_polygon(p, face))
    }
}

/// The conic residual `F(p)` of an ellipse: negative inside, zero on it.
fn conic_residual(c: Vec2, a: f64, b: f64, theta: f64, p: Vec2) -> f64 {
    let cr = radians(theta).cos();
    let sr = radians(theta).sin();
    let dx = p[0] - c[0];
    let dy = p[1] - c[1];
    let xl = dx * cr + dy * sr;
    let yl = -dx * sr + dy * cr;
    // The same degenerate-semi-axis floor the conic residual uses elsewhere.
    xl * xl / (a * a).max(MIN_SEMI_AXIS_SQ) + yl * yl / (b * b).max(MIN_SEMI_AXIS_SQ) - 1.0
}

/// The loop one closed entity bounds, in the same edge vocabulary the
/// standalone surfaces use. `None` for the kinds that never close on their own
/// (lines, arcs, open splines) and for a degenerate ellipse, which the
/// standalone pass also refuses.
fn chain_loop(
    id: &str,
    e: &TopoEntity,
    splits: &HashMap<String, Vec<Split>>,
) -> Option<Vec<BoundaryEdge>> {
    match *e {
        TopoEntity::Circle { center, radius, .. } => {
            if radius <= MERGE {
                return None;
            }
            Some(super::trace::circle_arcs(center[0], center[1], radius, id))
        }
        TopoEntity::Ellipse {
            center,
            a,
            b,
            theta,
            ..
        } => {
            if a.abs() < MERGE || b.abs() < MERGE {
                return None;
            }
            Some(vec![BoundaryEdge {
                geom: EdgeGeom::Ellipse {
                    center: [center[0], center[1]],
                    a,
                    b,
                    theta: theta.unwrap_or(0.0),
                },
                id: Some(id.to_string()),
                start_vertex: None,
                end_vertex: None,
            }])
        }
        TopoEntity::Spline {
            start, c1, c2, end, ..
        } => spline_loop(id, start, c1, c2, end, splits),
        TopoEntity::FitSpline { ref curve, .. } => fit_spline_loop(id, curve, splits),
        TopoEntity::Line { .. } | TopoEntity::Arc { .. } => None,
    }
}

/// The loop a closed spline bounds, or `None` for a spline whose start and
/// end are distinct vertices (an open curve closes only together with other
/// edges).
///
/// A closed spline cannot cross itself: with the ends coincident the curve is
/// a nonnegative combination of its two control legs (`B(t) = w1*C1 + w2*C2`
/// with `w1 = 3t(1-t)^2`, `w2 = 3t^2(1-t)`), and equal values at two distinct
/// parameters force the legs to be parallel, which is a retrace rather than a
/// transversal crossing. The near-closure of a spline whose ends sit a
/// sub-merge gap apart is the same point to the merge and is rejected by
/// `bezier_self_crossing` for that reason, so there is nothing to exclude
/// here.
fn spline_loop(
    id: &str,
    start: Vec2,
    c1: Vec2,
    c2: Vec2,
    end: Vec2,
    splits: &HashMap<String, Vec<Split>>,
) -> Option<Vec<BoundaryEdge>> {
    let spl = splits.get(id)?;
    // The seed pass pushes the two endpoint splits first, in order; a merged
    // start/end pair is one vertex id, an open spline's are two.
    let (v0, v1) = (spl.first()?.1.clone(), spl.get(1)?.1.clone());
    if v0 != v1 {
        return None;
    }
    Some(vec![BoundaryEdge {
        geom: EdgeGeom::Spline { start, c1, c2, end },
        id: Some(id.to_string()),
        start_vertex: Some(v0),
        end_vertex: Some(v1),
    }])
}

/// The loop a closed fit spline bounds. Like `spline_loop`, but the chain is
/// the whole entity's, and any real split means the curve is sliced rather than
/// a single closed carrier.
fn fit_spline_loop(
    id: &str,
    curve: &FitSpline,
    splits: &HashMap<String, Vec<Split>>,
) -> Option<Vec<BoundaryEdge>> {
    let spl = splits.get(id)?;
    if spl.len() > 2 {
        return None;
    }
    let (v0, v1) = (spl.first()?.1.clone(), spl.get(1)?.1.clone());
    if v0 != v1 {
        return None;
    }
    let (poles, knots) = curve.sub_chain(curve.knots()[0], curve.knots()[curve.point_count() - 1]);
    Some(vec![BoundaryEdge {
        geom: EdgeGeom::FitSpline { poles, knots },
        id: Some(id.to_string()),
        start_vertex: Some(v0),
        end_vertex: Some(v1),
    }])
}

/// The region test of one closed entity. `None` for the kinds that never close
/// on their own (lines, arcs, open splines) and for a degenerate ellipse, which
/// the standalone pass also refuses to build a face from.
fn chain_carrier(
    id: &str,
    e: &TopoEntity,
    splits: &HashMap<String, Vec<Split>>,
) -> Option<Carrier> {
    let loop_edges = chain_loop(id, e, splits)?;
    Some(match *e {
        TopoEntity::Circle { center, radius, .. } => Carrier::Circle {
            c: center,
            r: radius,
        },
        TopoEntity::Ellipse {
            center,
            a,
            b,
            theta,
            ..
        } => Carrier::Ellipse {
            c: center,
            a,
            b,
            theta: theta.unwrap_or(0.0),
        },
        TopoEntity::Spline { .. } => Carrier::Polygon(loop_pts(&loop_edges, SPLINE_CHAIN_SAMPLES)),
        TopoEntity::FitSpline { .. } => {
            Carrier::Polygon(loop_pts(&loop_edges, SPLINE_CHAIN_SAMPLES))
        }
        TopoEntity::Line { .. } | TopoEntity::Arc { .. } => return None,
    })
}

/// The closed carriers of one classified sketch.
fn chains_of(
    circles: &[(String, TopoEntity)],
    ellipses: &[(String, TopoEntity)],
    splines: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
) -> Vec<Carrier> {
    circles
        .iter()
        .chain(ellipses)
        .chain(splines)
        .filter_map(|(id, e)| chain_carrier(id, e, splits))
        .collect()
}

/// Drop the traced faces the material rule reads as void. Every other face is
/// an area: there is no hole classification here, so a traced piece of a
/// washer's bore is a surface like a piece of its ring.
pub(super) fn split_void_faces(
    faces: Vec<SurfaceOut>,
    metas: &[FaceMeta],
    circles: &[(String, TopoEntity)],
    ellipses: &[(String, TopoEntity)],
    splines: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
    drawn: &[ClosedChain],
) -> (Vec<SurfaceOut>, Vec<SurfaceOut>) {
    let chains = chains_of(circles, ellipses, splines, splits);
    let mut material: Vec<SurfaceOut> = Vec::with_capacity(faces.len());
    let mut voids: Vec<SurfaceOut> = Vec::new();
    for (fi, face) in faces.into_iter().enumerate() {
        let Some(meta) = metas.get(fi) else {
            material.push(face);
            continue;
        };
        // A standalone loop's own shell already decided its fill.
        if !meta.traced {
            material.push(face);
            continue;
        }
        // A face on the open plane is part of the drawing's silhouette; a void
        // is enclosed by material on every side by definition.
        if meta.exterior {
            material.push(face);
            continue;
        }
        let Some(probe) = face_interior_probe(&face.boundary) else {
            // No verified interior point: keep the face rather than guess it
            // is empty.
            material.push(face);
            continue;
        };
        let face_poly = loop_pts(&face.boundary, FACE_CHAIN_SAMPLES);
        // Inside a closed carrier (a circle, ellipse or closed spline) is
        // material. A carrier wholly nested inside the face is a loop the face
        // contains (a drawn circle in its void), not a chain that fills it.
        if chains
            .iter()
            .any(|c| c.holds(probe) && !c.nested_in(&face_poly))
        {
            material.push(face);
            continue;
        }
        // Inside a drawn line/arc loop is material, unless that loop IS this
        // face's own boundary (the frame's central face is a loop too, and only
        // a loop around it can fill it) or is nested inside it.
        if drawn.iter().any(|c| {
            c.holds(probe) && c.pieces() != meta.pieces.as_slice() && !c.nested_in(&face_poly)
        }) {
            material.push(face);
            continue;
        }
        // No chain holds the face and nothing opens it to the outside: it is a
        // void the arrangement fenced off between input loops.
        voids.push(face);
    }
    (material, voids)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn circle_entity(r: f64) -> TopoEntity {
        TopoEntity::Circle {
            construction: false,
            center: [0.0, 0.0],
            radius: r,
        }
    }

    /// One traced face as the splitter sees it: a square-ish loop, big enough
    /// that the face-existence floor never matters.
    fn square_face(x0: f64, y0: f64, side: f64) -> SurfaceOut {
        let p = [
            [x0, y0],
            [x0 + side, y0],
            [x0 + side, y0 + side],
            [x0, y0 + side],
        ];
        let boundary = (0..4)
            .map(|i| BoundaryEdge {
                geom: EdgeGeom::Line {
                    start: p[i],
                    end: p[(i + 1) % 4],
                },
                id: Some("l".into()),
                start_vertex: Some(format!("_v{i}")),
                end_vertex: Some(format!("_v{}", (i + 1) % 4)),
            })
            .collect();
        SurfaceOut {
            boundary,
            face_entity_ids: vec!["l".into()],
            holes: vec![],
        }
    }

    /// Synthetic faces stand in for traced ones: no exterior side and no drawn
    /// loop of their own, so the material rule sees them as enclosed regions.
    fn traced_metas(n: usize) -> Vec<FaceMeta> {
        (0..n)
            .map(|i| FaceMeta {
                pieces: vec![2 * i, 2 * i + 1],
                exterior: false,
                traced: true,
            })
            .collect()
    }

    fn split(
        faces: Vec<SurfaceOut>,
        circles: &[(String, TopoEntity)],
    ) -> (Vec<SurfaceOut>, Vec<SurfaceOut>) {
        let metas = traced_metas(faces.len());
        let splits: HashMap<String, Vec<Split>> = HashMap::new();
        split_void_faces(faces, &metas, circles, &[], &[], &splits, &[])
    }

    #[test]
    fn a_face_inside_a_shell_is_material() {
        let circles = vec![("c".into(), circle_entity(2.0))];
        let (material, voids) = split(vec![square_face(0.5, 0.5, 0.4)], &circles);
        assert_eq!(material.len(), 1, "inside the carrier is material");
        assert!(voids.is_empty());
    }

    #[test]
    fn a_face_no_chain_encloses_is_void() {
        // The face is outside every carrier and no drawn loop holds it: the
        // material rule has nothing filling it, so it is a void rather than an
        // area. This is the curvilinear-triangle case at its simplest.
        let circles = vec![("c".into(), circle_entity(2.0))];
        let (material, voids) = split(vec![square_face(3.0, 3.0, 0.5)], &circles);
        assert!(material.is_empty(), "no chain holds it: a void");
        assert_eq!(voids.len(), 1, "the dropped face is published as a void");
    }

    #[test]
    fn a_carrier_nested_inside_the_face_does_not_fill_it() {
        // A drawn circle inside a void is a loop the face CONTAINS, not a chain
        // that fills it: the face around it stays a void, exactly as the frame's
        // centre does.
        let circles = vec![("c".into(), circle_entity(0.1))];
        let (material, voids) = split(vec![square_face(5.0, 5.0, 2.0)], &circles);
        assert!(material.is_empty(), "the nested carrier fills nothing");
        assert_eq!(voids.len(), 1);
    }

    #[test]
    fn a_sliced_washers_bore_pieces_stay_material() {
        // The overturn: the two ring pieces AND the two bore pieces are areas.
        // Nothing is separated out as a hole shell, so every face is material.
        let circles = vec![
            ("outer".into(), circle_entity(2.0)),
            ("inner".into(), circle_entity(1.0)),
        ];
        let faces = vec![
            square_face(1.0, -0.5, 0.4),  // ring half (between the circles)
            square_face(-1.4, -0.5, 0.4), // the other ring half
            square_face(0.2, -0.2, 0.4),  // a bore half (inside the inner circle)
            square_face(-0.6, -0.2, 0.4), // the other bore half
        ];
        let (material, voids) = split(faces, &circles);
        assert_eq!(material.len(), 4, "all four pieces are areas");
        assert!(voids.is_empty());
    }
}
