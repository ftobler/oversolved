//! Where an extension line starts: clear of the measured element, not only of
//! the point on it that is measured. Beside a rim or along an edge a gap to the
//! point alone would print the extension line over the element itself.

use std::f64::consts::TAU;

use crate::layout::Placement;
use crate::projection::{Projection, SurfaceFacts};
use crate::style::{EXTENSION_GAP_MM, EXTENSION_OVERSHOOT_MM};

use super::anchor::{normalised2, AnchorClass, AnchorGeometry};

/// How far off a circle a point may lie and still be on its rim, in sheet
/// millimetres. A circle's centre is measured as a point.
const ON_RIM_MM: f64 = 1e-3;

/// How far an element may lean off its extension line and still print under
/// it: a tenth of a millimetre over 100 mm, less than a line is wide.
const ALONG_TOL_RAD: f64 = 1e-3;

/// What a dimension measures at one end of its dimension line, as it draws.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) enum Element {
    /// Nothing the extension line could run into beyond the point.
    #[default]
    Point,
    /// A face-on circle, or the counter-clockwise `span` drawn of it.
    Circle {
        centre: [f64; 2],
        radius: f64,
        span: Option<(f64, f64)>,
    },
    /// A straight element between its drawn ends.
    Line([[f64; 2]; 2]),
}

impl Element {
    /// The element of `view`, measured together with `other`. HLR drops a
    /// bore's ruling that falls on its seam, which then reaches as far as the
    /// drawn ruling across from it. Only a cylinder's two rulings are parallel:
    /// a cone's would be placed at the slant of the wrong side.
    pub(super) fn beside(
        view: &AnchorGeometry,
        other: &AnchorGeometry,
        projection: Option<&Projection>,
    ) -> Self {
        let element = Self::of(view);
        let one_cylinder = view.class == AnchorClass::Outline
            && other.class == AnchorClass::Outline
            && view.face == other.face
            && projection
                .zip(view.face)
                .and_then(|(projection, face)| projection.faces.get(face))
                .is_some_and(|face| matches!(face.facts, SurfaceFacts::Cylinder { .. }));
        let (Self::Point, true, Some(ends), Some(line)) =
            (element, one_cylinder, other.span, other.line)
        else {
            return element;
        };
        let apart = [view.point[0] - ends[0][0], view.point[1] - ends[0][1]];
        let along = apart[0] * line.dir[0] + apart[1] * line.dir[1];
        let across = [
            apart[0] - along * line.dir[0],
            apart[1] - along * line.dir[1],
        ];
        Self::Line(ends.map(|end| [end[0] + across[0], end[1] + across[1]]))
    }

    fn of(view: &AnchorGeometry) -> Self {
        match (view.circle, view.span) {
            (Some(circle), _) => Self::Circle {
                centre: circle.centre,
                radius: circle.radius,
                span: view.arc_span,
            },
            (None, Some(ends)) => Self::Line(ends),
            (None, None) => Self::Point,
        }
    }

    pub(super) fn on_sheet(self, placement: &Placement) -> Self {
        match self {
            Self::Point => Self::Point,
            Self::Circle {
                centre,
                radius,
                span,
            } => Self::Circle {
                centre: placement.model_to_sheet(centre),
                radius: radius * placement.scale,
                span,
            },
            Self::Line(ends) => Self::Line(ends.map(|end| placement.model_to_sheet(end))),
        }
    }
}

/// Where the extension line along `dir` leaves `element`, before its gap. None
/// when the dimension line at `dimension` meets an element that runs along it.
pub(super) fn leaves(
    object: [f64; 2],
    element: Element,
    dimension: [f64; 2],
    dir: [f64; 2],
) -> Option<[f64; 2]> {
    match element {
        Element::Line(ends) if runs_along(ends, dir) => nearest_end(ends, dimension, dir),
        _ => Some(object),
    }
}

