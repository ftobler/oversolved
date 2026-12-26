//! Radius and diameter dimensions, on a face-on circle or its projected
//! ellipse: where the straight leader runs and which way its arrows point.

use crate::annotate::grab::DrawnSide;
use crate::annotate::label::{LabelBox, Lift, Rim, LABEL_GAP_MM};
use crate::annotate::Label;
use crate::style;

use super::{distance, unit, Pen};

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

    /// A radius or diameter leader on a circle or ellipse: one straight line
    /// through the centre toward the text, never bent. The text stands above
    /// it, clear of either arrow, so only the room inside the rim decides the
    /// arrows: a circle too small for them turns them outside, as a narrow
    /// linear dimension does. The line runs on under text outside the rim,
    /// and under any that a turned arrow's line passes. A radius on an arc
    /// whose leader leaves the drawn sweep overreaches the arc with an
    /// extension from its nearer end, so the arrow never lands on empty paper.
    fn radial(&mut self, label: &Label, rim: Rim, diameter: bool, span: Option<(f64, f64)>) {
        let c = rim.centre;
        let text = self.text_point();
        let toward = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([1.0, 0.0]);
        let back = [-toward[0], -toward[1]];
        let reach = rim.reach(toward);
        let label_box = LabelBox::new(text, label, self.readable_angle(toward), Lift::Above);

        // Two arrows share a diameter, one sits on a radius.
        let turned = if diameter {
            !self.arrows_fit(2, 2.0 * reach)
        } else {
            !self.arrows_fit(1, reach)
        };
        let past_rim = reach + if turned { self.outside_tail() } else { 0.0 };
        // Stations along the leader are sheet millimetres from the centre.
        let start = if diameter { -past_rim } else { 0.0 };
        let (_, far) = label_box.span_along(c, toward);
        let under_text = distance(c, text) > reach || (turned && far > reach);
        let end = if under_text {
            past_rim.max(far + LABEL_GAP_MM)
        } else {
            past_rim
        };
        let at = |station: f64| [c[0] + toward[0] * station, c[1] + toward[1] * station];
        self.line(at(start), at(end));

        let (near_arrow, far_arrow) = if turned {
            (toward, back)
        } else {
            (back, toward)
        };
        if diameter {
            self.arrow(at(-reach), near_arrow);
        }
        self.arrow(at(reach), far_arrow);
        self.sides = vec![DrawnSide::at_arrow(at(reach))];
        if let Some((from, to)) = span.filter(|_| !diameter).and_then(|span| {
            rim.extension(
                span,
                toward,
                style::EXTENSION_GAP_MM,
                style::EXTENSION_OVERSHOOT_MM,
            )
        }) {
            self.primitives.push(rim.arc(from, to, self.pen_style()));
        }
        self.label(&label_box);
    }
}
