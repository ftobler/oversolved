//! A local cut as the document stores it, and the straight border it traces.
//!
//! The border is the corners the user drew, joined in order by straight lines.
//! Everything that needs it (the check, the cut request, the outline on the
//! screen) reads the same corner list, so they cannot disagree.

use serde::{Deserialize, Serialize};

use crate::doc::refs::Ref;

/// How many corners a border may have. The same cap as a fit spline's points,
/// so a free polygon cannot grow into an unbounded cut tool.
pub const MAX_CORNERS: usize = 64;

/// The longest side of the box around a border's corners.
pub fn extent(points: &[[f64; 2]]) -> f64 {
    let mut low = [f64::MAX; 2];
    let mut high = [f64::MIN; 2];
    for point in points {
        for axis in 0..2 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    (high[0] - low[0]).max(high[1] - low[1])
}

/// A local cut: an area of a base or projected view cut open down to a depth
/// behind the part's nearest point to the viewer, while the rest of the view
/// stays the normal projection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct LocalCutDef {
    pub view: Ref,
    /// The corners of the border, in the view's own axes: model units, x right
    /// and y up, from the projected model origin. A change of scale leaves them
    /// alone.
    pub boundary: Vec<[f64; 2]>,
    /// How far behind the front of the part the cut goes, in model units,
    /// greater than zero and finite.
    pub depth: f64,
    /// The bodies left whole where the cut passes through them, as in a section
    /// view: body ids of a part source, instance paths of an assembly's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Vec<String>"))]
    pub uncut: Option<Vec<String>>,
}

const NO_AREA: &str = "The border encloses no area.";
const NOT_FINITE: &str = "The border has a point that is not finite.";
const TOO_FEW: &str = "The border needs at least three points.";
const COINCIDENT: &str = "Two neighbouring border points lie on each other.";
const CROSSING: &str = "The border crosses itself.";

/// The closed border as straight edges in order, or the sentence that says why
/// the corners are not one.
pub fn border_edges(points: &[[f64; 2]]) -> Result<Vec<[[f64; 2]; 2]>, String> {
    if points.iter().flatten().any(|value| !value.is_finite()) {
        return Err(NOT_FINITE.to_string());
    }
    if points.len() < 3 {
        return Err(TOO_FEW.to_string());
    }
    if points.len() > MAX_CORNERS {
        return Err(format!("The border has more than {MAX_CORNERS} points."));
    }
    let count = points.len();
    for index in 0..count {
        let next = points[(index + 1) % count];
        if points[index] == next {
            return Err(COINCIDENT.to_string());
        }
    }
    let edges: Vec<[[f64; 2]; 2]> = (0..count)
        .map(|index| [points[index], points[(index + 1) % count]])
        .collect();
    if crosses_itself(points, extent(points)) {
        return Err(CROSSING.to_string());
    }
    if is_flat(points) {
        return Err(NO_AREA.to_string());
    }
    Ok(edges)
}

fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}

fn orient(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    cross(sub(b, a), sub(c, a))
}

fn on_segment(a: [f64; 2], b: [f64; 2], p: [f64; 2], eps: f64) -> bool {
    p[0] >= a[0].min(b[0]) - eps
        && p[0] <= a[0].max(b[0]) + eps
        && p[1] >= a[1].min(b[1]) - eps
        && p[1] <= a[1].max(b[1]) + eps
}

/// Whether two segments meet anywhere, ends and overlaps included.
fn segments_meet(
    a: [f64; 2],
    b: [f64; 2],
    c: [f64; 2],
    d: [f64; 2],
    length_eps: f64,
    area_eps: f64,
) -> bool {
    let [o1, o2, o3, o4] = [
        orient(a, b, c),
        orient(a, b, d),
        orient(c, d, a),
        orient(c, d, b),
    ];
    let zero = |value: f64| value.abs() <= area_eps;
    if ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0))
        && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
    {
        return true;
    }
    (zero(o1) && on_segment(a, b, c, length_eps))
        || (zero(o2) && on_segment(a, b, d, length_eps))
        || (zero(o3) && on_segment(c, d, a, length_eps))
        || (zero(o4) && on_segment(c, d, b, length_eps))
}

/// Whether a closed chain of straight edges meets itself anywhere but where
/// one edge runs into the next. Work is relative to the first corner so a
/// far-off border does not lose its orientation sign to rounding.
fn crosses_itself(points: &[[f64; 2]], extent: f64) -> bool {
    let origin = points[0];
    let local: Vec<[f64; 2]> = points.iter().map(|point| sub(*point, origin)).collect();
    let edges: Vec<[[f64; 2]; 2]> = (0..local.len())
        .map(|index| [local[index], local[(index + 1) % local.len()]])
        .collect();
    let length_eps = (extent * 1e-9).max(1e-12);
    let area_eps = (length_eps * extent).max(1e-24);
    let count = edges.len();
    for (i, edge) in edges.iter().enumerate() {
        for (j, other) in edges.iter().enumerate().skip(i + 1) {
            if j == i + 1 || (i == 0 && j == count - 1) {
                continue;
            }
            if segments_meet(edge[0], edge[1], other[0], other[1], length_eps, area_eps) {
                return true;
            }
        }
    }
    false
}

/// Points on one line enclose nothing. Taken from the first corner so a border
/// far from the origin does not lose its area to rounding.
fn is_flat(points: &[[f64; 2]]) -> bool {
    let from = points[0];
    let area: f64 = points
        .iter()
        .zip(points.iter().cycle().skip(1))
        .take(points.len())
        .map(|(a, b)| cross(sub(*a, from), sub(*b, from)))
        .sum::<f64>()
        .abs()
        / 2.0;
    area <= extent(points).powi(2) * 1e-6
}
