//! Turning a measured dimension into styled primitives, and one authored
//! centre mark or centre line.
//!
//! The drafting constants and the ISO/ANSI arrowheads live in `style.rs`; this
//! module only places them. Both standards draw every dimension on the `DIM`
//! layer, whose fill is the arrowhead ink.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::doc::features::Standard;
use crate::layout::Placement;
use crate::projection::Projection;
use crate::style;

use super::anchor::{project, Line2};
use super::value::Measurement;
use super::{DimensionContext, DimensionValue, Label};

const HALF_PI: f64 = std::f64::consts::FRAC_PI_2;

pub(crate) fn dimension(context: &DimensionContext<'_>, value: &DimensionValue) -> Vec<Primitive> {
    let Some(measurement) = &value.measurement else {
        return Vec::new();
    };
    let Some(label) = &value.label else {
        return Vec::new();
    };
    let mut pen = Pen::new(context);
    match measurement {
        Measurement::TwoPoints {
            a,
            b,
            direction,
            extensions,
        } => pen.two_points(label, *a, *b, *direction, extensions),
        Measurement::Ellipse {
            centre,
            u,
            v,
            diameter,
            span,
        } => pen.ellipse(label, *centre, *u, *v, *diameter, *span),
        Measurement::PointLine { point, line } => pen.point_line(label, *point, *line),
        Measurement::ParallelLines {
            first,
            second,
            first_span,
            second_span,
        } => pen.parallel_lines(label, *first, *second, *first_span, *second_span),
        Measurement::Circle {
            centre,
            radius,
            diameter,
            span,
        } => pen.circle(label, *centre, *radius, *diameter, *span),
        Measurement::Angle {
            vertex,
            r1,
            r2,
            sweep,
        } => pen.angle(label, *vertex, *r1, *r2, *sweep),
    }
    pen.primitives
}

struct Pen<'a> {
    placement: &'a Placement,
    standard: Standard,
    text_at: [f64; 2],
    primitives: Vec<Primitive>,
    arrows: style::ArrowHead,
    pick: String,
}

impl<'a> Pen<'a> {
    fn new(context: &'a DimensionContext<'_>) -> Self {
        Self {
            placement: context.placement,
            standard: context.standard,
            text_at: context.def.text_at,
            primitives: Vec::new(),
            arrows: style::arrow_head(context.standard),
            pick: format!("d:{}", context.id),
        }
    }

    fn pen_style(&self) -> Style {
        Style::new(style::DIM, style::LAYERS[style::DIM as usize])
            .with_pick(Some(self.pick.clone()))
    }

    fn text_style(&self) -> Style {
        Style::new(style::TEXT, style::LAYERS[style::TEXT as usize])
            .with_pick(Some(self.pick.clone()))
    }

    fn line(&mut self, a: [f64; 2], b: [f64; 2]) {
        self.primitives.push(Primitive::Line {
            a,
            b,
            style: self.pen_style(),
        });
    }

    /// A dimension line that ANSI breaks around its text. ISO keeps one line
    /// and stands the text above it.
    fn broken_line(&mut self, a: [f64; 2], b: [f64; 2], gap: Option<([f64; 2], f64)>) {
        let Some((centre, half)) = gap else {
            self.line(a, b);
            return;
        };
        let Some(direction) = unit([b[0] - a[0], b[1] - a[1]]) else {
            return;
        };
        let along = |point: [f64; 2]| {
            (point[0] - centre[0]) * direction[0] + (point[1] - centre[1]) * direction[1]
        };
        if along(a) < -half {
            self.line(
                a,
                [
                    centre[0] - direction[0] * half,
                    centre[1] - direction[1] * half,
                ],
            );
        }
        if along(b) > half {
            self.line(
                [
                    centre[0] + direction[0] * half,
                    centre[1] + direction[1] * half,
                ],
                b,
            );
        }
    }

    /// A filled arrowhead whose tip is `tip` and which points along `direction`.
    fn arrow(&mut self, tip: [f64; 2], direction: [f64; 2]) {
        let Some(direction) = unit(direction) else {
            return;
        };
        let base = [
            tip[0] - direction[0] * self.arrows.length_mm,
            tip[1] - direction[1] * self.arrows.length_mm,
        ];
        let across = [-direction[1], direction[0]];
        let half = self.arrows.half_width_mm;
        self.primitives.push(Primitive::LwPolyline {
            points: vec![
                tip,
                [base[0] + across[0] * half, base[1] + across[1] * half],
                [base[0] - across[0] * half, base[1] - across[1] * half],
            ],
            closed: true,
            style: self.pen_style(),
        });
    }

    /// An extension line from `object` toward `dimension`, 1 mm clear at the
    /// object and 2 mm past the dimension line.
    fn extension(&mut self, object: [f64; 2], dimension: [f64; 2]) {
        let Some(direction) = unit([dimension[0] - object[0], dimension[1] - object[1]]) else {
            return;
        };
        let start = [
            object[0] + direction[0] * style::EXTENSION_GAP_MM,
            object[1] + direction[1] * style::EXTENSION_GAP_MM,
        ];
        let end = [
            dimension[0] + direction[0] * style::EXTENSION_OVERSHOOT_MM,
            dimension[1] + direction[1] * style::EXTENSION_OVERSHOOT_MM,
        ];
        self.line(start, end);
    }

