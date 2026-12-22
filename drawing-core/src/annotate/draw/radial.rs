//! Radius and diameter dimensions, on a face-on circle or its projected
//! ellipse: where the straight leader runs, which way its arrows point, and
//! what follows from the label sitting on, beside or past the rim.

use crate::annotate::label::{
    clamp_angle_into_span, wrap_half_turn, LabelBox, Lift, Rim, LABEL_GAP_MM,
};
use crate::annotate::Label;
use crate::doc::features::Standard;
use crate::style;

use super::{distance, unit, Pen};

/// What a radial dimension is drawn on, whatever its label does.
struct Radial {
    rim: Rim,
    diameter: bool,
    span: Option<(f64, f64)>,
}

/// One way to run the leader. It always passes through the centre; stations
/// along `leader` are sheet millimetres from there.
struct Run {
    leader: [f64; 2],
    /// Both arrows stand outside the rim and point in at it.
    turned: bool,
    /// The station the line ends at, on the text's side.
    end: f64,
    /// The line opens where the label lies on it.
    broken: bool,
    /// The ANSI shoulder that carries the line on to the label.
    landing: Option<([f64; 2], [f64; 2])>,
}

impl Radial {
    fn at(&self, leader: [f64; 2], station: f64) -> [f64; 2] {
        let c = self.rim.centre;
        [c[0] + leader[0] * station, c[1] + leader[1] * station]
    }

    /// How far `leader` lies past the nearer end of the drawn arc, in
    /// radians; None on the arc or on a full circle.
    fn off_sweep(&self, leader: [f64; 2]) -> Option<f64> {
        let angle = leader[1].atan2(leader[0]);
        let (start, end) = self.span?;
        let nearest = clamp_angle_into_span(angle, start, end);
        (nearest != angle).then(|| wrap_half_turn(angle - nearest).abs())
    }
}

