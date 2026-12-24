//! The outlines a view knows in closed form: the two rulings of a cylinder or
//! cone, and a sphere's circle.
//!
//! An outline anchor stores one extreme of its face (`x_min`, ...). For a face
//! with an axis that extreme names a ruling by the side of the projected axis
//! it lies on. [`Rulings`] holds the mapping in both directions, so what a
//! click names and what the stored anchor resolves to cannot disagree.

use crate::doc::features::Extreme;
use crate::frames::ViewFrame;
use crate::projection::{Curve2d, EdgeGeom, Projection, Segment, SurfaceFacts, Vec3};

use super::anchor::{
    edge_on, face_on, line_between, midpoint, normalised2, outline, project, sweep_of, AnchorClass,
    AnchorGeometry, Circle2, Line2, FACE_ON_TOL_RAD,
};
use super::model::{
    add3, cross, dot, length3, lift_at, line3_between, midpoint3, normalised, projected_direction,
    scale3, sub3, Circle3, Depth3, Line3, Model3,
};

/// Coincidence of a rim with the face it bounds, in model units.
const ON_FACE: f64 = 1e-6;

/// The side of the projected axis a ruling is on, along [`Rulings::across`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Side {
    Negative,
    Positive,
}

impl Side {
    fn of(offset: f64) -> Self {
        if offset < 0.0 {
            Self::Negative
        } else {
            Self::Positive
        }
    }

    fn sign(self) -> f64 {
        match self {
            Self::Negative => -1.0,
            Self::Positive => 1.0,
        }
    }
}

/// A cylinder's or cone's axis as a view sees it, which sorts its outline
/// pieces into the two rulings.
struct Rulings {
    /// The face's reference circle: its centre, unit axis and radius.
    origin: Vec3,
    axis: Vec3,
    radius: f64,
    centre: [f64; 2],
    /// One model unit along the axis, projected.
    along: [f64; 2],
    /// The unit direction across the projected axis.
    across: [f64; 2],
}

impl Rulings {
    /// `None` for a face without rulings, or one seen along its axis.
    fn of(frame: ViewFrame, facts: &SurfaceFacts) -> Option<Self> {
        let (SurfaceFacts::Cylinder {
            origin,
            axis,
            radius,
        }
        | SurfaceFacts::Cone {
            origin,
            axis,
            radius,
            ..
        }) = facts
        else {
            return None;
        };
        if face_on(*axis, frame.n) {
            return None;
        }
        let axis = normalised(*axis)?;
        let along = projected_direction(frame, axis);
        Some(Self {
            origin: *origin,
            axis,
            radius: *radius,
            centre: project(frame, *origin),
            along,
            across: normalised2([-along[1], along[0]])?,
        })
    }

    fn side_at(&self, point: [f64; 2]) -> Side {
        Side::of(
            (point[0] - self.centre[0]) * self.across[0]
                + (point[1] - self.centre[1]) * self.across[1],
        )
    }

    /// The ruling an extreme names, or `None` when both rulings run along that
    /// sheet axis and neither is its extreme.
    fn side_named(&self, extreme: Extreme) -> Option<Side> {
        let across = self.across[extreme.axis()];
        (across.abs() > FACE_ON_TOL_RAD).then(|| Side::of(across * extreme.sign()))
    }

    /// The extreme a ruling is stored as, on the sheet axis that tells the two
    /// rulings apart best.
    fn extreme_of(&self, side: Side) -> Extreme {
        let horizontal = self.across[0].abs() >= self.across[1].abs();
        let toward = self.across[usize::from(!horizontal)] * side.sign();
        match (horizontal, toward < 0.0) {
            (true, true) => Extreme::XMin,
            (true, false) => Extreme::XMax,
            (false, true) => Extreme::YMin,
            (false, false) => Extreme::YMax,
        }
    }

    /// The two ends of everything drawn on one ruling, hidden pieces included,
    /// so the answer does not depend on which piece was clicked.
    fn drawn_ends(
        &self,
        projection: &Projection,
        face_index: usize,
        side: Side,
    ) -> Option<[[f64; 2]; 2]> {
        let reach = |point: [f64; 2]| point[0] * self.along[0] + point[1] * self.along[1];
        let mut ends: Option<[[f64; 2]; 2]> = None;
        for points in projection
            .segments
            .iter()
            .filter(|segment| segment.source_kind == 1 && segment.source as usize == face_index)
            .filter_map(|segment| straight_points(&segment.curve))
            .filter(|[first, last]| self.side_at(midpoint(*first, *last)) == side)
        {
            for point in points {
                ends = Some(match ends {
                    None => [point, point],
                    Some([low, high]) => [
                        if reach(point) < reach(low) {
                            point
                        } else {
                            low
                        },
                        if reach(point) > reach(high) {
                            point
                        } else {
                            high
                        },
                    ],
                });
            }
        }
        ends.filter(|[low, high]| line_between(*low, *high).is_some())
    }
}