    fn text(&mut self, at: [f64; 2], height: f64, body: &str, angle: f64) {
        if body.is_empty() {
            return;
        }
        self.primitives.push(Primitive::Text {
            at,
            height,
            text: body.to_string(),
            angle,
            style: self.text_style(),
        });
    }

    /// The baseline point of a line of dimension text centred on `centre`.
    /// The half-width runs along the text's own direction, so an aligned
    /// vertical or diagonal label centres along its line rather than in sheet
    /// x.
    fn text_at(&self, centre: [f64; 2], body: &str, angle: f64, above: bool) -> [f64; 2] {
        let width = text::width(body, style::DIM_TEXT_HEIGHT_MM);
        let dir = [angle.cos(), angle.sin()];
        let up = [-angle.sin(), angle.cos()];
        let shift = if above {
            style::DIM_TEXT_HEIGHT_MM * 0.5
        } else {
            -style::DIM_TEXT_HEIGHT_MM * 0.5
        };
        [
            centre[0] - dir[0] * width * 0.5 + up[0] * shift,
            centre[1] - dir[1] * width * 0.5 + up[1] * shift,
        ]
    }

    /// The ISO reading angle: along the line and never upside down. ANSI keeps
    /// its text horizontal.
    fn readable_angle(&self, line: [f64; 2]) -> f64 {
        if self.standard != Standard::Iso {
            return 0.0;
        }
        let Some(direction) = unit(line) else {
            return 0.0;
        };
        let mut angle = direction[1].atan2(direction[0]);
        if angle > HALF_PI + 1e-12 {
            angle -= std::f64::consts::PI;
        } else if angle <= -HALF_PI {
            angle += std::f64::consts::PI;
        }
        angle
    }

    fn sheet(&self, point: [f64; 2]) -> [f64; 2] {
        self.placement.model_to_sheet(point)
    }

    fn text_point(&self) -> [f64; 2] {
        self.placement.to_sheet(self.text_at)
    }

    fn two_points(
        &mut self,
        label: &Label,
        a: [f64; 2],
        b: [f64; 2],
        line: Option<[f64; 2]>,
        extensions: &[[f64; 2]],
    ) {
        let pa = self.sheet(a);
        let pb = self.sheet(b);
        let centre = self.text_point();
        // The dimension line is parallel to the measured direction and passes
        // through the text point; each extension line runs along `normal`
        // from its anchor until it meets that line. `normal` is perpendicular
        // except in an axonometric view, where it is a projected model axis.
        let (along, normal) = two_points_axes(pa, pb, line, extensions, centre);
        let offset = |point: [f64; 2]| {
            let shift = skew_offset(along, normal, [centre[0] - point[0], centre[1] - point[1]]);
            [point[0] + normal[0] * shift, point[1] + normal[1] * shift]
        };
        let da = offset(pa);
        let db = offset(pb);
        self.extension(pa, da);
        self.extension(pb, db);
        let gap = (self.standard == Standard::Ansi).then_some((
            centre,
            text::width(&label.main, style::DIM_TEXT_HEIGHT_MM) * 0.5 + 1.0,
        ));
        self.broken_line(da, db, gap);
        // Arrows point along the dimension line itself, not along the diagonal
        // between the anchors: a linear dimension's picks may be offset across
        // its axis. A zero-length dimension falls back to the perpendicular of
        // its extension direction.
        let line_dir = unit([db[0] - da[0], db[1] - da[1]])
            .or_else(|| unit([-normal[1], normal[0]]))
            .unwrap_or([1.0, 0.0]);
        let outward = if (db[0] - da[0]) * line_dir[0] + (db[1] - da[1]) * line_dir[1] >= 0.0 {
            [-line_dir[0], -line_dir[1]]
        } else {
            line_dir
        };
        self.arrow(da, outward);
        self.arrow(db, [-outward[0], -outward[1]]);
        let angle = self.readable_angle([db[0] - da[0], db[1] - da[1]]);
        let above = self.standard == Standard::Iso;
        let at = self.text_at(centre, &label.main, angle, above);
        self.text(at, style::DIM_TEXT_HEIGHT_MM, &label.main, angle);
        self.stacked(label, centre, angle);
    }

    fn point_line(&mut self, label: &Label, point: [f64; 2], line: Line2) {
        let p = self.sheet(point);
        let base = self.sheet(line.point);
        let dir = unit([line.dir[0], line.dir[1]]).unwrap_or([1.0, 0.0]);
        let normal = [-dir[1], dir[0]];
        let on_normal =
            |from: [f64; 2]| (p[0] - from[0]) * normal[0] + (p[1] - from[1]) * normal[1];
        let foot = [
            base[0] + normal[0] * on_normal(base),
            base[1] + normal[1] * on_normal(base),
        ];
        let centre = self.text_point();
        let shift = (centre[0] - foot[0]) * normal[0] + (centre[1] - foot[1]) * normal[1];
        let da = [foot[0] + normal[0] * shift, foot[1] + normal[1] * shift];
        let db = [p[0] + normal[0] * shift, p[1] + normal[1] * shift];
        self.extension(foot, da);
        self.extension(p, db);
        self.line(da, db);
        self.arrow(da, [-normal[0], -normal[1]]);
        self.arrow(db, normal);
        let angle = self.readable_angle([db[0] - da[0], db[1] - da[1]]);
        let at = self.text_at(centre, &label.main, angle, true);
        self.text(at, style::DIM_TEXT_HEIGHT_MM, &label.main, angle);
        self.stacked(label, centre, angle);
    }