impl Pen<'_> {
    pub(super) fn circle(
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
    pub(super) fn ellipse(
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
    /// straight line through the centre, never bent: ISO aims it at the text,
    /// which stands above it, and runs it on past the label; ANSI ends it in
    /// a landing beside horizontal text, or breaks it around a label with no
    /// room for one. A circle too small for its arrowheads turns them outside
    /// the rim, as a narrow linear dimension does. A radius on an arc whose
    /// leader leaves the drawn sweep overreaches the arc with an extension
    /// from its nearer end, so the arrow never lands on empty paper.
    fn radial(&mut self, label: &Label, rim: Rim, diameter: bool, span: Option<(f64, f64)>) {
        let radial = Radial {
            rim,
            diameter,
            span,
        };
        let c = rim.centre;
        let text = self.text_point();
        let toward = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([1.0, 0.0]);
        let iso = self.standard == Standard::Iso;
        let lift = if iso { Lift::Above } else { Lift::Centred };
        let label_box = LabelBox::new(text, label, self.readable_angle(toward), lift);
        let outside = distance(c, text) > rim.reach(toward);
        let run = if iso {
            self.iso_run(&radial, &label_box, toward, outside)
        } else {
            self.ansi_run(&radial, &label_box, toward, outside)
        };

        let start = radial.at(run.leader, self.run_start(&radial, &run));
        let end = radial.at(run.leader, run.end);
        self.broken_line(start, end, run.broken.then_some(&label_box));
        for (tip, direction) in self.run_arrows(&radial, &run) {
            self.arrow(tip, direction);
        }
        if let Some((from, to)) = span.filter(|_| !diameter).and_then(|span| {
            rim.extension(
                span,
                run.leader,
                style::EXTENSION_GAP_MM,
                style::EXTENSION_OVERSHOOT_MM,
            )
        }) {
            self.primitives.push(rim.arc(from, to, self.pen_style()));
        }
        if let Some((from, to)) = run.landing {
            self.line(from, to);
        }
        self.label(&label_box);
    }

    /// Whether the rim along `leader` is too small to hold its arrows: two
    /// across a diameter, one along a radius.
    fn tight(&self, radial: &Radial, leader: [f64; 2]) -> bool {
        let reach = radial.rim.reach(leader);
        if radial.diameter {
            !self.arrows_fit(2, 2.0 * reach)
        } else {
            !self.arrows_fit(1, reach)
        }
    }

    /// A leader that ends at the rim, or one arrow and its tail past it.
    fn plain_run(&self, radial: &Radial, leader: [f64; 2], turned: bool) -> Run {
        let tail = if turned { self.outside_tail() } else { 0.0 };
        Run {
            leader,
            turned,
            end: radial.rim.reach(leader) + tail,
            broken: false,
            landing: None,
        }
    }

    /// The station a run's line starts at: the centre for a radius, the far
    /// rim point, or the tail of the arrow outside it, for a diameter.
    fn run_start(&self, radial: &Radial, run: &Run) -> f64 {
        if radial.diameter {
            -self.plain_run(radial, run.leader, run.turned).end
        } else {
            0.0
        }
    }

    /// The tip and pointing direction of each arrowhead of a run.
    fn run_arrows(&self, radial: &Radial, run: &Run) -> Vec<([f64; 2], [f64; 2])> {
        let reach = radial.rim.reach(run.leader);
        let ahead = run.leader;
        let back = [-ahead[0], -ahead[1]];
        let (near, far) = if run.turned {
            (ahead, back)
        } else {
            (back, ahead)
        };
        let mut arrows = Vec::new();
        if radial.diameter {
            arrows.push((radial.at(run.leader, -reach), near));
        }
        arrows.push((radial.at(run.leader, reach), far));
        arrows
    }

    fn arrows_clear(&self, radial: &Radial, run: &Run, label_box: &LabelBox) -> bool {
        self.run_arrows(radial, run)
            .into_iter()
            .filter_map(|(tip, direction)| self.arrow_points(tip, direction))
            .all(|points| !label_box.crossed_by_polygon(&points))
    }

    /// ISO text stands above the leader, clear of either arrow, so only the
    /// room inside the rim decides the arrows. The line runs on under text
    /// outside the rim, and under any that a turned arrow's line passes.
    fn iso_run(
        &self,
        radial: &Radial,
        label_box: &LabelBox,
        toward: [f64; 2],
        outside: bool,
    ) -> Run {
        let mut run = self.plain_run(radial, toward, self.tight(radial, toward));
        let (_, far) = label_box.span_along(radial.rim.centre, toward);
        if outside || (run.turned && far > radial.rim.reach(toward)) {
            run.end = run.end.max(far + LABEL_GAP_MM);
        }
        run
    }

    /// ANSI text is horizontal and centred on its text point, so the leader
    /// has to be led to it, broken around it, or led past it. In order: a
    /// landing beside text outside the rim; the line toward the text, broken
    /// around it, with its arrows inside and else outside; and, when the
    /// label covers the rim point itself and so either arrow, the leader
    /// turned just far enough to pass beside the label. A label over the
    /// centre, or within half an arrow's width of it, leaves no clear leader,
    /// and the broken line stands.
    fn ansi_run(
        &self,
        radial: &Radial,
        label_box: &LabelBox,
        toward: [f64; 2],
        outside: bool,
    ) -> Run {
        if let Some(run) = outside
            .then(|| self.landing_run(radial, label_box, toward))
            .flatten()
        {
            return run;
        }
        if !self.tight(radial, toward) {
            let inside = Run {
                broken: true,
                ..self.plain_run(radial, toward, false)
            };
            if self.arrows_clear(radial, &inside, label_box) {
                return inside;
            }
        }
        let mut turned = Run {
            broken: true,
            ..self.plain_run(radial, toward, true)
        };
        // Text farther out than the arrow's tail still gets the line up to it.
        if let Some((near, _)) = label_box.clip_along(radial.rim.centre, toward, LABEL_GAP_MM) {
            turned.end = turned.end.max(near);
        }
        if self.arrows_clear(radial, &turned, label_box) {
            return turned;
        }
        self.beside_run(radial, label_box, toward).unwrap_or(turned)
    }

    /// The leader aimed at the start of a landing beside the label. None when
    /// the landing would start inside the rim or in the space of an arrow
    /// turned outside it, or when the leader or its arrow would clip the
    /// label's near corner (text close above or below the centre).
    fn landing_run(&self, radial: &Radial, label_box: &LabelBox, toward: [f64; 2]) -> Option<Run> {
        let c = radial.rim.centre;
        let shoulder = label_box.landing(toward[0] >= 0.0);
        let from = shoulder.0;
        let leader = unit([from[0] - c[0], from[1] - c[1]])?;
        let run = self.plain_run(radial, leader, self.tight(radial, leader));
        let end = distance(c, from);
        let clear = !label_box.crossed_by(c, from) && self.arrows_clear(radial, &run, label_box);
        (end > run.end && clear).then_some(Run {
            end,
            landing: Some(shoulder),
            ..run
        })
    }

    /// The leader turned off the text direction until it passes
    /// `LABEL_GAP_MM` beside the label. Of the two sides, one that keeps the
    /// arrow on a drawn arc wins; with both off it, the one nearer an end of
    /// the arc, whose extension then never runs back through the label. After
    /// that the smaller turn, then the leader under the text, where ISO has it.
    fn beside_run(&self, radial: &Radial, label_box: &LabelBox, toward: [f64; 2]) -> Option<Run> {
        let c = radial.rim.centre;
        let (low, high) =
            label_box.directions_from(c, |corner| (LABEL_GAP_MM / corner).min(1.0).asin())?;
        let under_first = if toward[0] >= 0.0 {
            [low, high]
        } else {
            [high, low]
        };
        let mut best: Option<(f64, Run)> = None;
        for angle in under_first {
            let leader = [angle.cos(), angle.sin()];
            let run = self.plain_run(radial, leader, self.tight(radial, leader));
            let start = radial.at(leader, self.run_start(radial, &run));
            if label_box.crossed_by(start, radial.at(leader, run.end))
                || !self.arrows_clear(radial, &run, label_box)
            {
                continue;
            }
            // The cosine of the turn; leaving the sweep costs more than any
            // turn, and more the longer the extension arc back to it.
            let aligned = leader[0] * toward[0] + leader[1] * toward[1];
            let score = aligned - radial.off_sweep(leader).map_or(0.0, |past| 4.0 + past);
            if best.as_ref().is_none_or(|(seen, _)| score > seen + 1e-9) {
                best = Some((score, run));
            }
        }
        best.map(|(_, run)| run)
    }
}