/// The ends of a piece that draws as a line. A polygonal view may report a
/// ruling as a polyline.
fn straight_points(curve: &Curve2d) -> Option<[[f64; 2]; 2]> {
    match curve {
        Curve2d::Line { p0, p1 } => Some([*p0, *p1]),
        Curve2d::Polyline { points } => Some([*points.first()?, *points.last()?]),
        Curve2d::Arc { .. } | Curve2d::Ellipse { .. } => None,
    }
}

/// The extreme one outline piece names wherever it is clicked: the side of its
/// ruling, or the one canonical extreme of a sphere, whose outline is a single
/// element. `None` when the piece's face has no closed form, so the click
/// decides.
pub(crate) fn piece_extreme(
    projection: &Projection,
    frame: ViewFrame,
    segment: &Segment,
) -> Option<Extreme> {
    if segment.source_kind != 1 {
        return None;
    }
    let facts = &projection.faces.get(segment.source as usize)?.facts;
    if matches!(facts, SurfaceFacts::Sphere { .. }) {
        return Some(Extreme::XMin);
    }
    let rulings = Rulings::of(frame, facts)?;
    let [first, last] = straight_points(&segment.curve)?;
    Some(rulings.extreme_of(rulings.side_at(midpoint(first, last))))
}

/// A face's outline in closed form, or `None` when only its drawn pieces can
/// answer the extreme.
pub(super) fn closed_form(
    projection: &Projection,
    frame: ViewFrame,
    face_index: usize,
    extreme: Extreme,
) -> Option<AnchorGeometry> {
    let facts = &projection.faces[face_index].facts;
    if let SurfaceFacts::Sphere { origin, radius, .. } = facts {
        let drawn = projection
            .segments
            .iter()
            .any(|segment| segment.source_kind == 1 && segment.source as usize == face_index);
        return drawn.then(|| sphere(projection, frame, face_index, *origin, *radius));
    }
    let rulings = Rulings::of(frame, facts)?;
    let side = rulings.side_named(extreme)?;
    Some(ruling(projection, frame, face_index, &rulings, side))
}

/// A sphere's silhouette is a full circle in every view, however much of it is
/// drawn.
fn sphere(
    projection: &Projection,
    frame: ViewFrame,
    face_index: usize,
    origin: Vec3,
    radius: f64,
) -> AnchorGeometry {
    let centre = project(frame, origin);
    AnchorGeometry {
        point: centre,
        line: None,
        circle: Some(Circle2 { centre, radius }),
        arc_span: None,
        span: None,
        axis: None,
        body: projection.faces[face_index].body,
        face: Some(face_index),
        class: AnchorClass::Outline,
        thread: None,
        model: Model3 {
            point: origin,
            line: None,
            span: None,
            circle: Some(Circle3 {
                centre: origin,
                radius,
                axis: frame.n,
            }),
            depth: Depth3::Known,
        },
    }
}

/// One ruling as a line over its drawn extent. HLR can drop a ruling that
/// falls on a seam; then only its analytic point is left.
fn ruling(
    projection: &Projection,
    frame: ViewFrame,
    face_index: usize,
    rulings: &Rulings,
    side: Side,
) -> AnchorGeometry {
    let facts = &projection.faces[face_index].facts;
    let is_cylinder = matches!(facts, SurfaceFacts::Cylinder { .. });
    // A cylinder's ruling is exact at any lean; a cone's reference circle
    // touches its silhouette only with the axis in the view plane.
    let exact = is_cylinder || edge_on(rulings.axis, frame.n);
    let offset = side.sign() * rulings.radius;
    let on_circle = [
        rulings.centre[0] + offset * rulings.across[0],
        rulings.centre[1] + offset * rulings.across[1],
    ];
    // `n x axis` projects onto `across` with the same sign, so the same signed
    // offset lands on the ruling that draws on this side.
    let on_circle3 = normalised(cross(frame.n, rulings.axis))
        .filter(|_| exact)
        .map_or_else(
            || lift_at(frame, on_circle, 0.0),
            |across| add3(rulings.origin, scale3(across, offset)),
        );
    let mut geometry = AnchorGeometry {
        point: on_circle,
        line: None,
        circle: None,
        arc_span: None,
        span: None,
        axis: None,
        body: projection.faces[face_index].body,
        face: Some(face_index),
        class: AnchorClass::Outline,
        thread: None,
        model: Model3 {
            point: on_circle3,
            line: None,
            span: None,
            circle: None,
            depth: if exact {
                Depth3::Known
            } else {
                Depth3::Unknown
            },
        },
    };
    let Some(ends) = rulings.drawn_ends(projection, face_index, side) else {
        return geometry;
    };
    if is_cylinder {
        // The pieces say how far the ruling is drawn; where it lies comes from
        // the face table, so two parallel cylinders have parallel outlines.
        let length2 = rulings.along[0] * rulings.along[0] + rulings.along[1] * rulings.along[1];
        let span3 = ends.map(|end| {
            let reach = (end[0] - on_circle[0]) * rulings.along[0]
                + (end[1] - on_circle[1]) * rulings.along[1];
            add3(on_circle3, scale3(rulings.axis, reach / length2))
        });
        let span = span3.map(|end| project(frame, end));
        geometry.line = normalised2(rulings.along).map(|dir| Line2 {
            point: span[0],
            dir,
        });
        geometry.span = Some(span);
        geometry.model.line = Some(Line3 {
            point: span3[0],
            dir: rulings.axis,
        });
        geometry.model.span = Some(span3);
        // Extension lines start at the drawn geometry.
        geometry.point = midpoint(span[0], span[1]);
        geometry.model.point = midpoint3(span3[0], span3[1]);
    } else {
        // The point stays on the reference circle, where the two rulings are
        // one named diameter apart; between the drawn ends it would be the
        // width at whatever height HLR drew.
        let depth = if exact {
            dot(rulings.origin, frame.n)
        } else {
            0.0
        };
        let span3 = ends.map(|end| lift_at(frame, end, depth));
        geometry.line = line_between(ends[0], ends[1]);
        geometry.span = Some(ends);
        geometry.model.line = line3_between(span3[0], span3[1]);
        geometry.model.span = Some(span3);
    }
    geometry
}