    fn parallel_lines(
        &mut self,
        label: &Label,
        first: Line2,
        second: Line2,
        first_span: Option<[[f64; 2]; 2]>,
        second_span: Option<[[f64; 2]; 2]>,
    ) {
        let base = self.sheet(first.point);
        let other = self.sheet(second.point);
        let dir = unit([first.dir[0], first.dir[1]]).unwrap_or([1.0, 0.0]);
        let normal = [-dir[1], dir[0]];
        let centre = self.text_point();
        // Both feet take the text's station along the edge direction, so the
        // dimension line runs straight across between the parallel lines.
        let foot = |point: [f64; 2]| {
            let along = (centre[0] - point[0]) * dir[0] + (centre[1] - point[1]) * dir[1];
            [point[0] + dir[0] * along, point[1] + dir[1] * along]
        };
        let first_foot = foot(base);
        let second_foot = foot(other);
        self.line(first_foot, second_foot);
        let line_dir = unit([
            second_foot[0] - first_foot[0],
            second_foot[1] - first_foot[1],
        ])
        .unwrap_or(normal);
        self.arrow(first_foot, [-line_dir[0], -line_dir[1]]);
        self.arrow(second_foot, line_dir);
        self.parallel_extensions(first_foot, first_span, dir);
        self.parallel_extensions(second_foot, second_span, dir);
        let angle = self.readable_angle(dir);
        let at = self.text_at(centre, &label.main, angle, true);
        self.text(at, style::DIM_TEXT_HEIGHT_MM, &label.main, angle);
        self.stacked(label, centre, angle);
    }

    /// An extension line from an edge's nearest span end to its dimension-line
    /// foot when the foot lies outside the edge, none when it lies on the edge.
    fn parallel_extensions(&mut self, foot: [f64; 2], span: Option<[[f64; 2]; 2]>, dir: [f64; 2]) {
        let Some(span) = span else {
            return;
        };
        let ends = [self.sheet(span[0]), self.sheet(span[1])];
        let station =
            |point: [f64; 2]| (point[0] - foot[0]) * dir[0] + (point[1] - foot[1]) * dir[1];
        let (first, second) = (station(ends[0]), station(ends[1]));
        let ((low, low_end), (high, high_end)) = if first <= second {
            ((first, ends[0]), (second, ends[1]))
        } else {
            ((second, ends[1]), (first, ends[0]))
        };
        if low > 1e-9 {
            self.extension(low_end, foot);
        } else if high < -1e-9 {
            self.extension(high_end, foot);
        }
    }

    fn circle(
        &mut self,
        label: &Label,
        centre: [f64; 2],
        radius: f64,
        diameter: bool,
        span: Option<(f64, f64)>,
    ) {
        let c = self.sheet(centre);
        let r = radius * self.placement.scale;
        let text = self.text_point();
        let direction = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([1.0, 0.0]);
        if diameter {
            let p1 = [c[0] - direction[0] * r, c[1] - direction[1] * r];
            let p2 = [c[0] + direction[0] * r, c[1] + direction[1] * r];
            self.line(p1, p2);
            self.arrow(p1, [-direction[0], -direction[1]]);
            self.arrow(p2, direction);
            if distance(c, text) > r {
                self.line(p2, text);
            }
        } else {
            // A radius on an arc aims at the arc's nearest drawn end when the
            // text sits outside its sweep, so the arrow never lands on empty
            // space where the full circle would continue.
            let leader = match span {
                Some((start, end)) => {
                    let angle = direction[1].atan2(direction[0]);
                    let clamped = clamp_angle_into_span(angle, start, end);
                    [clamped.cos(), clamped.sin()]
                }
                None => direction,
            };
            let edge = [c[0] + leader[0] * r, c[1] + leader[1] * r];
            self.line(c, edge);
            self.arrow(edge, leader);
            if distance(c, text) > r {
                self.line(edge, text);
            }
        }
        let angle = self.readable_angle(direction);
        let at = self.text_at(text, &label.main, angle, false);
        self.text(at, style::DIM_TEXT_HEIGHT_MM, &label.main, angle);
        self.stacked(label, text, angle);
    }

