//! The space a dimension label takes on the sheet, and the circle or ellipse a
//! radial dimension lands on.
//!
//! Both are pure sheet geometry: `draw.rs` places lines around them so no
//! dimension line, leader or arc runs through its own text, and the tests read
//! the same boxes back to prove it.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::style;

use super::Label;

/// The share of a text height kept below the baseline for descenders; the
/// label box includes it so a line under the text clears `g`, `p` and `y`.
pub(crate) const DESCENDER: f64 = 0.25;

/// The clear gap between a line and the label standing above or below it.
const LIFT_CLEARANCE_MM: f64 = style::DIM_TEXT_HEIGHT_MM * 0.25;

/// The gap between a label and a line that stops at it: an ANSI break, the end
/// of an ISO leader past its text, the end of an ANSI landing.
pub(crate) const LABEL_GAP_MM: f64 = 1.0;

/// The tolerance or limit text starts this far after the main value.
const STACK_GAP_MM: f64 = 0.5;

/// Where a label sits against the line through its text point.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Lift {
    /// Clear of the line on the reading frame's up side (ISO).
    Above,
    /// Clear of the line on the down side: an ISO angle text read upside the
    /// vertex.
    Below,
    /// Centred across the line, which is broken or ends beside it (ANSI).
    Centred,
}

/// One line of label text: its baseline start, height and body.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct LabelText {
    pub at: [f64; 2],
    pub height: f64,
    pub body: String,
}

/// A dimension label laid out along `angle`: the main value centred on the
/// text point along its reading direction, any tolerance or limit text after
/// it, and the rectangle the whole of it covers.
#[derive(Clone, Debug)]
pub(crate) struct LabelBox {
    pub angle: f64,
    pub dir: [f64; 2],
    pub up: [f64; 2],
    /// The main value's baseline start; the box's along-coordinates start
    /// here.
    pub baseline: [f64; 2],
    /// The whole label's width along `dir`, stacked text included.
    pub width: f64,
    /// The box's extent across, below (negative) and above the baseline.
    pub bottom: f64,
    pub top: f64,
    pub texts: Vec<LabelText>,
}

impl LabelBox {
    pub(crate) fn new(centre: [f64; 2], label: &Label, angle: f64, lift: Lift) -> Self {
        let height = style::DIM_TEXT_HEIGHT_MM;
        let small = height * style::TOLERANCE_TEXT_SCALE;
        let main_width = text::width(&label.main, height);
        let dir = [angle.cos(), angle.sin()];
        let up = [-angle.sin(), angle.cos()];
        // Each part relative to the main baseline start: (along, across,
        // height, body). An inline symmetric tolerance shares the baseline; a
        // deviation or limit pair stacks around it.
        let stack_at = main_width + STACK_GAP_MM;
        let mut parts: Vec<(f64, f64, f64, &str)> = Vec::new();
        if !label.main.is_empty() {
            parts.push((0.0, 0.0, height, &label.main));
        }
        if let Some(inline) = label.suffix.as_deref().filter(|body| !body.is_empty()) {
            parts.push((stack_at, 0.0, small, inline));
        }
        if let Some(above) = label.above.as_deref().filter(|body| !body.is_empty()) {
            parts.push((stack_at, small * 0.2, small, above));
        }
        if let Some(below) = label.below.as_deref().filter(|body| !body.is_empty()) {
            parts.push((stack_at, -small * 1.3, small, below));
        }
        let mut width = main_width;
        let mut bottom = -height * DESCENDER;
        let mut top = height;
        for (along, across, size, body) in &parts {
            width = width.max(along + text::width(body, *size));
            bottom = bottom.min(across - size * DESCENDER);
            top = top.max(across + size);
        }
        let shift = match lift {
            Lift::Above => LIFT_CLEARANCE_MM - bottom,
            Lift::Below => -(LIFT_CLEARANCE_MM + top),
            Lift::Centred => -(top + bottom) * 0.5,
        };
        let baseline = [
            centre[0] - dir[0] * main_width * 0.5 + up[0] * shift,
            centre[1] - dir[1] * main_width * 0.5 + up[1] * shift,
        ];
        let texts = parts
            .iter()
            .map(|(along, across, size, body)| LabelText {
                at: [
                    baseline[0] + dir[0] * along + up[0] * across,
                    baseline[1] + dir[1] * along + up[1] * across,
                ],
                height: *size,
                body: body.to_string(),
            })
            .collect();
        Self {
            angle,
            dir,
            up,
            baseline,
            width,
            bottom,
            top,
            texts,
        }
    }