/// The outline extremes of a face worth offering: the wanted one, or without a
/// wish every distinct ruling (one extreme for any other face), each only when
/// the face has it.
pub(super) fn offered(
    projection: &Projection,
    frame: ViewFrame,
    face_index: usize,
    query: &str,
    instance: Option<&str>,
    scale: f64,
    wanted: Option<Extreme>,
) -> Vec<(Extreme, AnchorGeometry)> {
    let rulings = Rulings::of(frame, &projection.faces[face_index].facts);
    let has = |extreme: Extreme| {
        let named = rulings
            .as_ref()
            .and_then(|rulings| Some((rulings, rulings.side_named(extreme)?)));
        // An undrawn ruling is real on a face that goes all the way round (HLR
        // dropped it with the seam) and absent on a rounded end.
        let real = named.is_none_or(|(rulings, side)| {
            rulings.drawn_ends(projection, face_index, side).is_some()
                || goes_all_round(projection, frame, face_index, rulings)
        });
        real.then(|| outline(projection, frame, query, extreme, scale, instance).geometry)
            .flatten()
            .map(|geometry| (extreme, geometry))
    };
    match (wanted, &rulings) {
        (Some(extreme), _) => has(extreme).into_iter().collect(),
        (None, Some(rulings)) => {
            let mut sides = [Side::Negative, Side::Positive].map(|side| rulings.extreme_of(side));
            sides.sort_by(|a, b| a.sign().total_cmp(&b.sign()));
            sides.into_iter().filter_map(has).collect()
        }
        (None, None) => [Extreme::XMin, Extreme::XMax, Extreme::YMin, Extreme::YMax]
            .into_iter()
            .find_map(has)
            .into_iter()
            .collect(),
    }
}

/// Whether a full circle edge of the body rims this face, which shows the face
/// has both of its rulings. The rim has to sit where a drawn ruling ends, or
/// another boss of the same radius on the same axis would pass for it. A cone
/// leaning out of the view plane draws its ends elsewhere and is not proven.
fn goes_all_round(
    projection: &Projection,
    frame: ViewFrame,
    face_index: usize,
    rulings: &Rulings,
) -> bool {
    let face = &projection.faces[face_index];
    let taper = match &face.facts {
        SurfaceFacts::Cone { semi_angle, .. } => semi_angle.tan().abs(),
        _ => 0.0,
    };
    let reach = |point: [f64; 2]| {
        (point[0] - rulings.centre[0]) * rulings.along[0]
            + (point[1] - rulings.centre[1]) * rulings.along[1]
    };
    let ends: Vec<f64> = [Side::Negative, Side::Positive]
        .into_iter()
        .filter_map(|side| rulings.drawn_ends(projection, face_index, side))
        .flatten()
        .map(reach)
        .collect();
    projection.edges.iter().any(|edge| {
        let EdgeGeom::Circle {
            center,
            radius,
            axis,
            angle_start,
            angle_end,
            ..
        } = &edge.geom
        else {
            return false;
        };
        let from_origin = sub3(*center, rulings.origin);
        let height = dot(from_origin, rulings.axis);
        let rim = reach(project(frame, *center));
        let off_axis = length3(sub3(from_origin, scale3(rulings.axis, height)));
        edge.body == face.body
            && sweep_of(*angle_start, *angle_end) >= std::f64::consts::TAU - 1e-9
            && face_on(*axis, rulings.axis)
            && off_axis <= ON_FACE
            && ends.iter().any(|end| (end - rim).abs() <= ON_FACE)
            && ((radius - rulings.radius).abs() - height.abs() * taper).abs() <= ON_FACE
    })
}