    /// A radius or diameter on a circle seen obliquely: the leader runs from
    /// the projected centre toward the text and its arrow tip lands where that
    /// ray meets the projected ellipse. A radius on an arc clamps its direction
    /// into the arc's projected angular span, so the arrow ends on the drawn
    /// part of the ellipse.
    #[allow(clippy::too_many_arguments)]
    fn ellipse(
        &mut self,
        label: &Label,
        centre: [f64; 2],
        u: [f64; 2],
        v: [f64; 2],
        diameter: bool,
        span: Option<(f64, f64)>,
    ) {
        let c = self.sheet(centre);
        let scale = self.placement.scale;
        let u = [u[0] * scale, u[1] * scale];
        let v = [v[0] * scale, v[1] * scale];
        let text = self.text_point();
        let direction = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([1.0, 0.0]);
        let leader = match (span, diameter) {
            (Some((start, end)), false) => {
                let angle = direction[1].atan2(direction[0]);
                let clamped = clamp_angle_into_span(angle, start, end);
                [clamped.cos(), clamped.sin()]
            }
            _ => direction,
        };
        let reach = ellipse_reach(u, v, leader);
        let p2 = [c[0] + leader[0] * reach, c[1] + leader[1] * reach];
        if diameter {
            let p1 = [c[0] - leader[0] * reach, c[1] - leader[1] * reach];
            self.line(p1, p2);
            self.arrow(p1, [-leader[0], -leader[1]]);
        } else {
            self.line(c, p2);
        }
        self.arrow(p2, leader);
        if distance(c, text) > reach {
            self.line(p2, text);
        }
        let angle = self.readable_angle(direction);
        let at = self.text_at(text, &label.main, angle, false);
        self.text(at, style::DIM_TEXT_HEIGHT_MM, &label.main, angle);
        self.stacked(label, text, angle);
    }

    fn angle(&mut self, label: &Label, vertex: [f64; 2], r1: [f64; 2], r2: [f64; 2], sweep: f64) {
        let c = self.sheet(vertex);
        let text = self.text_point();
        let radius = distance(c, text).max(5.0);
        let start = r1[1].atan2(r1[0]);
        let end = start + sweep;
        let arc_a = [c[0] + radius * start.cos(), c[1] + radius * start.sin()];
        let arc_b = [c[0] + radius * end.cos(), c[1] + radius * end.sin()];
        self.primitives.push(Primitive::Arc {
            centre: c,
            radius,
            start_angle: start,
            end_angle: end,
            ccw: true,
            style: self.pen_style(),
        });
        // The extension lines run from the vertex a little past the arc.
        let reach = radius + style::EXTENSION_OVERSHOOT_MM;
        let a = [c[0] + r1[0] * reach, c[1] + r1[1] * reach];
        let b = [c[0] + r2[0] * reach, c[1] + r2[1] * reach];
        self.line(c, a);
        self.line(c, b);
        let tangent_start = [-start.sin(), start.cos()];
        let tangent_end = [-end.sin(), end.cos()];
        self.arrow(arc_a, [-tangent_start[0], -tangent_start[1]]);
        self.arrow(arc_b, tangent_end);
        let angle = self.readable_angle([arc_b[0] - arc_a[0], arc_b[1] - arc_a[1]]);
        let at = self.text_at(text, &label.main, angle, false);
        self.text(at, style::DIM_TEXT_HEIGHT_MM, &label.main, angle);
        self.stacked(label, text, angle);
    }

    /// The 0.7-height tolerance or limit text beside the main line: an inline
    /// symmetric tolerance, or a stacked deviation or limit pair.
    fn stacked(&mut self, label: &Label, at: [f64; 2], angle: f64) {
        let small = style::DIM_TEXT_HEIGHT_MM * style::TOLERANCE_TEXT_SCALE;
        let offset = text::width(&label.main, style::DIM_TEXT_HEIGHT_MM) + 0.5;
        let dir = [angle.cos(), angle.sin()];
        let up = [-angle.sin(), angle.cos()];
        let place = |along: f64, across: f64| {
            [
                at[0] + dir[0] * along + up[0] * across,
                at[1] + dir[1] * along + up[1] * across,
            ]
        };
        if let Some(inline) = &label.suffix {
            self.text(place(offset, 0.0), small, inline, angle);
        }
        if let Some(above) = &label.above {
            self.text(place(offset, small * 0.2), small, above, angle);
        }
        if let Some(below) = &label.below {
            self.text(place(offset, -small * 1.3), small, below, angle);
        }
    }
}

/// The dimension line direction and the extension direction
/// `Pen::two_points` draws with, shared with text snapping so both agree.
/// Without a stored `line` the dimension runs from `pa` to `pb`; with one (a
/// linear dimension) the perpendicular's sign is fixed, so the offset sign
/// does not depend on anchor order. An axonometric view's candidate
/// extensions win over the perpendicular: the one most nearly along the
/// text's offset from the anchors' midpoint.
pub(crate) fn two_points_axes(
    pa: [f64; 2],
    pb: [f64; 2],
    line: Option<[f64; 2]>,
    extensions: &[[f64; 2]],
    text: [f64; 2],
) -> ([f64; 2], [f64; 2]) {
    let along = line
        .and_then(unit)
        .or_else(|| unit([pb[0] - pa[0], pb[1] - pa[1]]))
        .unwrap_or([1.0, 0.0]);
    let mut perpendicular = [-along[1], along[0]];
    if line.is_some()
        && (perpendicular[0] < 0.0 || (perpendicular[0] == 0.0 && perpendicular[1] < 0.0))
    {
        perpendicular = [-perpendicular[0], -perpendicular[1]];
    }
    let mid = [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5];
    let offset = unit([text[0] - mid[0], text[1] - mid[1]]);
    let mut best: Option<([f64; 2], f64)> = None;
    for extension in extensions {
        let Some(extension) = unit(*extension) else {
            continue;
        };
        let score = offset.map_or(0.0, |offset| {
            (offset[0] * extension[0] + offset[1] * extension[1]).abs()
        });
        if best.is_none_or(|(_, seen)| score > seen + 1e-12) {
            best = Some((extension, score));
        }
    }
    (
        along,
        best.map_or(perpendicular, |(extension, _)| extension),
    )
}

