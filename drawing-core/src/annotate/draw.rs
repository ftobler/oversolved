//! Turning a measured dimension into styled primitives, and one authored
//! centre mark or centre line.
//!
//! The drafting constants and the ISO/ANSI arrowheads live in `style.rs`; this
//! module only places them. Both standards draw every dimension on the `DIM`
//! layer, whose fill is the arrowhead ink.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::doc::features::{LastCentreMark, Standard};
use crate::layout::Placement;
use crate::projection::Projection;
use crate::style;

use super::anchor::{project, Line2};
use super::label::{LabelBox, Lift, Rim, LABEL_GAP_MM};
use super::value::Measurement;
use super::{DimensionContext, Label};

#[cfg(test)]
mod tests;

const HALF_PI: f64 = std::f64::consts::FRAC_PI_2;

pub(crate) fn dimension(
    context: &DimensionContext<'_>,
    label: &Label,
    measurement: &Measurement,
) -> Vec<Primitive> {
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

    /// A dimension line that ANSI breaks around its text: the stretch where
    /// the line runs within `LABEL_GAP_MM` of the label stays open. ISO keeps
    /// one line and stands the text above it.
    fn broken_line(&mut self, a: [f64; 2], b: [f64; 2], gap: Option<&LabelBox>) {
        let Some(label_box) = gap else {
            self.line(a, b);
            return;
        };
        let length = distance(a, b);
        let Some(direction) = unit([b[0] - a[0], b[1] - a[1]]) else {
            return;
        };
        let Some((low, high)) = label_box.clip_along(a, direction, LABEL_GAP_MM) else {
            self.line(a, b);
            return;
        };
        if low >= length || high <= 0.0 {
            self.line(a, b);
            return;
        }
        let at = |station: f64| [a[0] + direction[0] * station, a[1] + direction[1] * station];
        if low > 0.0 {
            self.line(a, at(low));
        }
        if high < length {
            self.line(at(high), b);
        }
    }

    /// A filled arrowhead whose tip is `tip` and which points along `direction`.
    fn arrow(&mut self, tip: [f64; 2], direction: [f64; 2]) {
        let Some(points) = self.arrow_points(tip, direction) else {
            return;
        };
        self.primitives.push(Primitive::LwPolyline {
            points: points.to_vec(),
            closed: true,
            style: self.pen_style(),
        });
    }

    /// The arrowhead triangle `arrow` would draw: tip, then its base corners.
    fn arrow_points(&self, tip: [f64; 2], direction: [f64; 2]) -> Option<[[f64; 2]; 3]> {
        let direction = unit(direction)?;
        let base = [
            tip[0] - direction[0] * self.arrows.length_mm,
            tip[1] - direction[1] * self.arrows.length_mm,
        ];
        let across = [-direction[1], direction[0]];
        let half = self.arrows.half_width_mm;
        Some([
            tip,
            [base[0] + across[0] * half, base[1] + across[1] * half],
            [base[0] - across[0] * half, base[1] - across[1] * half],
        ])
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

    /// Every line of a laid-out label: the main value, then any tolerance or
    /// limit text after it.
    fn label(&mut self, label_box: &LabelBox) {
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

    /// The label of a linear dimension, read along its dimension line: ISO
    /// stands it above the line, ANSI centres it on the line.
    fn linear_label(&self, centre: [f64; 2], label: &Label, line_dir: [f64; 2]) -> LabelBox {
        let lift = if self.standard == Standard::Iso {
            Lift::Above
        } else {
            Lift::Centred
        };
        LabelBox::new(centre, label, self.readable_angle(line_dir), lift)
    }

    /// The dimension line between the extension-line tips `da` and `db`, and
    /// its two arrowheads with their tips on those lines.
    ///
    /// With the text between the extension lines and room for both arrows,
    /// the line is `da..db` and the arrows point outward from inside it. A
    /// label reaching past either extension line, or extension lines too
    /// close for two arrowheads, turns the arrows outside, pointing in at the
    /// extension lines: the line then continues past each arrow by a tail
    /// and, on the text's side, on under the label (ISO, text above the line)
    /// or up to `LABEL_GAP_MM` short of it (ANSI, text on the line). The
    /// stretch between the extension lines stays drawn throughout.
    fn linear_run(&mut self, da: [f64; 2], db: [f64; 2], line_dir: [f64; 2], label_box: &LabelBox) {
        let iso = self.standard == Standard::Iso;
        // Stations along the line from `da`; `db` sits at `length` because
        // `line_dir` runs from `da` toward `db` whenever they differ.
        let length = distance(da, db);
        let (low, high) = if iso {
            label_box.span_along(da, line_dir)
        } else {
            label_box
                .clip_along(da, line_dir, 0.0)
                .unwrap_or_else(|| label_box.span_along(da, line_dir))
        };
        let past_low = low < -1e-9;
        let past_high = high > length + 1e-9;
        let room = 2.0 * self.arrows.length_mm + style::INSIDE_ARROWS_CLEARANCE_MM;
        let gap = (!iso).then_some(label_box);
        let back = [-line_dir[0], -line_dir[1]];
        if !past_low && !past_high && length >= room {
            self.broken_line(da, db, gap);
            self.arrow(da, back);
            self.arrow(db, line_dir);
            return;
        }
        let tail = self.arrows.length_mm + style::OUTSIDE_ARROW_TAIL_MM;
        let (mut start, mut end) = (-tail, length + tail);
        // A label wider than the whole span reaches past both lines; its
        // centre decides which side it reads from.
        let text_high = past_high && (!past_low || low + high >= length);
        let text_low = past_low && !text_high;
        // ISO runs on under the label to its far edge; ANSI stops
        // `LABEL_GAP_MM` clear of its near edge, and the break clears whatever
        // of the label still lies over the tail.
        let (clear_low, clear_high) = label_box
            .clip_along(da, line_dir, LABEL_GAP_MM)
            .unwrap_or((low - LABEL_GAP_MM, high + LABEL_GAP_MM));
        if text_high {
            end = end.max(if iso { high + LABEL_GAP_MM } else { clear_low });
        }
        if text_low {
            start = start.min(if iso { low - LABEL_GAP_MM } else { clear_high });
        }
        let at = |station: f64| [da[0] + line_dir[0] * station, da[1] + line_dir[1] * station];
        self.broken_line(at(start), at(end), gap);
        self.arrow(da, line_dir);
        self.arrow(db, back);
    }

    /// A point's distance to a line: the dimension line runs across the gap
    /// from the point's perpendicular foot on the line to the point, slid
    /// along the line to the text's station, and both extension lines run
    /// parallel to the line out to it.
    fn point_line(&mut self, label: &Label, point: [f64; 2], line: Line2) {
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
        self.extension(foot, da);
        self.extension(p, db);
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
        self.parallel_extensions(first_foot, first_span, dir);
        self.parallel_extensions(second_foot, second_span, dir);
        self.label(&label_box);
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
        let rim = Rim::circle(self.sheet(centre), radius * self.placement.scale);
        self.radial(label, rim, diameter, span);
    }

    /// A radius or diameter on a circle seen obliquely: the leader runs from
    /// the projected centre toward the text and its arrow tip lands where that
    /// ray meets the projected ellipse, as on a face-on circle.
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
        let scale = self.placement.scale;
        let u = [u[0] * scale, u[1] * scale];
        let v = [v[0] * scale, v[1] * scale];
        let Some(rim) = Rim::ellipse(self.sheet(centre), u, v) else {
            return;
        };
        self.radial(label, rim, diameter, span);
    }

    /// A radius or diameter leader on a circle or ellipse. The leader is one
    /// straight line through the centre toward the text, never bent: ISO
    /// stands the text above it and runs it on past the label, ANSI ends it
    /// in a landing beside horizontal text, and with the text inside the rim
    /// ISO lifts the text while ANSI breaks the line around it. A radius on
    /// an arc whose leader leaves the drawn sweep overreaches the arc with an
    /// extension from its nearer end, so the arrow never lands on empty
    /// paper.
    fn radial(&mut self, label: &Label, rim: Rim, diameter: bool, span: Option<(f64, f64)>) {
        let c = rim.centre;
        let text = self.text_point();
        let toward = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([1.0, 0.0]);
        let iso = self.standard == Standard::Iso;
        let lift = if iso { Lift::Above } else { Lift::Centred };
        let label_box = LabelBox::new(text, label, self.readable_angle(toward), lift);
        let outside = distance(c, text) > rim.reach(toward);
        // Where the line ends past the rim, and the ANSI shoulder after it.
        // ANSI aims its leader at the landing's start, so the landing beside
        // the text decides the leader direction; a landing that would start
        // inside the rim falls back to the inside drawing.
        let mut leader = toward;
        let mut tail: Option<[f64; 2]> = None;
        let mut landing: Option<([f64; 2], [f64; 2])> = None;
        if outside && iso {
            let (_, far) = label_box.span_along(c, toward);
            let end = (far + LABEL_GAP_MM).max(rim.reach(toward));
            tail = Some([c[0] + toward[0] * end, c[1] + toward[1] * end]);
        } else if outside {
            let shoulder = label_box.landing(toward[0] >= 0.0);
            let from = shoulder.0;
            // A leader that would clip the label's near corner (text close
            // above or below the centre) also falls back.
            if let Some(direction) = unit([from[0] - c[0], from[1] - c[1]]) {
                if distance(c, from) > rim.reach(direction) && !label_box.crossed_by(c, from) {
                    leader = direction;
                    tail = Some(from);
                    landing = Some(shoulder);
                }
            }
        }
        let reach = rim.reach(leader);
        let edge = [c[0] + leader[0] * reach, c[1] + leader[1] * reach];
        let start = if diameter {
            [c[0] - leader[0] * reach, c[1] - leader[1] * reach]
        } else {
            c
        };
        match tail {
            Some(end) => self.line(start, end),
            None => self.broken_line(start, edge, (!iso).then_some(&label_box)),
        }
        // An inside label reaching the rim would cover an arrow drawn inside
        // it; such an arrow turns round and points in from outside the rim,
        // the drafting answer to a radius with no room inside.
        let outward = |tip: [f64; 2], direction: [f64; 2]| {
            let inside = self.arrow_points(tip, direction);
            if tail.is_none() && inside.is_some_and(|points| label_box.crossed_by_polygon(&points))
            {
                [-direction[0], -direction[1]]
            } else {
                direction
            }
        };
        let start_arrow = outward(start, [-leader[0], -leader[1]]);
        let edge_arrow = outward(edge, leader);
        if diameter {
            self.arrow(start, start_arrow);
        } else if let Some(span) = span {
            if let Some((from, to)) = rim.extension(
                span,
                leader,
                style::EXTENSION_GAP_MM,
                style::EXTENSION_OVERSHOOT_MM,
            ) {
                self.primitives.push(rim.arc(from, to, self.pen_style()));
            }
        }
        self.arrow(edge, edge_arrow);
        if let Some((from, to)) = landing {
            self.line(from, to);
        }
        self.label(&label_box);
    }

    /// An angle's arc through the text point between its two legs. ISO
    /// reads the text along the arc's tangent there, lifted to the side away
    /// from the vertex; ANSI keeps it horizontal and breaks the arc around
    /// it.
    fn angle(&mut self, label: &Label, vertex: [f64; 2], r1: [f64; 2], r2: [f64; 2], sweep: f64) {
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
        let label_box = if self.standard == Standard::Iso {
            let angle = self.readable_angle([-toward[1], toward[0]]);
            let up = [-angle.sin(), angle.cos()];
            let lift = if up[0] * toward[0] + up[1] * toward[1] >= 0.0 {
                Lift::Above
            } else {
                Lift::Below
            };
            LabelBox::new(on_arc, label, angle, lift)
        } else {
            LabelBox::new(on_arc, label, 0.0, Lift::Centred)
        };
        let gap = if self.standard == Standard::Ansi {
            angular_gap(c, radius, toward, &label_box)
        } else {
            None
        };
        for (from, to) in subtract_gap((start, end), gap) {
            self.primitives.push(Primitive::Arc {
                centre: c,
                radius,
                start_angle: from,
                end_angle: to,
                ccw: true,
                style: self.pen_style(),
            });
        }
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
        self.label(&label_box);
    }
}

/// The angular stretch of an arc of `radius` about `c` that a label covers,
/// `LABEL_GAP_MM` of arc wider on each side, as absolute angles around the
/// label's direction `toward`. None when the label covers the vertex itself,
/// where no break can clear it.
fn angular_gap(
    c: [f64; 2],
    radius: f64,
    toward: [f64; 2],
    label_box: &LabelBox,
) -> Option<(f64, f64)> {
    if label_box.contains(c) {
        return None;
    }
    let centre = toward[1].atan2(toward[0]);
    // A box that misses the vertex spans less than half a turn around it, and
    // its own centre lies in that span, so offsets from `centre` never wrap.
    let (low, high) = label_box
        .corners()
        .iter()
        .map(|corner| {
            let angle = (corner[1] - c[1]).atan2(corner[0] - c[0]) - centre;
            (angle + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI
        })
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), offset| {
            (low.min(offset), high.max(offset))
        });
    let margin = LABEL_GAP_MM / radius;
    Some((centre + low - margin, centre + high + margin))
}