/// The extension line, along `dir` in either sense, from the measured point
/// `object` of `element` to its dimension line at `dimension`, all on the
/// sheet. None when there is nothing to bridge: the dimension line meets the
/// point, or an element that runs along the extension line itself.
pub(super) fn extension_line(
    object: [f64; 2],
    element: Element,
    dimension: [f64; 2],
    dir: [f64; 2],
) -> Option<[[f64; 2]; 2]> {
    let from = leaves(object, element, dimension, dir)?;
    let run = [dimension[0] - from[0], dimension[1] - from[1]];
    let toward = normalised2(run)?;
    let gap = match element {
        Element::Circle {
            centre,
            radius,
            span,
        } => rim_gap(from, toward, centre, radius, span),
        Element::Point | Element::Line(_) => EXTENSION_GAP_MM,
    };
    let end = run[0].hypot(run[1]) + EXTENSION_OVERSHOOT_MM;
    let at = |station: f64| [from[0] + toward[0] * station, from[1] + toward[1] * station];
    Some([at(visible_gap(gap, end)), at(end)])
}

/// The gap an extension of `length` from its element really leaves: at least
/// half of it stays, so a dimension close to its element keeps a visible one.
pub(super) fn visible_gap(gap: f64, length: f64) -> f64 {
    gap.min(length * 0.5)
}

fn runs_along(ends: [[f64; 2]; 2], dir: [f64; 2]) -> bool {
    let run = [ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]];
    normalised2(run).is_some_and(|run| (run[0] * dir[1] - run[1] * dir[0]).abs() <= ALONG_TOL_RAD)
}

/// The end of a line along `dir` that is nearest to the dimension line at
/// `dimension`, or None when the dimension line stands beside the line.
fn nearest_end(ends: [[f64; 2]; 2], dimension: [f64; 2], dir: [f64; 2]) -> Option<[f64; 2]> {
    let station =
        |point: [f64; 2]| (point[0] - dimension[0]) * dir[0] + (point[1] - dimension[1]) * dir[1];
    let [low, high] = if station(ends[0]) <= station(ends[1]) {
        ends
    } else {
        [ends[1], ends[0]]
    };
    if station(low) > 1e-9 {
        Some(low)
    } else if station(high) < -1e-9 {
        Some(high)
    } else {
        None
    }
}

/// How far a line leaving a rim point along the unit `toward` runs until it is
/// clear of what is drawn of the rim.
fn rim_gap(
    from: [f64; 2],
    toward: [f64; 2],
    centre: [f64; 2],
    radius: f64,
    span: Option<(f64, f64)>,
) -> f64 {
    let radial = [from[0] - centre[0], from[1] - centre[1]];
    if (radial[0].hypot(radial[1]) - radius).abs() > ON_RIM_MM {
        return EXTENSION_GAP_MM;
    }
    // At station t the line is |radial + t toward| from the centre. It is clear
    // outside at `radius + gap`, or before that inside at `radius - gap` when
    // it runs deep enough into the circle.
    let outward = radial[0] * toward[0] + radial[1] * toward[1];
    let reaches = |distance: f64| outward * outward + distance * distance - radius * radius;
    let inner = reaches(radius - EXTENSION_GAP_MM);
    let clear = if outward < 0.0 && radius > EXTENSION_GAP_MM && inner >= 0.0 {
        -outward - inner.sqrt()
    } else {
        -outward + reaches(radius + EXTENSION_GAP_MM).sqrt()
    };
    let Some((start, end)) = span else {
        return clear;
    };
    let angle = (radial[1] + toward[1] * clear).atan2(radial[0] + toward[0] * clear);
    if (angle - start).rem_euclid(TAU) <= end - start {
        return clear;
    }
    // The arc ends before that, so its end is the last of it to clear. An end
    // behind the point, or the point itself, asks for no more than the gap.
    [start, end]
        .into_iter()
        .filter_map(|angle| {
            let end = [
                radius * angle.cos() - radial[0],
                radius * angle.sin() - radial[1],
            ];
            let along = end[0] * toward[0] + end[1] * toward[1];
            let off = end[0] * toward[1] - end[1] * toward[0];
            let rest = EXTENSION_GAP_MM * EXTENSION_GAP_MM - off * off;
            (along > 0.0 && along < clear && rest >= 0.0).then(|| along + rest.sqrt())
        })
        .fold(EXTENSION_GAP_MM, f64::max)
}