/// How far to move along `normal` to cover `vector` across a line running
/// along `along`: the `normal` coordinate of `vector` in the (along, normal)
/// basis. For a perpendicular unit normal this is the plain dot product.
pub(crate) fn skew_offset(along: [f64; 2], normal: [f64; 2], vector: [f64; 2]) -> f64 {
    let denominator = along[0] * normal[1] - along[1] * normal[0];
    if denominator.abs() <= 1e-12 {
        return 0.0;
    }
    (along[0] * vector[1] - along[1] * vector[0]) / denominator
}

/// The distance from an ellipse's centre along the unit `direction` to the
/// ellipse `cos t * u + sin t * v`.
pub(crate) fn ellipse_reach(u: [f64; 2], v: [f64; 2], direction: [f64; 2]) -> f64 {
    // Solve reach * direction = M [cos t, sin t] with M = [u v]: the unit
    // vector M^-1 direction scaled to length one gives the reach.
    let det = u[0] * v[1] - u[1] * v[0];
    if det.abs() <= 1e-12 {
        return 0.0;
    }
    let c = (v[1] * direction[0] - v[0] * direction[1]) / det;
    let s = (-u[1] * direction[0] + u[0] * direction[1]) / det;
    let length = (c * c + s * s).sqrt();
    if length <= 1e-12 {
        0.0
    } else {
        1.0 / length
    }
}

/// The anchor farthest toward `text` along `normal`, measured in the skew
/// (along, normal) basis: the one a linear dimension line's offset is
/// measured from.
pub(crate) fn outermost_anchor(
    anchors: &[[f64; 2]],
    along: [f64; 2],
    normal: [f64; 2],
    text: [f64; 2],
) -> [f64; 2] {
    let first = anchors.first().copied().unwrap_or([0.0, 0.0]);
    let count = anchors.len();
    if count <= 1 {
        return first;
    }
    let mean = anchors.iter().fold([0.0, 0.0], |sum, point| {
        [sum[0] + point[0], sum[1] + point[1]]
    });
    let mean = [mean[0] / count as f64, mean[1] / count as f64];
    let toward_text = skew_offset(along, normal, [text[0] - mean[0], text[1] - mean[1]]) >= 0.0;
    let mut best = first;
    let mut best_projection = skew_offset(along, normal, best);
    for anchor in anchors.iter().skip(1) {
        let projection = skew_offset(along, normal, *anchor);
        if (toward_text && projection > best_projection)
            || (!toward_text && projection < best_projection)
        {
            best = *anchor;
            best_projection = projection;
        }
    }
    best
}

/// A red or grey dimension still draws its text point, so a broken dimension
/// is visible and pickable instead of disappearing. The canvas colours it; the
/// status card carries the sentence.
pub(crate) fn placeholder(context: &DimensionContext<'_>) -> Vec<Primitive> {
    let text = context
        .def
        .text
        .clone()
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "?".to_string());
    let at = context.placement.to_sheet(context.def.text_at);
    let width = text::width(&text, style::DIM_TEXT_HEIGHT_MM);
    vec![Primitive::Text {
        at: [at[0] - width * 0.5, at[1]],
        height: style::DIM_TEXT_HEIGHT_MM,
        text,
        angle: 0.0,
        style: Style::new(style::TEXT, style::layer(style::TEXT))
            .with_pick(Some(format!("d:{}", context.id))),
    }]
}

/// The solid cross of one centre mark: two arms `CENTRE_MARK_ARM_MM` past the
/// circle in view model coordinates, drawn solid on the CENTER layer.
pub(crate) fn centre_cross(
    placement: &Placement,
    centre: [f64; 2],
    radius: f64,
    pick: &str,
) -> Vec<Primitive> {
    let style = Style::new(style::CENTER_MARK, style::layer(style::CENTER_MARK))
        .with_pick(Some(pick.to_string()));
    let c = placement.model_to_sheet(centre);
    let r = radius * placement.scale + style::CENTRE_MARK_ARM_MM;
    vec![
        Primitive::Line {
            a: [c[0] - r, c[1]],
            b: [c[0] + r, c[1]],
            style: style.clone(),
        },
        Primitive::Line {
            a: [c[0], c[1] - r],
            b: [c[0], c[1] + r],
            style,
        },
    ]
}

