//! The model-space (3D) side of an anchor, the only input a dimension value
//! reads, plus the small vector algebra it needs.
//!
//! A value is a model-space quantity of the referenced geometry; the view only
//! decides where it is drawn. A principal view still measures in its plane,
//! which is the same 3D anchor flattened onto that plane (`Model3::flatten`),
//! so a view's scale or placement can never leak into a number.

use crate::frames::ViewFrame;
use crate::projection::Vec3;

use super::anchor::face_on;

/// A model-space line: one point and its unit direction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Line3 {
    pub point: Vec3,
    pub dir: Vec3,
}

/// A model-space circle or arc: centre, radius and unit axis.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Circle3 {
    pub centre: Vec3,
    pub radius: f64,
    pub axis: Vec3,
}

/// What a model-space anchor knows about its depth along the view normal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Depth3 {
    /// Every position is known in 3D.
    Known,
    /// A section cut curve: its depth is the cut plane's, known to the
    /// section request and applied by `place_at_depth` before use.
    OnCutPlane,
    /// An outline whose silhouette has no closed-form depth in this view.
    Unknown,
}

/// The model-space twin of an anchor's view geometry, in the frame the
/// projection's rows are in. It mirrors the 2D fields one for one (a `line`
/// exactly when the view draws a line, a `span` exactly when the view has
/// one), so flattening it onto the view plane gives the view geometry back.
/// Dimension values read only this; the draw step reads only the 2D fields.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Model3 {
    pub point: Vec3,
    pub line: Option<Line3>,
    pub span: Option<[Vec3; 2]>,
    /// A circle or arc seen at any angle except edge on.
    pub circle: Option<Circle3>,
    /// How much the view fixes the anchor's depth. An anchor with unknown
    /// depth cannot measure in 3D; only a cut curve is placed by its plane.
    pub depth: Depth3,
}

impl Model3 {
    pub(crate) fn point(point: Vec3) -> Self {
        Self {
            point,
            line: None,
            span: None,
            circle: None,
            depth: Depth3::Known,
        }
    }

    /// Whether every position is in known 3D, the requirement for measuring
    /// in the model space.
    pub(crate) fn has_depth(&self) -> bool {
        self.depth == Depth3::Known
    }

    /// Move every position of a section cut curve onto its cut plane at
    /// `depth` along `n`. The anchor was lifted at depth zero, so the shift is
    /// the whole depth; directions lie in the view plane and stay. An anchor
    /// with unknown depth is never moved, and a known one is left alone.
    pub(crate) fn place_at_depth(&mut self, n: Vec3, depth: f64) {
        if self.depth != Depth3::OnCutPlane {
            return;
        }
        let shift = |p: Vec3| add3(p, scale3(n, depth));
        self.point = shift(self.point);
        if let Some(line) = &mut self.line {
            line.point = shift(line.point);
        }
        if let Some(span) = &mut self.span {
            *span = [shift(span[0]), shift(span[1])];
        }
        if let Some(circle) = &mut self.circle {
            circle.centre = shift(circle.centre);
        }
        self.depth = Depth3::Known;
    }

    /// The anchor seen in the view plane: every position loses its component
    /// along `n`, a line keeps its in-plane direction, and a circle survives
    /// only when it is seen face on (an oblique circle draws an ellipse, whose
    /// in-plane size is not a circle's). Depth no longer matters, so the result
    /// counts as known.
    pub(crate) fn flatten(&self, n: Vec3) -> Self {
        let drop_depth = |p: Vec3| sub3(p, scale3(n, dot(p, n)));
        Self {
            point: drop_depth(self.point),
            line: self.line.and_then(|line| {
                normalised(drop_depth(line.dir)).map(|dir| Line3 {
                    point: drop_depth(line.point),
                    dir,
                })
            }),
            span: self.span.map(|[a, b]| [drop_depth(a), drop_depth(b)]),
            circle: self
                .circle
                .filter(|circle| face_on(circle.axis, n))
                .map(|circle| Circle3 {
                    centre: drop_depth(circle.centre),
                    radius: circle.radius,
                    axis: n,
                }),
            depth: Depth3::Known,
        }
    }
}

/// The model point at `depth` along `n` whose projection is `point`.
pub(crate) fn lift_at(frame: ViewFrame, point: [f64; 2], depth: f64) -> Vec3 {
    add3(
        add3(scale3(frame.x, point[0]), scale3(frame.y, point[1])),
        scale3(frame.n, depth),
    )
}

pub(crate) fn line3_between(p0: Vec3, p1: Vec3) -> Option<Line3> {
    normalised(sub3(p1, p0)).map(|dir| Line3 { point: p0, dir })
}

pub(crate) fn midpoint3(a: Vec3, b: Vec3) -> Vec3 {
    scale3(add3(a, b), 0.5)
}

pub(crate) fn add3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub(crate) fn sub3(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(crate) fn scale3(a: Vec3, factor: f64) -> Vec3 {
    [a[0] * factor, a[1] * factor, a[2] * factor]
}

pub(crate) fn length3(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

pub(crate) fn normalised(vector: Vec3) -> Option<Vec3> {
    let length = length3(vector);
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length, vector[2] / length])
    }
}

pub(crate) fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub(crate) fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A model direction as seen on the sheet: its components along the view's
/// sheet right and sheet up.
pub(crate) fn projected_direction(frame: ViewFrame, direction: Vec3) -> [f64; 2] {
    [dot(direction, frame.x), dot(direction, frame.y)]
}