/// The pieces of the counter-clockwise arc `(start, end)` left after taking
/// out `gap` at any whole turn.
fn subtract_gap(arc: (f64, f64), gap: Option<(f64, f64)>) -> Vec<(f64, f64)> {
    let mut pieces = vec![arc];
    let Some((low, high)) = gap else {
        return pieces;
    };
    for turn in -2..=2 {
        let shift = f64::from(turn) * std::f64::consts::TAU;
        let (low, high) = (low + shift, high + shift);
        pieces = pieces
            .into_iter()
            .flat_map(|(from, to)| {
                if high <= from || low >= to {
                    return vec![(from, to)];
                }
                let mut kept = Vec::new();
                if low > from {
                    kept.push((from, low));
                }
                if high < to {
                    kept.push((high, to));
                }
                kept
            })
            .collect();
    }
    pieces.retain(|(from, to)| to - from > 1e-9);
    pieces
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
fn centre_cross(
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

/// One cylindrical or conical face's axis in view model coordinates, and how
/// far the face's projected segments reach along it. None when the axis points
/// at the viewer or nothing of the face is drawn.
pub(crate) fn face_axis(
    placement: &Placement,
    projection: &Projection,
    face_index: usize,
    origin: [f64; 3],
    axis: [f64; 3],
) -> Option<LastCentreMark> {
    let dir = unit(projected_direction(placement, axis))?;
    let centre = project(placement.frame, origin);
    let mut reach = 0.0_f64;
    for segment in &projection.segments {
        if segment.source_kind != 1 || segment.source as usize != face_index {
            continue;
        }
        let bbox = crate::layout::curve_bbox(&segment.curve);
        if !bbox.min[0].is_finite() {
            continue;
        }
        for corner in [bbox.min, bbox.max] {
            reach = reach.max(distance_on(corner, centre, dir));
        }
    }
    (reach > 0.0).then_some(LastCentreMark::Line { centre, dir, reach })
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

/// The dashed centre line along a projected axis, `CENTRE_LINE_OVERSHOOT_MM`
/// past the face on both sides.
fn centre_line(
    placement: &Placement,
    centre: [f64; 2],
    dir: [f64; 2],
    reach: f64,
    pick: &str,
) -> Vec<Primitive> {
    let centre = placement.model_to_sheet(centre);
    let reach = reach * placement.scale + style::CENTRE_LINE_OVERSHOOT_MM;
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
