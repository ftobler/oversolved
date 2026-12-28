//! Turning a measured dimension into styled primitives, and one authored
//! centre mark or centre line.
//!
//! The drafting constants and the arrowhead live in `style.rs`; this module
//! only places them. Every dimension draws on the `DIM` layer, whose fill is
//! the arrowhead ink.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::doc::features::LastCentreMark;
use crate::frames::ViewFrame;
use crate::layout::{curve_bbox, Bbox, Placement};
use crate::projection::{Curve2d, Projection, SurfaceFacts};
use crate::style;

use super::anchor::{project, Line2};
use super::extension::{extension_line, leaves, Element};
use super::grab::{DrawnSide, TextBox};
use super::label::{wrap_half_turn, LabelBox, Lift, LABEL_GAP_MM};
use super::model::projected_direction;
use super::value::Measurement;
use super::{DimensionContext, Label};

mod radial;
#[cfg(test)]
mod tests;

const HALF_PI: f64 = std::f64::consts::FRAC_PI_2;

/// A drawn dimension, and what of it a drag can take hold of.
#[derive(Default)]
pub(super) struct Drawn {
    pub primitives: Vec<Primitive>,
    /// Absent only when nothing is drawn.
    pub text: Option<TextBox>,
    /// The sides in the order the measurement names them; a radial dimension
    /// has one.
    pub sides: Vec<DrawnSide>,
}

pub(super) fn dimension(
    context: &DimensionContext<'_>,
    label: &Label,
    measurement: &Measurement,
    elements: [Element; 2],
) -> Drawn {
    let mut pen = Pen::new(context);
    match measurement {
        Measurement::TwoPoints {
            a,
            b,
            direction,
            extensions,
        } => pen.two_points(label, *a, *b, *direction, extensions, elements),
        Measurement::Ellipse {
            centre,
            u,
            v,
            diameter,
            span,
        } => pen.ellipse(label, *centre, *u, *v, *diameter, *span),
        Measurement::PointLine { point, line } => pen.point_line(label, *point, *line, elements),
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
            r1_span,
            r2_span,
        } => pen.angle(label, *vertex, *r1, *r2, *sweep, [*r1_span, *r2_span]),
    }
    Drawn {
        primitives: pen.primitives,
        text: pen.text,
        sides: pen.sides,
    }
}

struct Pen<'a> {
    placement: &'a Placement,
    text_at: [f64; 2],
    primitives: Vec<Primitive>,
    text: Option<TextBox>,
    sides: Vec<DrawnSide>,
    arrows: style::ArrowHead,
    pick: String,
}