/// The dashed centre line along one cylindrical or conical face's axis, reached
/// from the face's projected segments plus `CENTRE_LINE_OVERSHOOT_MM`.
pub(crate) fn centre_line(
    placement: &Placement,
    projection: &Projection,
    face_index: usize,
    origin: [f64; 3],
    axis: [f64; 3],
    pick: &str,
) -> Vec<Primitive> {
    let Some(dir) = unit(projected_direction(placement, axis)) else {
        return Vec::new();
    };
    let centre = placement.model_to_sheet(project(placement.frame, origin));
    let mut extent = 0.0_f64;
    for segment in &projection.segments {
        if segment.source_kind != 1 || segment.source as usize != face_index {
            continue;
        }
        let bbox = crate::layout::curve_bbox(&segment.curve);
        if !bbox.min[0].is_finite() {
            continue;
        }
        for corner in [bbox.min, bbox.max] {
            let local = placement.model_to_sheet(corner);
            extent = extent.max(distance_on(local, centre, dir));
        }
    }
    if extent <= 0.0 {
        return Vec::new();
    }
    let reach = extent + style::CENTRE_LINE_OVERSHOOT_MM;
    let style =
        Style::new(style::CENTER, style::layer(style::CENTER)).with_pick(Some(pick.to_string()));
    vec![Primitive::Line {
        a: [centre[0] - dir[0] * reach, centre[1] - dir[1] * reach],
        b: [centre[0] + dir[0] * reach, centre[1] + dir[1] * reach],
        style,
    }]
}

/// A view's `bodies` option keeps an element only when its body is named. A
/// mark outside the shown bodies would be a floating cross.
pub(crate) fn body_shown(projection: &Projection, body: u32, bodies: Option<&[String]>) -> bool {
    let Some(bodies) = bodies else {
        return true;
    };
    let Some(row) = projection.bodies.get(body as usize) else {
        return false;
    };
    projection
        .body_id(row)
        .is_some_and(|id| bodies.iter().any(|wanted| wanted == id))
}

fn projected_direction(placement: &Placement, axis: [f64; 3]) -> [f64; 2] {
    let frame = placement.frame;
    [
        axis[0] * frame.x[0] + axis[1] * frame.x[1] + axis[2] * frame.x[2],
        axis[0] * frame.y[0] + axis[1] * frame.y[1] + axis[2] * frame.y[2],
    ]
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt()
}

fn distance_on(point: [f64; 2], origin: [f64; 2], dir: [f64; 2]) -> f64 {
    ((point[0] - origin[0]) * dir[0] + (point[1] - origin[1]) * dir[1]).abs()
}

fn unit(vector: [f64; 2]) -> Option<[f64; 2]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length])
    }
}