    /// The four corners of the rectangle the label covers.
    pub(crate) fn corners(&self) -> [[f64; 2]; 4] {
        let point = |along: f64, across: f64| {
            [
                self.baseline[0] + self.dir[0] * along + self.up[0] * across,
                self.baseline[1] + self.dir[1] * along + self.up[1] * across,
            ]
        };
        [
            point(0.0, self.bottom),
            point(self.width, self.bottom),
            point(self.width, self.top),
            point(0.0, self.top),
        ]
    }

    /// The label's extent along the unit `direction` from `origin`: the least
    /// and greatest station of its corners.
    pub(crate) fn span_along(&self, origin: [f64; 2], direction: [f64; 2]) -> (f64, f64) {
        self.corners()
            .iter()
            .map(|corner| {
                (corner[0] - origin[0]) * direction[0] + (corner[1] - origin[1]) * direction[1]
            })
            .fold(
                (f64::INFINITY, f64::NEG_INFINITY),
                |(low, high), station| (low.min(station), high.max(station)),
            )
    }

    /// Where the infinite line through `origin` along the unit `direction`
    /// enters and leaves the label's rectangle grown by `margin` on every
    /// side, as stations from `origin`; None when it passes that by. A
    /// centred label tilted against its line (ANSI text on an inclined
    /// dimension) is entered later than its nearest corner, so this is where
    /// a line must stop, not `span_along`; the margin keeps the stop that far
    /// clear of the text itself, whatever the line's angle.
    pub(crate) fn clip_along(
        &self,
        origin: [f64; 2],
        direction: [f64; 2],
        margin: f64,
    ) -> Option<(f64, f64)> {
        let p = self.local(origin);
        let d = [
            direction[0] * self.dir[0] + direction[1] * self.dir[1],
            direction[0] * self.up[0] + direction[1] * self.up[1],
        ];
        let low = [-margin, self.bottom - margin];
        let high = [self.width + margin, self.top + margin];
        let (mut enter, mut leave) = (f64::NEG_INFINITY, f64::INFINITY);
        for axis in 0..2 {
            if d[axis].abs() <= 1e-15 {
                if p[axis] < low[axis] || p[axis] > high[axis] {
                    return None;
                }
                continue;
            }
            let t0 = (low[axis] - p[axis]) / d[axis];
            let t1 = (high[axis] - p[axis]) / d[axis];
            enter = enter.max(t0.min(t1));
            leave = leave.min(t0.max(t1));
        }
        (enter <= leave).then_some((enter, leave))
    }