impl<'a> Pen<'a> {
    fn new(context: &'a DimensionContext<'_>) -> Self {
        Self {
            placement: context.placement,
            text_at: context.def.text_at,
            primitives: Vec::new(),
            text: None,
            sides: Vec::new(),
            arrows: style::arrow_head(),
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

    /// A filled arrowhead whose tip is `tip` and which points along `direction`.
    fn arrow(&mut self, tip: [f64; 2], direction: [f64; 2]) {
        let Some(points) = arrow_points(tip, direction) else {
            return;
        };
        self.primitives.push(Primitive::LwPolyline {
            points: points.to_vec(),
            closed: true,
            style: self.pen_style(),
        });
    }

    /// Whether `count` arrowheads fit a dimension line of `length` from the
    /// inside. Every kind turns its arrows outside when they do not.
    fn arrows_fit(&self, count: u32, length: f64) -> bool {
        length >= f64::from(count) * self.arrows.length_mm + style::INSIDE_ARROWS_CLEARANCE_MM
    }

    /// How far the dimension line runs on past the tip of an outside arrow.
    fn outside_tail(&self) -> f64 {
        self.arrows.length_mm + style::OUTSIDE_ARROW_TAIL_MM
    }

    /// The extension line along `dir` from the sheet point `object` of
    /// `element`, given in view model coordinates, past the dimension line at
    /// `dimension`, where the side's arrow has its tip.
    fn extension(
        &mut self,
        object: [f64; 2],
        element: Element,
        dimension: [f64; 2],
        dir: [f64; 2],
    ) -> DrawnSide {
        let element = element.on_sheet(self.placement);
        if let Some([start, end]) = extension_line(object, element, dimension, dir) {
            self.line(start, end);
        }
        DrawnSide {
            leaves: leaves(object, element, dimension, dir),
            tip: dimension,
        }
    }

    /// Every line of a laid-out label: the main value, then any tolerance or
    /// limit text after it.
    fn label(&mut self, label_box: &LabelBox) {
        self.text = Some(label_box.text_box());
        for part in &label_box.texts {
            self.primitives.push(Primitive::Text {
                at: part.at,
                height: part.height,
                text: part.body.clone(),
                angle: label_box.angle,
                style: self.text_style(),
            });
        }
    }

    /// The angle a label reads at: along the line and never upside down.
    fn readable_angle(&self, line: [f64; 2]) -> f64 {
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
        elements: [Element; 2],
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
        self.sides = vec![
            self.extension(pa, elements[0], da, normal),
            self.extension(pb, elements[1], db, normal),
        ];
        // Arrows point along the dimension line itself, not along the diagonal
        // between the anchors: a linear dimension's picks may be offset across
        // its axis. A zero-length dimension falls back to the perpendicular of
        // its extension direction.
        let line_dir = unit([db[0] - da[0], db[1] - da[1]])
            .or_else(|| unit([-normal[1], normal[0]]))
            .unwrap_or([1.0, 0.0]);
        let label_box = self.linear_label(centre, label, line_dir);
        self.linear_run(da, db, line_dir, &label_box);
        self.label(&label_box);
    }

    /// The label of a linear dimension, standing above its dimension line and
    /// read along it.
    fn linear_label(&self, centre: [f64; 2], label: &Label, line_dir: [f64; 2]) -> LabelBox {
        LabelBox::new(centre, label, self.readable_angle(line_dir), Lift::Above)
    }

    /// The dimension line between the extension-line tips `da` and `db`, and
    /// its two arrowheads with their tips on those lines.
    ///
    /// With the text between the extension lines and room for both arrows,
    /// the line is `da..db` and the arrows point outward from inside it. A
    /// label reaching past either extension line, or extension lines too
    /// close for two arrowheads, turns the arrows outside, pointing in at the
    /// extension lines: the line then continues past each arrow by a tail
    /// and, on the text's side, on under the label. The stretch between the
    /// extension lines stays drawn throughout. A diameter runs between its two
    /// rim points the same way, the rim standing in for the extension lines.
    fn linear_run(&mut self, da: [f64; 2], db: [f64; 2], line_dir: [f64; 2], label_box: &LabelBox) {
        // Stations along the line from `da`; `db` sits at `length` because
        // `line_dir` runs from `da` toward `db` whenever they differ.
        let length = distance(da, db);
        let (low, high) = label_box.span_along(da, line_dir);
        let past_low = low < -1e-9;
        let past_high = high > length + 1e-9;
        let back = [-line_dir[0], -line_dir[1]];
        if !past_low && !past_high && self.arrows_fit(2, length) {
            self.line(da, db);
            self.arrow(da, back);
            self.arrow(db, line_dir);
            return;
        }
        let tail = self.outside_tail();
        let (mut start, mut end) = (-tail, length + tail);
        // A label wider than the whole span reaches past both lines; its
        // centre decides which side it reads from.
        let text_high = past_high && (!past_low || low + high >= length);
        let text_low = past_low && !text_high;
        if text_high {
            end = end.max(high + LABEL_GAP_MM);
        }
        if text_low {
            start = start.min(low - LABEL_GAP_MM);
        }
        let at = |station: f64| [da[0] + line_dir[0] * station, da[1] + line_dir[1] * station];
        self.line(at(start), at(end));
        self.arrow(da, line_dir);
        self.arrow(db, back);
    }

    /// A point's distance to a line: the dimension line runs across the gap
    /// from the point's perpendicular foot on the line to the point, slid
    /// along the line to the text's station, and both extension lines run
    /// parallel to the line out to it.
    fn point_line(&mut self, label: &Label, point: [f64; 2], line: Line2, elements: [Element; 2]) {
        let p = self.sheet(point);
        let base = self.sheet(line.point);
        let dir = unit([line.dir[0], line.dir[1]]).unwrap_or([1.0, 0.0]);
        let normal = [-dir[1], dir[0]];
        let station =
            |from: [f64; 2], to: [f64; 2]| (to[0] - from[0]) * dir[0] + (to[1] - from[1]) * dir[1];
        let foot = [
            base[0] + dir[0] * station(base, p),
            base[1] + dir[1] * station(base, p),
        ];
        let centre = self.text_point();
        let shift = station(foot, centre);
        let da = [foot[0] + dir[0] * shift, foot[1] + dir[1] * shift];
        let db = [p[0] + dir[0] * shift, p[1] + dir[1] * shift];
        let line_side = self.extension(foot, elements[1], da, dir);
        let point_side = self.extension(p, elements[0], db, dir);
        self.sides = vec![point_side, line_side];
        // A point on the line measures zero; its dimension line still reads
        // across the line.
        let line_dir = unit([db[0] - da[0], db[1] - da[1]]).unwrap_or(normal);
        let label_box = self.linear_label(centre, label, line_dir);
        self.linear_run(da, db, line_dir, &label_box);
        self.label(&label_box);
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
        let line_dir = unit([
            second_foot[0] - first_foot[0],
            second_foot[1] - first_foot[1],
        ])
        .unwrap_or(normal);
        let label_box = self.linear_label(centre, label, line_dir);
        self.linear_run(first_foot, second_foot, line_dir, &label_box);
        // The feet are already on the dimension line, so only an edge's own
        // ends leave something to bridge.
        self.sides = [(first_foot, first_span), (second_foot, second_span)]
            .into_iter()
            .map(|(foot, span)| match span {
                Some(span) => self.extension(foot, Element::Line(span), foot, dir),
                None => DrawnSide::at_arrow(foot),
            })
            .collect();
        self.label(&label_box);
    }

    /// An angle's arc through the text point between its two legs. The text
    /// reads along the arc's tangent there, lifted to the side away from the
    /// vertex. An arc too short for both arrows, or a label reaching past a leg
    /// or over an arrow, turns the arrows outside: they point in at the legs
    /// and the arc continues past each leg by a tail and, on the text's side,
    /// on under the label, as `linear_run` does. A leg is an extension
    /// line off the edge its ray lies on, whose drawn ends are its entry in
    /// `spans`: an arc that meets the edge itself draws none.
    fn angle(
        &mut self,
        label: &Label,
        vertex: [f64; 2],
        r1: [f64; 2],
        r2: [f64; 2],
        sweep: f64,
        spans: [Option<[[f64; 2]; 2]>; 2],
    ) {
        let c = self.sheet(vertex);
        let text = self.text_point();
        let radius = distance(c, text).max(5.0);
        let start = r1[1].atan2(r1[0]);
        let end = start + sweep;
        let arc_a = [c[0] + radius * start.cos(), c[1] + radius * start.sin()];
        let arc_b = [c[0] + radius * end.cos(), c[1] + radius * end.sin()];
        let middle = start + sweep * 0.5;
        let toward = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([middle.cos(), middle.sin()]);
        let on_arc = [c[0] + toward[0] * radius, c[1] + toward[1] * radius];
        let angle = self.readable_angle([-toward[1], toward[0]]);
        let up = [-angle.sin(), angle.cos()];
        let lift = if up[0] * toward[0] + up[1] * toward[1] >= 0.0 {
            Lift::Above
        } else {
            Lift::Below
        };
        let label_box = LabelBox::new(on_arc, label, angle, lift);
        let tangent_start = [-start.sin(), start.cos()];
        let tangent_end = [-end.sin(), end.cos()];
        let inside = [
            (arc_a, [-tangent_start[0], -tangent_start[1]]),
            (arc_b, tangent_end),
        ];
        let past = label_past_legs(&label_box, c, middle, sweep);
        let turned = !self.arrows_fit(2, radius * sweep)
            || past.is_none_or(|past| past.iter().any(|angle| *angle > 1e-9))
            || inside
                .iter()
                .filter_map(|(tip, direction)| arrow_points(*tip, *direction))
                .any(|points| label_box.crossed_by_polygon(&points));
        let (arrows, tails) = if turned {
            // An arrowhead is straight: along the chord of its own length its
            // base lands on the arc, where the tangent would leave a small one.
            let lean = (self.arrows.length_mm * 0.5 / radius).min(1.0).asin();
            let (low, high) = (start - lean, end + lean);
            // The tails share what the sweep leaves of the turn and keep a
            // third of it open between them.
            let rest = (std::f64::consts::TAU - sweep).max(0.0);
            let tail = (self.outside_tail() / radius).min(rest / 3.0);
            let mut tails = [tail; 2];
            if let Some([before, after]) = past {
                // A label wider than the whole sector reaches past both legs;
                // its centre decides which side it reads from. The tolerance
                // keeps a centred one on the same side while it is dragged.
                let (side, beyond) = if after >= before - 1e-9 {
                    (1, after)
                } else {
                    (0, before)
                };
                if beyond > 0.0 {
                    // A long run still stops a tail's width short of the
                    // other end, so the arc never closes on itself.
                    let run = beyond + LABEL_GAP_MM / radius;
                    tails[side] = run.min(rest - 2.0 * tail).max(tail);
                }
            }
            (
                [
                    (arc_a, [-low.sin(), low.cos()]),
                    (arc_b, [high.sin(), -high.cos()]),
                ],
                tails,
            )
        } else {
            (inside, [0.0; 2])
        };
        self.primitives.push(Primitive::Arc {
            centre: c,
            radius,
            start_angle: start - tails[0],
            end_angle: end + tails[1],
            ccw: true,
            style: self.pen_style(),
        });
        self.sides = [(arc_a, r1), (arc_b, r2)]
            .into_iter()
            .zip(spans)
            .map(|((tip, ray), span)| match span {
                Some(span) => self.extension(c, Element::Line(span), tip, ray),
                None => {
                    // Without its edge's ends a leg can only start at the
                    // vertex, which is not on this edge more than on the other.
                    self.extension(c, Element::Point, tip, ray);
                    DrawnSide::at_arrow(tip)
                }
            })
            .collect();
        for (tip, direction) in arrows {
            self.arrow(tip, direction);
        }
        self.label(&label_box);
    }
}

/// How far a label reaches past the first and the second leg of the sector
/// `sweep` wide about the direction `middle`, seen from its vertex `c`, as
/// angles; negative where it stays short of the leg. None for a label over the
/// vertex itself, which covers both.
fn label_past_legs(label_box: &LabelBox, c: [f64; 2], middle: f64, sweep: f64) -> Option<[f64; 2]> {
    let (low, high) = label_box.directions_from(c)?;
    let off = wrap_half_turn((low + high) * 0.5 - middle);
    let beyond = (high - low) * 0.5 - sweep * 0.5;
    Some([beyond - off, beyond + off])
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

/// A dimension that never measured has no last state to draw. Its text point
/// still carries a mark, so it can be selected and deleted.
pub(super) fn placeholder(context: &DimensionContext<'_>) -> Drawn {
    let text = context
        .def
        .text
        .clone()
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "?".to_string());
    let at = context.placement.to_sheet(context.def.text_at);
    let width = text::width(&text, style::TEXT_NORMAL_MM);
    let at = [at[0] - width * 0.5, at[1]];
    Drawn {
        text: Some(TextBox::level(at, &text, style::TEXT_NORMAL_MM)),
        primitives: vec![Primitive::Text {
            at,
            height: style::TEXT_NORMAL_MM,
            text,
            angle: 0.0,
            style: Style::new(style::TEXT, style::layer(style::TEXT))
                .with_pick(Some(format!("d:{}", context.id))),
        }],
        sides: Vec::new(),
    }
}

/// The dashes of one chain line arm as `[from, to]` in sheet millimetres from
/// the centre outwards: the centre dash's half, then dots and long dashes, the
/// last ending at `reach`. A shorter arm loses its dot, then its gap.
fn chain_arm(reach: f64) -> Vec<[f64; 2]> {
    const GAP: f64 = style::CENTRE_GAP_MM;
    const DOT: f64 = style::CENTRE_DOT_MM;
    const END: f64 = GAP + style::CENTRE_LONG_DASH_MIN_MM;
    if reach < style::CENTRE_DASH_MIN_MM + END {
        return vec![[0.0, reach]];
    }
    let half = style::CENTRE_DASH_MM.min(reach - END);
    let mut pieces = vec![[0.0, half]];
    let mut at = half;
    if reach >= style::CENTRE_DASH_MM + GAP + DOT + END {
        // The long dashes share the length equally, so every arm ends in one.
        let repeats = ((reach - half) / style::CENTRE_REPEAT_MM)
            .round()
            .clamp(1.0, style::CENTRE_REPEATS_MAX);
        let repeat = (reach - half) / repeats;
        for index in 1..=repeats as usize {
            pieces.push([at + GAP, at + GAP + DOT]);
            let end = half + repeat * index as f64;
            pieces.push([at + 2.0 * GAP + DOT, end]);
            at = end;
        }
    } else {
        pieces.push([at + GAP, reach]);
    }
    if let Some(last) = pieces.last_mut() {
        last[1] = reach;
    }
    pieces
}

/// A chain line through `centre` along the unit `dir`, `reach` to both sides,
/// all on the sheet. Its pieces are separate strokes, so SVG, PDF and DXF gap it
/// at the same points.
fn chain_line(centre: [f64; 2], dir: [f64; 2], reach: f64, pick: &str) -> Vec<Primitive> {
    let line = |id: u32, from: f64, to: f64| Primitive::Line {
        a: [centre[0] + dir[0] * from, centre[1] + dir[1] * from],
        b: [centre[0] + dir[0] * to, centre[1] + dir[1] * to],
        style: Style::new(id, style::layer(id)).with_pick(Some(pick.to_string())),
    };
    let pieces = chain_arm(reach);
    let half = pieces[0][1];
    let mut strokes = vec![line(style::CENTER_MARK, -half, half)];
    for [from, to] in &pieces[1..] {
        strokes.push(line(style::CENTER_MARK, -to, -from));
        strokes.push(line(style::CENTER_MARK, *from, *to));
    }
    if pieces.len() > 1 {
        // Zoomed in, a gap is wider than the canvas's pick reach. This
        // unpainted stroke keeps it clickable.
        strokes.push(line(style::CENTER_HIT, -reach, reach));
    }
    strokes
}

/// The cross of one centre mark: arms `CENTRE_MARK_ARM_MM` past the circle in
/// view model coordinates.
fn centre_cross(
    placement: &Placement,
    centre: [f64; 2],
    radius: f64,
    pick: &str,
) -> Vec<Primitive> {
    let centre = placement.model_to_sheet(centre);
    let reach = radius * placement.scale + style::CENTRE_MARK_ARM_MM;
    let mut strokes = chain_line(centre, [1.0, 0.0], reach, pick);
    strokes.extend(chain_line(centre, [0.0, 1.0], reach, pick));
    strokes
}

/// One cylindrical or conical face's axis in view model coordinates: the middle
/// of the face's projected segments and how far they reach from it. None when
/// the axis points at the viewer or nothing of the face is drawn.
pub(crate) fn face_axis(
    frame: ViewFrame,
    projection: &Projection,
    face_index: usize,
) -> Option<LastCentreMark> {
    let (SurfaceFacts::Cylinder { origin, axis, .. } | SurfaceFacts::Cone { origin, axis, .. }) =
        &projection.faces.get(face_index)?.facts
    else {
        return None;
    };
    let dir = unit(projected_direction(frame, *axis))?;
    // The stored origin is any point of the axis, often one end of the face, so
    // the line is centred on what is drawn and not on it.
    let origin = project(frame, *origin);
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for segment in &projection.segments {
        if segment.source_kind != 1 || segment.source as usize != face_index {
            continue;
        }
        for point in outer_points(&segment.curve) {
            let station = station_on(point, origin, dir);
            low = low.min(station);
            high = high.max(station);
        }
    }
    let (middle, reach) = ((low + high) / 2.0, (high - low) / 2.0);
    (reach > 0.0).then_some(LastCentreMark::Line {
        centre: [origin[0] + dir[0] * middle, origin[1] + dir[1] * middle],
        dir,
        reach,
    })
}

/// Points that bound a curve in every direction: exact for straight pieces,
/// where a slanted line's box would reach past its ends, and the box otherwise.
fn outer_points(curve: &Curve2d) -> Vec<[f64; 2]> {
    match curve {
        Curve2d::Line { p0, p1 } => vec![*p0, *p1],
        Curve2d::Polyline { points } => points.clone(),
        Curve2d::Arc { .. } | Curve2d::Ellipse { .. } => {
            let Bbox { min, max } = curve_bbox(curve);
            vec![min, [max[0], min[1]], max, [min[0], max[1]]]
        }
    }
}

/// One centre mark's strokes: the cross on a circle or the line along an axis.
pub(crate) fn centre_mark(
    placement: &Placement,
    mark: LastCentreMark,
    pick: &str,
) -> Vec<Primitive> {
    match mark {
        LastCentreMark::Cross { centre, radius } => centre_cross(placement, centre, radius, pick),
        LastCentreMark::Line { centre, dir, reach } => {
            centre_line(placement, centre, dir, reach, pick)
        }
    }
}

/// The centre line along a projected axis, `CENTRE_LINE_OVERSHOOT_MM` past the
/// face on both sides.
fn centre_line(
    placement: &Placement,
    centre: [f64; 2],
    dir: [f64; 2],
    reach: f64,
    pick: &str,
) -> Vec<Primitive> {
    let centre = placement.model_to_sheet(centre);
    chain_line(centre, dir, centre_line_reach(reach, placement.scale), pick)
}

/// How far a centre line is drawn from its middle, in sheet millimetres.
fn centre_line_reach(reach: f64, scale: f64) -> f64 {
    reach * scale + style::CENTRE_LINE_OVERSHOOT_MM
}

/// The two ends, in view model coordinates, of the centre line [`centre_mark`]
/// draws for a cylindrical or conical face.
pub(super) fn centre_line_span(
    frame: ViewFrame,
    projection: &Projection,
    face_index: usize,
    scale: f64,
) -> Option<[[f64; 2]; 2]> {
    let LastCentreMark::Line { centre, dir, reach } = face_axis(frame, projection, face_index)?
    else {
        return None;
    };
    let reach = centre_line_reach(reach, scale) / scale;
    Some([-reach, reach].map(|along| [centre[0] + dir[0] * along, centre[1] + dir[1] * along]))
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

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt()
}

/// How far `point` lies along `dir` from `origin`, negative behind it.
fn station_on(point: [f64; 2], origin: [f64; 2], dir: [f64; 2]) -> f64 {
    (point[0] - origin[0]) * dir[0] + (point[1] - origin[1]) * dir[1]
}

/// The drawing's arrowhead as a triangle: `tip`, then its base corners. It
/// points along `direction`, and without one there is no arrowhead.
pub(crate) fn arrow_points(tip: [f64; 2], direction: [f64; 2]) -> Option<[[f64; 2]; 3]> {
    let direction = unit(direction)?;
    let head = style::arrow_head();
    let base = [
        tip[0] - direction[0] * head.length_mm,
        tip[1] - direction[1] * head.length_mm,
    ];
    let across = [-direction[1], direction[0]];
    let half = head.half_width_mm;
    Some([
        tip,
        [base[0] + across[0] * half, base[1] + across[1] * half],
        [base[0] - across[0] * half, base[1] - across[1] * half],
    ])
}

fn unit(vector: [f64; 2]) -> Option<[f64; 2]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length])
    }
}