/// Clamp a direction angle into a counter-clockwise arc span `(start, end)`,
/// picking the nearer arc end when the direction lies outside the sweep.
fn clamp_angle_into_span(angle: f64, start: f64, end: f64) -> f64 {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotate::{DimensionContext, Label};
    use crate::doc::features::{
        Anchor, AnchorRole, DimKind, DimensionDef, NamedView, SourceKind, SourceRef, Standard,
    };
    use crate::doc::refs::Ref;
    use crate::frames::ViewFrame;
    use crate::layout::Placement;
    use crate::resolutions::ResolutionStore;
    use crate::style::LineOptions;

    fn placement() -> Placement {
        Placement {
            id: "v1".to_string(),
            projection_view: "v1".to_string(),
            sheet: "s1".to_string(),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            frame: ViewFrame::named(NamedView::Front),
            at: [100.0, 100.0],
            scale: 2.0,
            box_centre: [0.0, 0.0],
            box_size: [20.0, 20.0],
            origin_on_sheet: [90.0, 90.0],
            options: LineOptions::default(),
            algo: crate::doc::features::HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn sheet_placement() -> Placement {
        Placement {
            id: "v1".to_string(),
            projection_view: "v1".to_string(),
            sheet: "s1".to_string(),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            frame: ViewFrame::named(NamedView::Front),
            at: [0.0, 0.0],
            scale: 1.0,
            box_centre: [0.0, 0.0],
            box_size: [20.0, 20.0],
            origin_on_sheet: [0.0, 0.0],
            options: LineOptions::default(),
            algo: crate::doc::features::HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn test_def(text_at: [f64; 2]) -> DimensionDef {
        DimensionDef {
            view: Ref::new("v1"),
            kind: DimKind::Aligned,
            along: None,
            space: None,
            a: Anchor {
                r#ref: "q1".to_string(),
                role: AnchorRole::Vertex,
                instance: None,
            },
            b: None,
            text_at,
            text: None,
            precision: None,
            tolerance: None,
        }
    }

    fn test_context<'a>(
        def: &'a DimensionDef,
        placement: &'a Placement,
        store: &'a ResolutionStore,
    ) -> DimensionContext<'a> {
        DimensionContext {
            id: "d1",
            def,
            projection: None,
            generation: None,
            source_doc_id: "part-demo",
            resolutions: store,
            placement,
            cut_depth: None,
            standard: Standard::Iso,
            unit: crate::doc::features::LengthUnit::Mm,
            dimension_label: "Dimension 1".to_string(),
            view_label: "Front".to_string(),
        }
    }

    fn label(body: &str) -> Label {
        Label {
            main: body.to_string(),
            suffix: None,
            above: None,
            below: None,
        }
    }

    fn arrow_axes(primitives: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
        primitives
            .iter()
            .filter_map(|primitive| match primitive {
                Primitive::LwPolyline {
                    points,
                    closed: true,
                    ..
                } if points.len() == 3 => {
                    let base = [
                        (points[1][0] + points[2][0]) * 0.5,
                        (points[1][1] + points[2][1]) * 0.5,
                    ];
                    Some((points[0], [points[0][0] - base[0], points[0][1] - base[1]]))
                }
                _ => None,
            })
            .collect()
    }

    fn two_points_primitives(
        text_at: [f64; 2],
        a: [f64; 2],
        b: [f64; 2],
        line: Option<[f64; 2]>,
    ) -> Vec<Primitive> {
        let placement = sheet_placement();
        let store = ResolutionStore::default();
        let def = test_def(text_at);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.two_points(&label("35"), a, b, line, &[]);
        pen.primitives
    }

    fn parallel_primitives(
        text_at: [f64; 2],
        first: Line2,
        second: Line2,
        first_span: Option<[[f64; 2]; 2]>,
        second_span: Option<[[f64; 2]; 2]>,
    ) -> Vec<Primitive> {
        let placement = sheet_placement();
        let store = ResolutionStore::default();
        let def = test_def(text_at);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.parallel_lines(&label("35"), first, second, first_span, second_span);
        pen.primitives
    }

    fn line_segments(primitives: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
        primitives
            .iter()
            .filter_map(|primitive| match primitive {
                Primitive::Line { a, b, .. } => Some((*a, *b)),
                _ => None,
            })
            .collect()
    }

    fn close_point(actual: [f64; 2], expected: [f64; 2]) {
        assert!(
            (actual[0] - expected[0]).abs() <= 1e-9 && (actual[1] - expected[1]).abs() <= 1e-9,
            "expected {expected:?}, got {actual:?}"
        );
    }

    fn assert_line(lines: &[([f64; 2], [f64; 2])], expected_a: [f64; 2], expected_b: [f64; 2]) {
        let found = lines.iter().any(|(a, b)| {
            let forward = (a[0] - expected_a[0]).abs() <= 1e-9
                && (a[1] - expected_a[1]).abs() <= 1e-9
                && (b[0] - expected_b[0]).abs() <= 1e-9
                && (b[1] - expected_b[1]).abs() <= 1e-9;
            let reverse = (a[0] - expected_b[0]).abs() <= 1e-9
                && (a[1] - expected_b[1]).abs() <= 1e-9
                && (b[0] - expected_a[0]).abs() <= 1e-9
                && (b[1] - expected_a[1]).abs() <= 1e-9;
            forward || reverse
        });
        assert!(
            found,
            "missing line {expected_a:?} -> {expected_b:?} in {lines:?}"
        );
    }

    #[test]
    fn a_vertical_dimension_keeps_its_arrows_vertical_when_the_picks_are_offset() {
        let primitives =
            two_points_primitives([-20.0, 17.5], [0.0, 0.0], [40.0, 35.0], Some([0.0, 1.0]));
        let axes = arrow_axes(&primitives);
        assert_eq!(axes.len(), 2);
        for (index, (tip, axis)) in axes.iter().enumerate() {
            assert!(axis[0].abs() <= 1e-9, "arrow {index} axis tilts: {axis:?}");
            let base = [tip[0] - axis[0], tip[1] - axis[1]];
            assert!(
                base[1] > 0.0 && base[1] < 35.0,
                "arrow {index} base is not inside the dimension line: {base:?}"
            );
        }
        close_point(axes[0].0, [-20.0, 0.0]);
        close_point(axes[1].0, [-20.0, 35.0]);
        assert!(axes[0].1[1] < 0.0, "the lower arrow points down");
        assert!(axes[1].1[1] > 0.0, "the upper arrow points up");
    }

    #[test]
    fn a_horizontal_dimension_keeps_its_arrows_horizontal_when_the_picks_are_offset() {
        let primitives =
            two_points_primitives([17.5, 60.0], [0.0, 0.0], [35.0, 40.0], Some([1.0, 0.0]));
        let axes = arrow_axes(&primitives);
        assert_eq!(axes.len(), 2);
        for (index, (tip, axis)) in axes.iter().enumerate() {
            assert!(axis[1].abs() <= 1e-9, "arrow {index} axis tilts: {axis:?}");
            let base = [tip[0] - axis[0], tip[1] - axis[1]];
            assert!(
                base[0] > 0.0 && base[0] < 35.0,
                "arrow {index} base is not inside the dimension line: {base:?}"
            );
        }
        close_point(axes[0].0, [0.0, 60.0]);
        close_point(axes[1].0, [35.0, 60.0]);
        assert!(axes[0].1[0] < 0.0, "the left arrow points left");
        assert!(axes[1].1[0] > 0.0, "the right arrow points right");
    }

    #[test]
    fn an_aligned_dimension_is_unchanged() {
        let primitives = two_points_primitives([20.0, 80.0], [0.0, 0.0], [40.0, 35.0], None);
        let axes = arrow_axes(&primitives);
        assert_eq!(axes.len(), 2);
        let length = (40.0_f64.powi(2) + 35.0_f64.powi(2)).sqrt();
        let direction = [40.0 / length, 35.0 / length];
        for (_, axis) in &axes {
            let cross = axis[0] * direction[1] - axis[1] * direction[0];
            assert!(cross.abs() <= 1e-9, "axis {axis:?} left the anchor line");
        }
        let dot = axes[0].1[0] * direction[0] + axes[0].1[1] * direction[1];
        assert!(dot < 0.0, "the first arrow points back toward its anchor");
        let dot = axes[1].1[0] * direction[0] + axes[1].1[1] * direction[1];
        assert!(dot > 0.0, "the second arrow points forward");
    }

    #[test]
    fn a_zero_length_axis_dimension_does_not_panic() {
        let primitives =
            two_points_primitives([10.0, 10.0], [5.0, 5.0], [5.0, 5.0], Some([1.0, 0.0]));
        let axes = arrow_axes(&primitives);
        assert_eq!(axes.len(), 2);
        for (_, axis) in &axes {
            assert!(axis[0].hypot(axis[1]) > 0.5, "a real arrowhead: {axis:?}");
        }
    }

    #[test]
    fn parallel_lines_draw_extension_lines_beyond_their_edges() {
        let first = Line2 {
            point: [0.0, 0.0],
            dir: [1.0, 0.0],
        };
        let second = Line2 {
            point: [30.0, 35.0],
            dir: [1.0, 0.0],
        };
        let first_span = Some([[0.0, 0.0], [10.0, 0.0]]);
        let second_span = Some([[30.0, 35.0], [50.0, 35.0]]);

        let outside = parallel_primitives([-10.0, 17.5], first, second, first_span, second_span);
        let lines = line_segments(&outside);
        assert_eq!(
            lines.len(),
            3,
            "the dimension line and two extensions: {lines:?}"
        );
        assert_line(&lines, [-10.0, 0.0], [-10.0, 35.0]);
        assert_line(&lines, [-1.0, 0.0], [-12.0, 0.0]);
        assert_line(&lines, [29.0, 35.0], [-12.0, 35.0]);

        let over_one = parallel_primitives([5.0, 17.5], first, second, first_span, second_span);
        let lines = line_segments(&over_one);
        assert_eq!(
            lines.len(),
            2,
            "one extension, for the second edge: {lines:?}"
        );
        assert_line(&lines, [5.0, 0.0], [5.0, 35.0]);
        assert_line(&lines, [29.0, 35.0], [3.0, 35.0]);
    }

    #[test]
    fn a_vertical_dimension_between_pair_of_edges_keeps_its_arrows_vertical() {
        let primitives =
            two_points_primitives([-25.0, 17.5], [10.0, 0.0], [60.0, 35.0], Some([0.0, 1.0]));
        let axes = arrow_axes(&primitives);
        assert_eq!(axes.len(), 2);
        for (_, axis) in &axes {
            assert!(axis[0].abs() <= 1e-9, "arrow axis tilts: {axis:?}");
        }
    }

    #[test]
    fn a_radius_on_an_arc_clamps_its_arrow_to_the_arc_span() {
        // A 0..90 degree arc centred on the view origin, with the text placed
        // at 180 degrees, outside the arc and outside the circle.
        let placement = placement();
        let def = DimensionDef {
            view: Ref::new("v1"),
            kind: DimKind::Radius,
            along: None,
            space: None,
            a: Anchor {
                r#ref: "q1".to_string(),
                role: AnchorRole::Whole,
                instance: None,
            },
            b: None,
            text_at: [-10.0, 10.0],
            text: None,
            precision: None,
            tolerance: None,
        };
        let store = ResolutionStore::default();
        let context = DimensionContext {
            id: "d1",
            def: &def,
            projection: None,
            generation: None,
            source_doc_id: "part-demo",
            resolutions: &store,
            placement: &placement,
            cut_depth: None,
            standard: Standard::Iso,
            unit: crate::doc::features::LengthUnit::Mm,
            dimension_label: "Dimension 1".to_string(),
            view_label: "Front".to_string(),
        };
        let mut pen = Pen::new(&context);
        let label = Label {
            main: "R5".to_string(),
            suffix: None,
            above: None,
            below: None,
        };
        pen.circle(&label, [0.0, 0.0], 5.0, false, Some((0.0, HALF_PI)));
        assert_eq!(
            pen.primitives.len(),
            4,
            "radius line, arrow, leader bend and text"
        );
        let arrow = pen
            .primitives
            .iter()
            .find_map(|primitive| match primitive {
                Primitive::LwPolyline { points, .. } => points.first().copied(),
                _ => None,
            })
            .expect("the arrowhead");
        // The arrow tip sits at the arc's 90 degree end, not at the 180
        // degree text direction where the full circle would continue.
        let tip = [100.0, 110.0];
        assert!(
            (arrow[0] - tip[0]).abs() < 1e-9 && (arrow[1] - tip[1]).abs() < 1e-9,
            "expected the arc end {tip:?}, got {arrow:?}"
        );
        assert!(
            (arrow[0] - 90.0).abs() > 1.0,
            "the arrow did not stay at the 180 degree text direction"
        );
    }
}
