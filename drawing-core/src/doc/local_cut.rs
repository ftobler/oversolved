//! A local cut as the document stores it, and the closed line its border is.
//!
//! The border is kept as what the user drew, a loop of points or a rectangle.
//! Everything that needs the curve itself (the check, the cut request, the
//! outline on the screen) reads it from `curves`, so they cannot disagree.

use geom_core::curve_intersect::{bezier_self_crossing, intersect_curves, Curve};
use geom_core::fit_spline::{FitSpline, FitSplineError, MAX_FIT_POINTS};
use serde::{Deserialize, Serialize};

use crate::doc::features::Anchor;
use crate::doc::refs::Ref;

/// The area a local cut opens, in the view's own axes: model units, x right and
/// y up, from the projected model origin. A change of scale leaves it alone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CutBoundary {
    /// A smooth closed line through these points; the first is not repeated.
    Points(Vec<[f64; 2]>),
    /// Two opposite corners.
    Rect([[f64; 2]; 2]),
}

/// How deep a local cut goes. `Through` keeps a query identity and follows what
/// it names; `At` is a fixed place along the view's normal, in model units from
/// the model origin, larger towards the viewer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum CutDepth {
    Through { anchor: Anchor },
    At { depth: f64 },
}

/// A local cut: an area of a base or projected view that is cut open down to a
/// depth, while the rest of the view stays the normal projection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct LocalCutDef {
    pub view: Ref,
    pub boundary: CutBoundary,
    pub depth: CutDepth,
    /// The bodies left whole where the cut passes through them, as in a section
    /// view: body ids of a part source, instance paths of an assembly's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Vec<String>"))]
    pub uncut: Option<Vec<String>>,
    /// Where a `through` depth last was, written when the drawing is saved, so a
    /// cut that lost its target stays there. Derived, never authored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "f64"))]
    pub last: Option<f64>,
}

/// One piece of a border: the two ends of a straight line, or the four control
/// points of a Bezier curve. This is also how the cut request spells it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum BorderCurve {
    Line([[f64; 2]; 2]),
    Bezier([[f64; 2]; 4]),
}

impl BorderCurve {
    fn carrier(&self) -> Curve {
        match *self {
            Self::Line([p0, p1]) => Curve::Line { p0, p1 },
            Self::Bezier([p0, c1, c2, p3]) => Curve::Bezier { p0, c1, c2, p3 },
        }
    }

    /// The end point; every piece starts where the one before it ends.
    fn end(&self) -> [f64; 2] {
        match self {
            Self::Line(points) => points[1],
            Self::Bezier(points) => points[3],
        }
    }

    /// The points that hold the piece inside their box.
    pub fn poles(&self) -> &[[f64; 2]] {
        match self {
            Self::Line(points) => points,
            Self::Bezier(points) => points,
        }
    }
}

impl CutBoundary {
    /// The closed line as pieces in order, or the sentence that says why the
    /// boundary is not one.
    pub fn curves(&self) -> Result<Vec<BorderCurve>, String> {
        match self {
            Self::Points(points) => {
                let loop_ = FitSpline::closed(points).map_err(|error| match error {
                    FitSplineError::TooFewPoints => {
                        "The border needs at least three points.".to_string()
                    }
                    FitSplineError::TooManyPoints => {
                        format!("The border has more than {MAX_FIT_POINTS} points.")
                    }
                    FitSplineError::CoincidentPoints(..) => {
                        "Two neighbouring border points lie on each other.".to_string()
                    }
                    _ => "The border has a point that is not finite.".to_string(),
                })?;
                let curves: Vec<BorderCurve> = (0..loop_.piece_count())
                    .map(|piece| BorderCurve::Bezier(loop_.piece(piece)))
                    .collect();
                if crosses_itself(&curves) {
                    return Err("The border crosses itself.".to_string());
                }
                if is_flat(&curves) {
                    return Err(NO_AREA.to_string());
                }
                Ok(curves)
            }
            Self::Rect([a, b]) => {
                if a.iter().chain(b).any(|value| !value.is_finite()) {
                    return Err("The border has a point that is not finite.".to_string());
                }
                if a[0] == b[0] || a[1] == b[1] {
                    return Err(NO_AREA.to_string());
                }
                let corners = [*a, [b[0], a[1]], *b, [a[0], b[1]]];
                Ok((0..4)
                    .map(|i| BorderCurve::Line([corners[i], corners[(i + 1) % 4]]))
                    .collect())
            }
        }
    }

    /// The points a border is shaped by: the loop's own, or a rectangle's four
    /// corners from the first one round.
    pub fn handles(&self) -> Vec<[f64; 2]> {
        match self {
            Self::Points(points) => points.clone(),
            Self::Rect([a, b]) => vec![*a, [b[0], a[1]], *b, [a[0], b[1]]],
        }
    }
}

const NO_AREA: &str = "The border encloses no area.";

/// The longer side of the box around a chain's control points.
fn extent(curves: &[BorderCurve]) -> f64 {
    let mut low = [f64::MAX; 2];
    let mut high = [f64::MIN; 2];
    for point in curves.iter().flat_map(BorderCurve::poles) {
        for axis in 0..2 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    (high[0] - low[0]).max(high[1] - low[1])
}

/// Points on one line close to a curve that runs back over itself: nothing
/// crosses, and nothing is enclosed. The area under each Bezier piece is exact
/// in its control points.
fn is_flat(curves: &[BorderCurve]) -> bool {
    let cross = |a: [f64; 2], b: [f64; 2]| a[0] * b[1] - a[1] * b[0];
    // Taken from the first point, so a border far from the origin does not lose
    // its area to rounding.
    let from = curves[0].poles()[0];
    let area: f64 = curves
        .iter()
        .map(|curve| {
            let local = |point: &[f64; 2]| [point[0] - from[0], point[1] - from[1]];
            match curve {
                BorderCurve::Line([a, b]) => cross(local(a), local(b)) / 2.0,
                BorderCurve::Bezier([a, b, c, d]) => {
                    let [a, b, c, d] = [local(a), local(b), local(c), local(d)];
                    (6.0 * cross(a, b)
                        + 3.0 * cross(a, c)
                        + cross(a, d)
                        + 3.0 * cross(b, c)
                        + 3.0 * cross(b, d)
                        + 6.0 * cross(c, d))
                        / 20.0
                }
            }
        })
        .sum();
    area.abs() <= extent(curves).powi(2) * 1e-6
}

/// Whether a closed chain meets itself anywhere but where one piece runs into
/// the next.
fn crosses_itself(curves: &[BorderCurve]) -> bool {
    let count = curves.len();
    let near = (extent(curves) * 1e-6).max(1e-5);
    for (i, curve) in curves.iter().enumerate() {
        if let BorderCurve::Bezier(points) = curve {
            if bezier_self_crossing(points).is_some() {
                return true;
            }
        }
        for (j, other) in curves.iter().enumerate().skip(i + 1) {
            // In a loop of three every piece has two neighbours, so both ends
            // are looked at.
            let mut joints = Vec::new();
            if j == i + 1 {
                joints.push(curve.end());
            }
            if i == 0 && j == count - 1 {
                joints.push(other.end());
            }
            let crossed = intersect_curves(&curve.carrier(), &other.carrier())
                .iter()
                .any(|hit| {
                    !joints.iter().any(|joint| {
                        (hit.point[0] - joint[0]).hypot(hit.point[1] - joint[1]) <= near
                    })
                });
            if crossed {
                return true;
            }
        }
    }
    false
}