    /// An ANSI landing beside a horizontal centred label: the shoulder start
    /// and its end, `LABEL_GAP_MM` clear of the label's near side at its
    /// vertical middle. The near side faces back toward the leader: the left
    /// side when the leader runs rightward (`rightward`), else the right.
    pub(crate) fn landing(&self, rightward: bool) -> ([f64; 2], [f64; 2]) {
        let corners = self.corners();
        let (left, right) = corners
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), corner| {
                (low.min(corner[0]), high.max(corner[0]))
            });
        let middle = corners.iter().map(|corner| corner[1]).sum::<f64>() * 0.25;
        if rightward {
            let end = left - LABEL_GAP_MM;
            ([end - style::LEADER_LANDING_MM, middle], [end, middle])
        } else {
            let end = right + LABEL_GAP_MM;
            ([end + style::LEADER_LANDING_MM, middle], [end, middle])
        }
    }

    /// Whether `point` lies inside the label's rectangle.
    pub(crate) fn contains(&self, point: [f64; 2]) -> bool {
        let [along, across] = self.local(point);
        (0.0..=self.width).contains(&along) && (self.bottom..=self.top).contains(&across)
    }

    /// The directions from `origin` the label covers, as absolute angles
    /// `(low, high)`, each corner widened by `pad` of its distance from
    /// `origin`. None when the label covers `origin` itself, where every
    /// direction meets it.
    pub(crate) fn directions_from(
        &self,
        origin: [f64; 2],
        pad: impl Fn(f64) -> f64,
    ) -> Option<(f64, f64)> {
        if self.contains(origin) {
            return None;
        }
        let corners = self.corners();
        let middle = [
            (corners[0][0] + corners[2][0]) * 0.5 - origin[0],
            (corners[0][1] + corners[2][1]) * 0.5 - origin[1],
        ];
        // A box that misses the origin spans less than half a turn around it,
        // and its own middle lies in that span, so the offsets never wrap.
        let centre = middle[1].atan2(middle[0]);
        let (low, high) = corners
            .iter()
            .map(|corner| [corner[0] - origin[0], corner[1] - origin[1]])
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), [x, y]| {
                let offset = wrap_half_turn(y.atan2(x) - centre);
                let pad = pad(x.hypot(y));
                (low.min(offset - pad), high.max(offset + pad))
            });
        Some((centre + low, centre + high))
    }

    fn local(&self, point: [f64; 2]) -> [f64; 2] {
        let offset = [point[0] - self.baseline[0], point[1] - self.baseline[1]];
        [
            offset[0] * self.dir[0] + offset[1] * self.dir[1],
            offset[0] * self.up[0] + offset[1] * self.up[1],
        ]
    }

    /// Whether the segment `a..b` enters the label's rectangle (a clip of the
    /// segment against the box in its own frame).
    pub(crate) fn crossed_by(&self, a: [f64; 2], b: [f64; 2]) -> bool {
        let (p, q) = (self.local(a), self.local(b));
        let low = [0.0, self.bottom];
        let high = [self.width, self.top];
        let (mut enter, mut leave) = (0.0_f64, 1.0_f64);
        for axis in 0..2 {
            let delta = q[axis] - p[axis];
            if delta.abs() <= 1e-15 {
                if p[axis] < low[axis] || p[axis] > high[axis] {
                    return false;
                }
                continue;
            }
            let t0 = (low[axis] - p[axis]) / delta;
            let t1 = (high[axis] - p[axis]) / delta;
            enter = enter.max(t0.min(t1));
            leave = leave.min(t0.max(t1));
        }
        enter <= leave
    }

    /// Whether any edge of the closed polygon enters the label.
    pub(crate) fn crossed_by_polygon(&self, points: &[[f64; 2]]) -> bool {
        (0..points.len())
            .any(|index| self.crossed_by(points[index], points[(index + 1) % points.len()]))
    }
}

/// The circle or ellipse a radial dimension lands on, in sheet coordinates:
/// `centre + a cos t * axis + b sin t * across(axis)`. A face-on circle has
/// `a == b` and `axis` +x, so its parameter is the plain polar angle.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Rim {
    pub centre: [f64; 2],
    pub axis: [f64; 2],
    pub a: f64,
    pub b: f64,
    circle: bool,
}

impl Rim {
    pub(crate) fn circle(centre: [f64; 2], radius: f64) -> Self {
        Self {
            centre,
            axis: [1.0, 0.0],
            a: radius,
            b: radius,
            circle: true,
        }
    }

    /// The ellipse `centre + cos t * u + sin t * v` from two conjugate
    /// semi-diameters, turned onto its principal axes. None when it is seen
    /// edge on.
    pub(crate) fn ellipse(centre: [f64; 2], u: [f64; 2], v: [f64; 2]) -> Option<Self> {
        let dot = u[0] * v[0] + u[1] * v[1];
        let uu = u[0] * u[0] + u[1] * u[1];
        let vv = v[0] * v[0] + v[1] * v[1];
        let t = 0.5 * (2.0 * dot).atan2(uu - vv);
        let first = [
            t.cos() * u[0] + t.sin() * v[0],
            t.cos() * u[1] + t.sin() * v[1],
        ];
        let second = [
            -t.sin() * u[0] + t.cos() * v[0],
            -t.sin() * u[1] + t.cos() * v[1],
        ];
        let (major, minor) = (first[0].hypot(first[1]), second[0].hypot(second[1]));
        let (axis, a, b) = if major >= minor {
            (first, major, minor)
        } else {
            (second, minor, major)
        };
        if b <= 1e-12 || !a.is_finite() {
            return None;
        }
        Some(Self {
            centre,
            axis: [axis[0] / a, axis[1] / a],
            a,
            b,
            circle: false,
        })
    }

    fn across(&self) -> [f64; 2] {
        [-self.axis[1], self.axis[0]]
    }

    /// The distance from the centre along the unit `direction` to the rim.
    pub(crate) fn reach(&self, direction: [f64; 2]) -> f64 {
        let across = self.across();
        let x = (direction[0] * self.axis[0] + direction[1] * self.axis[1]) / self.a;
        let y = (direction[0] * across[0] + direction[1] * across[1]) / self.b;
        let length = x.hypot(y);
        if length <= 1e-12 {
            0.0
        } else {
            1.0 / length
        }
    }

    /// The rim parameter of the point the unit `direction` reaches.
    pub(crate) fn parameter(&self, direction: [f64; 2]) -> f64 {
        let across = self.across();
        let x = (direction[0] * self.axis[0] + direction[1] * self.axis[1]) / self.a;
        let y = (direction[0] * across[0] + direction[1] * across[1]) / self.b;
        y.atan2(x)
    }

    #[cfg(test)]
    pub(crate) fn point(&self, t: f64) -> [f64; 2] {
        let across = self.across();
        let (x, y) = (self.a * t.cos(), self.b * t.sin());
        [
            self.centre[0] + self.axis[0] * x + across[0] * y,
            self.centre[1] + self.axis[1] * x + across[1] * y,
        ]
    }

    /// The rim's arc length per radian of parameter at `t`.
    fn speed(&self, t: f64) -> f64 {
        (self.a * t.sin()).hypot(self.b * t.cos()).max(1e-12)
    }

    /// The rim from parameter `from` counter-clockwise to `to`, as the
    /// primitive the view draws it with: an `Arc` on a circle, an
    /// `EllipseArc` on an ellipse.
    pub(crate) fn arc(&self, from: f64, to: f64, style: Style) -> Primitive {
        let rotation = self.axis[1].atan2(self.axis[0]);
        if self.circle {
            Primitive::Arc {
                centre: self.centre,
                radius: self.a,
                start_angle: rotation + from,
                end_angle: rotation + to,
                ccw: true,
                style,
            }
        } else {
            Primitive::EllipseArc {
                centre: self.centre,
                a: self.a,
                b: self.b,
                rotation,
                start_angle: from,
                end_angle: to,
                style,
            }
        }
    }

    /// The extension that overreaches a drawn arc to a leader landing past
    /// its end: from `gap` (arc length) beyond the nearer drawn end, through
    /// the arrow tip in `direction`, to `overshoot` past it. The arc's polar
    /// `span` is counter-clockwise; None when `direction` lies inside it.
    /// Returns the counter-clockwise parameter range.
    pub(crate) fn extension(
        &self,
        span: (f64, f64),
        direction: [f64; 2],
        gap: f64,
        overshoot: f64,
    ) -> Option<(f64, f64)> {
        if self.b <= 1e-12 {
            return None;
        }
        let (start, end) = span;
        let angle = direction[1].atan2(direction[0]);
        let nearest = clamp_angle_into_span(angle, start, end);
        if nearest == angle {
            return None;
        }
        let tip = self.parameter(direction);
        let tau = std::f64::consts::TAU;
        if nearest == end {
            let from = self.parameter([end.cos(), end.sin()]);
            let to = from + (tip - from).rem_euclid(tau);
            Some((
                from + gap / self.speed(from),
                to + overshoot / self.speed(tip),
            ))
        } else {
            let to = self.parameter([start.cos(), start.sin()]);
            let from = to - (to - tip).rem_euclid(tau);
            Some((
                from - overshoot / self.speed(tip),
                to - gap / self.speed(to),
            ))
        }
    }
}

/// The same direction as `angle`, within half a turn of zero.
pub(crate) fn wrap_half_turn(angle: f64) -> f64 {
    use std::f64::consts::{PI, TAU};
    (angle + PI).rem_euclid(TAU) - PI
}

/// Clamp a direction angle into a counter-clockwise arc span `(start, end)`,
/// picking the nearer arc end when the direction lies outside the sweep. A
/// direction inside the sweep comes back unchanged, bit for bit.
pub(crate) fn clamp_angle_into_span(angle: f64, start: f64, end: f64) -> f64 {
    let sweep = end - start;
    if !sweep.is_finite() || sweep <= 0.0 {
        return start;
    }
    let offset = (angle - start).rem_euclid(std::f64::consts::TAU);
    if offset <= sweep + 1e-12 {
        return angle;
    }
    if offset - sweep <= std::f64::consts::TAU - offset {
        end
    } else {
        start
    }
}
