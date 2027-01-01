//! Measuring one dimension and writing its text.
//!
//! A value is a model-space quantity of the referenced geometry, taken from
//! each anchor's 3D twin (`Model3`); the projected 2D only says where the
//! dimension is drawn. A principal view measures in its plane (the 3D anchors
//! flattened onto it, the standard reading that ignores depth), an
//! axonometric view measures true 3D, and a dimension's `space` overrides
//! either. The printed value is that length carried through the source's
//! `unit_to_mm` into the drawing's own unit, so a drawing's scale and the
//! source's unit never leak into a number.

use serde::{Deserialize, Serialize};

use crate::doc::features::{
    AnchorRole, DimKind, DimensionDef, LastDimension, LengthUnit, MeasureSpace, Tolerance,
};
use crate::frames::ViewFrame;
use crate::projection::{Projection, SurfaceFacts, Vec3};
use crate::style;

use super::anchor::{self, project, AnchorGeometry, AnchorState, Line2};
use super::extension::Element;
use super::grab::has_sides;
use super::model::{
    add3, cross, dot, length3, midpoint3, normalised, projected_direction, scale3, sub3, Circle3,
    Line3, Model3,
};
use super::{DimensionContext, DimensionStatus};

/// The sentence a `linear` dimension refuses with when its direction points
/// at the viewer, so its dimension line would have no length on the sheet.
const ALONG_VIEW_DIRECTION: &str =
    "measures along the viewing direction; it cannot be drawn in this view";

/// How far two lines may lean and still count as parallel. Lines on two parts
/// of an assembly carry the solved poses' noise, which `face_on` allows for by
/// the same margin; the dimension tool's `linesParallel` matches it.
const PARALLEL_TOL_RAD: f64 = anchor::FACE_ON_TOL_RAD;

/// One dimension's measured value, its label and the geometry the draw step
/// turns into lines.
#[derive(Clone, Debug)]
pub struct DimensionValue {
    /// The printed value in the drawing's unit; absent when the dimension is
    /// pending or refused.
    pub value: Option<f64>,
    pub text: Option<String>,
    pub label: Option<Label>,
    pub status: DimensionStatus,
    pub message: Option<String>,
    /// An anchor has no answer any more, so no edit of the dimension measures
    /// again. A refused value (a wrong space, say) is an error but not lost.
    pub lost: bool,
    pub measurement: Option<Measurement>,
    /// What the measurement's two extension lines leave from, in the order
    /// `TwoPoints` and `PointLine` name their ends. Every other measurement
    /// ignores them.
    pub(super) elements: [Element; 2],
    /// The measurement names the side of the stored `b` first.
    pub(super) swapped: bool,
    /// The model directions of an angle's two rays as measured, in the order
    /// of the stored anchors: what `rays` stores to hold this wedge.
    pub(super) rays: Option<[Vec3; 2]>,
    /// The value before the drawing's unit: millimetres, or degrees for an
    /// angle.
    pub quantity: Option<f64>,
    /// The thread the text names, on a thread's diameter.
    pub designation: Option<String>,
}

impl DimensionValue {
    fn failed(status: DimensionStatus, message: String) -> Self {
        Self {
            value: None,
            text: None,
            label: None,
            status,
            message: Some(message),
            lost: false,
            measurement: None,
            elements: Default::default(),
            swapped: false,
            rays: None,
            quantity: None,
            designation: None,
        }
    }

    fn unanchored(status: DimensionStatus, message: String) -> Self {
        Self {
            lost: status == DimensionStatus::Error,
            ..Self::failed(status, message)
        }
    }
}

/// The text pieces a dimension draws: a main line, an inline suffix (a
/// tolerance, a degree sign is already in `main`), and a deviation or limit
/// stacked above and below.
#[derive(Clone, Debug, PartialEq)]
pub struct Label {
    pub main: String,
    pub suffix: Option<String>,
    pub above: Option<String>,
    pub below: Option<String>,
}

impl Label {
    /// The one-line text an MCP row or a status readout shows.
    pub fn flat(&self) -> String {
        let mut out = self.main.clone();
        if let Some(suffix) = &self.suffix {
            out.push(' ');
            out.push_str(suffix);
        }
        if let Some(above) = &self.above {
            out.push(' ');
            out.push_str(above);
        }
        if let Some(below) = &self.below {
            out.push('/');
            out.push_str(below);
        }
        out
    }
}

/// The geometry a value is drawn from, in the view's model 2D frame. It never
/// carries the value itself: that comes from the 3D anchors.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Measurement {
    /// Two points joined by a dimension line. `direction` is that line's
    /// view-2D direction (absent: along `a` to `b`); `extensions` are the
    /// extension-line directions an axonometric view offers, the projected
    /// model axes perpendicular in 3D to what is measured (empty: extension
    /// lines run perpendicular to the dimension line).
    TwoPoints {
        a: [f64; 2],
        b: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "[f64; 2]"))]
        direction: Option<[f64; 2]>,
        extensions: Vec<[f64; 2]>,
    },
    /// A point's perpendicular distance to a line.
    PointLine { point: [f64; 2], line: Line2 },
    /// Two parallel lines' separation, with the drawn ends of each line that
    /// has them.
    ParallelLines {
        first: Line2,
        second: Line2,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "[[f64; 2]; 2]"))]
        first_span: Option<[[f64; 2]; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "[[f64; 2]; 2]"))]
        second_span: Option<[[f64; 2]; 2]>,
    },
    /// A circle or arc, drawn as a radius or a diameter leader. A radius on an
    /// arc carries its angular span, so a leader past the sweep overreaches
    /// the arc with an extension arc.
    Circle {
        centre: [f64; 2],
        radius: f64,
        diameter: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "(f64, f64)"))]
        span: Option<(f64, f64)>,
    },
    /// A circle seen obliquely, which projects to the ellipse
    /// `centre + cos t * u + sin t * v`; its leader ends on that ellipse.
    /// An arc carries its projected angular span `(start, end)` so a radius
    /// leader past the drawn sweep overreaches it as a face-on arc does.
    Ellipse {
        centre: [f64; 2],
        u: [f64; 2],
        v: [f64; 2],
        diameter: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "(f64, f64)"))]
        span: Option<(f64, f64)>,
    },
    /// Two lines meeting at a vertex, with the drawn sweep in radians. A span
    /// is the drawn ends of the edge its ray lies on, which may lie on either
    /// side of the vertex.
    Angle {
        vertex: [f64; 2],
        r1: [f64; 2],
        r2: [f64; 2],
        sweep: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "[[f64; 2]; 2]"))]
        r1_span: Option<[[f64; 2]; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "[[f64; 2]; 2]"))]
        r2_span: Option<[[f64; 2]; 2]>,
    },
}

impl Measurement {
    /// The same geometry in units `factor` times smaller. Directions, angular
    /// spans and the sweep carry no length.
    pub(crate) fn scaled(&self, factor: f64) -> Self {
        let point = |p: [f64; 2]| [p[0] * factor, p[1] * factor];
        let ends = |span: [[f64; 2]; 2]| span.map(point);
        let line = |line: Line2| Line2 {
            point: point(line.point),
            dir: line.dir,
        };
        match self.clone() {
            Self::TwoPoints {
                a,
                b,
                direction,
                extensions,
            } => Self::TwoPoints {
                a: point(a),
                b: point(b),
                direction,
                extensions,
            },
            Self::PointLine { point: p, line: l } => Self::PointLine {
                point: point(p),
                line: line(l),
            },
            Self::ParallelLines {
                first,
                second,
                first_span,
                second_span,
            } => Self::ParallelLines {
                first: line(first),
                second: line(second),
                first_span: first_span.map(ends),
                second_span: second_span.map(ends),
            },
            Self::Circle {
                centre,
                radius,
                diameter,
                span,
            } => Self::Circle {
                centre: point(centre),
                radius: radius * factor,
                diameter,
                span,
            },
            Self::Ellipse {
                centre,
                u,
                v,
                diameter,
                span,
            } => Self::Ellipse {
                centre: point(centre),
                u: point(u),
                v: point(v),
                diameter,
                span,
            },
            Self::Angle {
                vertex,
                r1,
                r2,
                sweep,
                r1_span,
                r2_span,
            } => Self::Angle {
                vertex: point(vertex),
                r1,
                r2,
                sweep,
                r1_span: r1_span.map(ends),
                r2_span: r2_span.map(ends),
            },
        }
    }
}

/// One anchor as a value reads it: its view geometry for drawing, its raw 3D
/// twin, and that twin in the space the dimension measures in.
struct Side<'a> {
    view: &'a AnchorGeometry,
    raw: Model3,
    model: Model3,
    /// The anchor names one point of its element, such as an edge's end.
    is_point: bool,
}

impl<'a> Side<'a> {
    fn new(
        view: &'a AnchorGeometry,
        role: &AnchorRole,
        frame: ViewFrame,
        space: MeasureSpace,
        cut_depth: Option<f64>,
    ) -> Self {
        let mut raw = view.model;
        if let Some(depth) = cut_depth {
            raw.place_at_depth(frame.n, depth);
        }
        let model = match space {
            MeasureSpace::ViewPlane => raw.flatten(frame.n),
            MeasureSpace::Model => raw,
        };
        Side {
            view,
            raw,
            model,
            is_point: role.names_point(),
        }
    }

    /// The line a distance is measured to, on the sheet and in the model. An
    /// edge's end still knows its edge, but is measured as the point it is.
    fn distance_line(&self) -> Option<(Line2, Line3)> {
        self.view
            .line
            .zip(self.model.line)
            .filter(|_| !self.is_point)
    }
}

/// The space a dimension measures in: its own override, else the view's
/// default (a principal view in its plane, an axonometric view in 3D).
pub fn effective_space(def: &DimensionDef, frame: ViewFrame) -> MeasureSpace {
    def.space.unwrap_or_else(|| view_space(frame))
}

/// A view's default measuring space: in its plane for a principal view, true
/// 3D for an axonometric one.
pub fn view_space(frame: ViewFrame) -> MeasureSpace {
    if frame.is_principal() {
        MeasureSpace::ViewPlane
    } else {
        MeasureSpace::Model
    }
}

pub(crate) fn measure(context: &DimensionContext<'_>) -> DimensionValue {
    let def = context.def;
    let a = anchor::resolve_with_placement(
        &def.a,
        context.projection,
        context.placement.frame,
        context.generation,
        context.source_doc_id,
        context.resolutions,
        context.placement.scale,
        Some(context.placement),
    );
    let b = def.b.as_ref().map(|anchor| {
        anchor::resolve_with_placement(
            anchor,
            context.projection,
            context.placement.frame,
            context.generation,
            context.source_doc_id,
            context.resolutions,
            context.placement.scale,
            Some(context.placement),
        )
    });
    if let Some(message) = state_failure(context, &a, b.as_ref()) {
        // A failure outranks a pending sibling: red, never grey, when any
        // anchor is ambiguous or lost.
        let failing = [Some(a.state), b.as_ref().map(|b| b.state)]
            .into_iter()
            .flatten()
            .any(|state| matches!(state, AnchorState::Ambiguous | AnchorState::Unresolved));
        let status = if failing {
            DimensionStatus::Error
        } else {
            DimensionStatus::Pending
        };
        return DimensionValue::unanchored(status, message);
    }
    let Some(geometry_a) = &a.geometry else {
        return DimensionValue::unanchored(DimensionStatus::Error, lost_reference(context, None));
    };
    let geometry_b = b.as_ref().and_then(|b| b.geometry.as_ref());
    let frame = context.placement.frame;
    let space = effective_space(def, frame);
    let side_a = Side::new(geometry_a, &def.a.role, frame, space, context.cut_depth);
    let side_b = geometry_b
        .zip(def.b.as_ref())
        .map(|(view, anchor)| Side::new(view, &anchor.role, frame, space, context.cut_depth));
    if space == MeasureSpace::Model
        && (!side_a.model.has_depth() || side_b.as_ref().is_some_and(|b| !b.model.has_depth()))
    {
        return DimensionValue::failed(
            DimensionStatus::Error,
            format!(
                "{} in {} measures in 3D, but its reference has no model depth in this view; \
                 measure it in 2D",
                context.dimension_label, context.view_label
            ),
        );
    }
    let outcome = match def.kind {
        DimKind::Linear => linear(context, space, &side_a, side_b.as_ref()),
        DimKind::Aligned => aligned(frame, &side_a, side_b.as_ref()),
        DimKind::Radius | DimKind::Diameter => {
            radial(def, context, space, &side_a, side_b.as_ref())
        }
        DimKind::Angle => angle(context, space, &side_a, side_b.as_ref()),
    };
    let (measurement, model_value) = match outcome {
        Ok(pair) => pair,
        // A value refusal is the warning itself, the plan's sentence, so the
        // status card shows exactly what the rule says.
        Err(message) => return DimensionValue::failed(DimensionStatus::Error, message),
    };
    let quantity = if def.kind == DimKind::Angle {
        model_value.to_degrees()
    } else {
        model_value * unit_to_mm(context)
    };
    let designation = designation_of(def, geometry_a);
    let swapped = side_b
        .as_ref()
        .is_some_and(|side_b| names_b_first(&measurement, &side_a, side_b));
    let (value, label) = printed(context, quantity, designation.as_deref());
    DimensionValue {
        value: Some(value),
        text: Some(label.flat()),
        label: Some(label),
        status: DimensionStatus::Ok,
        message: None,
        lost: false,
        elements: elements_of(geometry_a, geometry_b, swapped, context.projection),
        swapped,
        rays: side_b
            .as_ref()
            .and_then(|side_b| measured_rays(&measurement, swapped, &side_a, side_b)),
        measurement: Some(measurement),
        quantity: Some(quantity),
        designation,
    }
}

/// Whether a measurement of two anchors names the stored `b` first.
fn names_b_first(measurement: &Measurement, a: &Side<'_>, b: &Side<'_>) -> bool {
    match measurement {
        // `aligned` takes the line from whichever anchor is one.
        Measurement::PointLine { .. } => a.distance_line().is_some(),
        // The sector starts on the line its first ray runs along.
        Measurement::Angle { r1, .. } => {
            let off = |side: &Side<'_>| {
                side.view
                    .line
                    .map_or(f64::INFINITY, |line| cross2(*r1, line.dir).abs())
            };
            off(a) > off(b)
        }
        // A thread's two lines come in the thread's own order.
        Measurement::ParallelLines { first, .. } => {
            let off = |side: &Side<'_>| {
                let [x, y] = side.view.point;
                cross2([x - first.point[0], y - first.point[1]], first.dir).abs()
            };
            off(a) > off(b) + 1e-9
        }
        _ => false,
    }
}

/// The model direction of the ray an angle measures on each stored anchor.
fn measured_rays(
    measurement: &Measurement,
    swapped: bool,
    a: &Side<'_>,
    b: &Side<'_>,
) -> Option<[Vec3; 2]> {
    let Measurement::Angle { r1, r2, .. } = measurement else {
        return None;
    };
    let ray = |side: &Side<'_>, drawn: [f64; 2]| {
        // The true 3D direction where it is known, not the one flattened into
        // the view, so the wedge stays the meant one if `space` changes.
        let model = if side.raw.has_depth() {
            side.raw.line
        } else {
            side.model.line
        };
        Some(scale3(model?.dir, sense(drawn, side.view.line?.dir)))
    };
    let (on_a, on_b) = if swapped { (*r2, *r1) } else { (*r1, *r2) };
    Some([ray(a, on_a)?, ray(b, on_b)?])
}

/// The element behind each end of a measurement, in the order the measurement
/// names them. A single anchor is measured from end to end, so both ends lie on
/// it.
fn elements_of(
    a: &AnchorGeometry,
    b: Option<&AnchorGeometry>,
    swapped: bool,
    projection: Option<&Projection>,
) -> [Element; 2] {
    let b = b.unwrap_or(a);
    let [of_a, of_b] =
        [(a, b), (b, a)].map(|(view, other)| Element::beside(view, other, projection));
    if swapped {
        [of_b, of_a]
    } else {
        [of_a, of_b]
    }
}

/// A quantity as this dimension prints it: its value in the drawing's unit and
/// the label with the text override, decimals and tolerance applied. A
/// `designation` names a thread, which reads better than its diameter.
fn printed(
    context: &DimensionContext<'_>,
    quantity: f64,
    designation: Option<&str>,
) -> (f64, Label) {
    let def = context.def;
    let value = if def.kind != DimKind::Angle && context.unit == LengthUnit::Inch {
        quantity / 25.4
    } else {
        quantity
    };
    let precision = def
        .precision
        .unwrap_or_else(|| style::default_decimals(context.unit, value));
    (value, label_for(def, value, precision, designation))
}

/// The thread a diameter prints instead of its number. A radius or a distance
/// from the same line is an ordinary number.
fn designation_of(def: &DimensionDef, a: &AnchorGeometry) -> Option<String> {
    let thread = a.thread.as_ref()?;
    (def.kind == DimKind::Diameter)
        .then(|| thread.designation.clone())
        .flatten()
}

/// The unit the projection's coordinates are in. The placement of a view with
/// no projection assumes millimetres too, so both agree.
fn unit_to_mm(context: &DimensionContext<'_>) -> f64 {
    context
        .projection
        .map(|projection| projection.unit_to_mm)
        .unwrap_or(1.0)
}

/// What a good measurement leaves behind to draw a lost dimension from. It is
/// in millimetres, so a source that changes its unit, or has not loaded yet,
/// still places it right.
pub(crate) fn remember(
    context: &DimensionContext<'_>,
    value: &DimensionValue,
) -> Option<LastDimension> {
    let quantity = value.quantity.filter(|quantity| quantity.is_finite())?;
    Some(LastDimension {
        quantity,
        measurement: value.measurement.as_ref()?.scaled(unit_to_mm(context)),
        swapped: value.swapped,
        designation: value.designation.clone(),
    })
}

/// The label and view geometry of a remembered measurement, ready to draw.
pub(crate) fn recall(context: &DimensionContext<'_>, last: &LastDimension) -> (Label, Measurement) {
    let (_, label) = printed(context, last.quantity, last.designation.as_deref());
    (label, last.measurement.scaled(1.0 / unit_to_mm(context)))
}

/// What is left to do about an annotation that shows no side to drag.
pub(crate) const INSERT_AGAIN: &str = "Delete it and insert a new one.";

/// The sentence a dimension or centre mark with a lost reference shows, with
/// the reason when the view knows one, and what the user can do about it.
pub(crate) fn lost_message(label: &str, view: &str, detail: Option<&str>, remedy: &str) -> String {
    let detail = detail.map_or_else(String::new, |detail| format!(": {detail}"));
    format!("{label} in {view} lost its reference{detail}. {remedy}")
}

/// A dimension drawn from its last state can be repaired by hand if it has
/// sides to drag. One that never measured shows only a mark.
fn remedy(context: &DimensionContext<'_>) -> &'static str {
    if context.last.is_some() && has_sides(context.def) {
        "Drag its lost side to a new place, or delete it."
    } else {
        INSERT_AGAIN
    }
}

fn lost_reference(context: &DimensionContext<'_>, detail: Option<&str>) -> String {
    lost_message(
        &context.dimension_label,
        &context.view_label,
        detail,
        remedy(context),
    )
}

/// The dimension-level state: any ambiguous or unresolved anchor is red, any
/// pending anchor is grey. The message names the dimension and its view, never
/// an id.
fn state_failure(
    context: &DimensionContext<'_>,
    a: &super::anchor::AnchorAnswer,
    b: Option<&super::anchor::AnchorAnswer>,
) -> Option<String> {
    let states = [Some(a.state), b.map(|b| b.state)];
    if states.contains(&Some(AnchorState::Ambiguous)) {
        return Some(format!(
            "{} in {} matches more than one element. {}",
            context.dimension_label,
            context.view_label,
            remedy(context)
        ));
    }
    if states.contains(&Some(AnchorState::Unresolved)) {
        let detail = [Some(a.detail.as_deref()), b.map(|b| b.detail.as_deref())]
            .into_iter()
            .flatten()
            .find_map(|detail| detail);
        return Some(lost_reference(context, detail));
    }
    if states.contains(&Some(AnchorState::Pending)) {
        return Some(format!(
            "{} in {} waits for the projection",
            context.dimension_label, context.view_label
        ));
    }
    None
}

/// The component of the 3D separation along the dimension's model direction.
/// In the view plane the direction is flattened first, so a principal view
/// reads exactly its sheet-axis distance.
fn linear(
    context: &DimensionContext<'_>,
    space: MeasureSpace,
    a: &Side<'_>,
    b: Option<&Side<'_>>,
) -> Result<(Measurement, f64), String> {
    let frame = context.placement.frame;
    let Some(along) = context.def.along.and_then(normalised) else {
        return Err("a linear dimension needs its model direction".to_string());
    };
    let along = match space {
        MeasureSpace::ViewPlane => normalised(sub3(along, scale3(frame.n, dot(along, frame.n)))),
        MeasureSpace::Model => Some(along),
    }
    .ok_or_else(|| ALONG_VIEW_DIRECTION.to_string())?;
    let direction = anchor::normalised2(projected_direction(frame, along))
        .ok_or_else(|| ALONG_VIEW_DIRECTION.to_string())?;
    let (pa, pb, a3, b3) = match (a.view.span.zip(a.model.span), b) {
        (Some((span, span3)), None) => (span[0], span[1], span3[0], span3[1]),
        (_, Some(b)) => (a.view.point, b.view.point, a.model.point, b.model.point),
        _ => return Err("needs two anchors or one line".to_string()),
    };
    let value = dot(sub3(b3, a3), along).abs();
    Ok((
        Measurement::TwoPoints {
            a: pa,
            b: pb,
            direction: Some(direction),
            extensions: axonometric_extensions(frame, along),
        },
        value,
    ))
}

fn aligned(
    frame: ViewFrame,
    a: &Side<'_>,
    b: Option<&Side<'_>>,
) -> Result<(Measurement, f64), String> {
    let Some(b) = b else {
        // One anchor: its own line's length.
        if let (Some(span), Some(span3), Some(raw)) = (a.view.span, a.model.span, a.raw.span) {
            return Ok((
                Measurement::TwoPoints {
                    a: span[0],
                    b: span[1],
                    direction: None,
                    extensions: axonometric_extensions(frame, sub3(raw[1], raw[0])),
                },
                length3(sub3(span3[1], span3[0])),
            ));
        }
        return Err("needs two anchors or one line".to_string());
    };
    match (a.distance_line(), b.distance_line()) {
        (Some((first, first3)), Some((second, second3))) => {
            let across = length3(cross(first3.dir, second3.dir));
            if across <= PARALLEL_TOL_RAD {
                // From middle to middle, not between ends: at a solved pose's
                // lean a far end would add its reach to the distance.
                let on_line = |side: &Side<'_>| {
                    side.model
                        .span
                        .map_or(side.model.point, |[start, end]| midpoint3(start, end))
                };
                let value = length3(cross(sub3(on_line(b), on_line(a)), first3.dir));
                return Ok((
                    Measurement::ParallelLines {
                        first,
                        second,
                        first_span: a.view.span,
                        second_span: b.view.span,
                    },
                    value,
                ));
            }
            let angle = across.atan2(dot(first3.dir, second3.dir)).to_degrees();
            Err(format!(
                "needs two parallel lines; these meet at {angle:.1} degrees"
            ))
        }
        (Some((line, line3)), None) => Ok((
            Measurement::PointLine {
                point: b.view.point,
                line,
            },
            length3(cross(sub3(b.model.point, line3.point), line3.dir)),
        )),
        (None, Some((line, line3))) => Ok((
            Measurement::PointLine {
                point: a.view.point,
                line,
            },
            length3(cross(sub3(a.model.point, line3.point), line3.dir)),
        )),
        (None, None) => Ok((
            Measurement::TwoPoints {
                a: a.view.point,
                b: b.view.point,
                direction: None,
                extensions: axonometric_extensions(frame, sub3(b.raw.point, a.raw.point)),
            },
            length3(sub3(b.model.point, a.model.point)),
        )),
    }
}

/// The extension-line directions of an axonometric linear or aligned
/// dimension: each projected model axis perpendicular in 3D to the measured
/// direction (ISO 129-1 isometric practice), skipping one that would run
/// along the dimension line itself. A principal view offers none, so its
/// extension lines stay perpendicular on the sheet, where the two agree.
fn axonometric_extensions(frame: ViewFrame, measured: Vec3) -> Vec<[f64; 2]> {
    if frame.is_principal() {
        return Vec::new();
    }
    let Some(measured) = normalised(measured) else {
        return Vec::new();
    };
    let line = anchor::normalised2(projected_direction(frame, measured));
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        .into_iter()
        .filter(|axis| dot(*axis, measured).abs() <= 1e-6)
        .filter_map(|axis| anchor::normalised2(projected_direction(frame, axis)))
        .filter(|extension| line.is_none_or(|line| cross2(line, *extension).abs() > 0.1))
        .collect()
}

fn radial(
    def: &DimensionDef,
    context: &DimensionContext<'_>,
    space: MeasureSpace,
    a: &Side<'_>,
    b: Option<&Side<'_>>,
) -> Result<(Measurement, f64), String> {
    let frame = context.placement.frame;
    if def.kind == DimKind::Diameter {
        if let Some(across) = thread_diameter(a, b) {
            return Ok(across);
        }
        if let (Some(b), AnchorRole::Outline { extreme }) = (b, &def.a.role) {
            if matches!(
                def.b.as_ref().map(|anchor| &anchor.role),
                Some(AnchorRole::Outline { .. })
            ) {
                // The two extremes must name one cylindrical or conical face;
                // two faces would measure a gap, not a diameter.
                // The resolved rows tell apart the instances of one part, which
                // share the face's query.
                let shared = a.view.face.filter(|face| b.view.face == Some(*face));
                let facts = context
                    .projection
                    .zip(shared)
                    .map(|(projection, face)| &projection.faces[face].facts);
                let Some(SurfaceFacts::Cylinder { axis, .. } | SurfaceFacts::Cone { axis, .. }) =
                    facts
                else {
                    return Err(
                        "diameter across outlines needs two extremes of one cylindrical face"
                            .to_string(),
                    );
                };
                let axis = *axis;
                let separation = sub3(b.model.point, a.model.point);
                let mut direction = [0.0, 0.0];
                direction[extreme.axis()] = 1.0;
                let value = if anchor::face_on(axis, frame.n) {
                    // Seen along its axis the face has no rulings, only the
                    // extremes of its round outline.
                    dot(separation, [frame.x, frame.y][extreme.axis()]).abs()
                } else {
                    // The two rulings stand one diameter apart across the axis
                    // in the measuring space, at any lean.
                    if let Some(along) = anchor::normalised2(projected_direction(frame, axis)) {
                        let across = [-along[1], along[0]];
                        let sign = 1.0_f64.copysign(across[extreme.axis()]);
                        direction = across.map(|component| component * sign);
                    }
                    let axis = match space {
                        MeasureSpace::ViewPlane => sub3(axis, scale3(frame.n, dot(axis, frame.n))),
                        MeasureSpace::Model => axis,
                    };
                    let axis = normalised(axis).unwrap_or_default();
                    length3(sub3(separation, scale3(axis, dot(separation, axis))))
                };
                return Ok((
                    Measurement::TwoPoints {
                        a: a.view.point,
                        b: b.view.point,
                        direction: Some(direction),
                        extensions: Vec::new(),
                    },
                    value,
                ));
            }
        }
    }
    let noun = if def.kind == DimKind::Radius {
        "Radius"
    } else {
        "Diameter"
    };
    let diameter = def.kind == DimKind::Diameter;
    let Some(circle3) = a.model.circle else {
        if a.view.axis.is_some() {
            return Err(match space {
                MeasureSpace::ViewPlane => {
                    format!("{noun} needs the circle seen face on in this view")
                }
                MeasureSpace::Model => format!("{noun} needs a circle not seen edge on"),
            });
        }
        return Err(match def.kind {
            DimKind::Radius => "Radius needs the circle seen face on in this view".to_string(),
            _ => "Diameter needs a circle or two outline extremes".to_string(),
        });
    };
    // A shaft's thin thread arc sits at the minor radius, but its diameter callout
    // is the thread's major diameter, as the side view already reports.
    let value = if diameter {
        a.view
            .thread
            .as_ref()
            .map_or(circle3.radius, |thread| thread.radius)
            * 2.0
    } else {
        circle3.radius
    };
    if let (true, Some(along), None) = (diameter, def.along, b) {
        let raw = a.raw.circle.unwrap_or(circle3);
        return Ok((linear_diameter(frame, raw, along)?, value));
    }
    let measurement = match a.view.circle {
        Some(circle) => Measurement::Circle {
            centre: circle.centre,
            radius: circle.radius,
            diameter,
            span: a.view.arc_span,
        },
        None => {
            // Seen obliquely: any orthonormal pair across the axis spans the
            // circle, and its projection the ellipse the view draws.
            let raw = a.raw.circle.unwrap_or(circle3);
            let helper = if raw.axis[0].abs() < 0.9 {
                [1.0, 0.0, 0.0]
            } else {
                [0.0, 1.0, 0.0]
            };
            let (Some(e1), Some(axis)) =
                (normalised(cross(raw.axis, helper)), normalised(raw.axis))
            else {
                return Err(format!("{noun} needs a circle not seen edge on"));
            };
            let e2 = cross(axis, e1);
            let u = projected_direction(frame, scale3(e1, raw.radius));
            let v = projected_direction(frame, scale3(e2, raw.radius));
            if cross2(u, v).abs() <= 1e-12 {
                return Err(format!("{noun} needs a circle not seen edge on"));
            }
            Measurement::Ellipse {
                centre: project(frame, raw.centre),
                u,
                v,
                diameter,
                span: a.view.arc_span,
            }
        }
    };
    Ok((measurement, value))
}

/// A thread's major diameter where the bore is seen from the side, measured
/// across both of its major lines whichever of them was picked. A second anchor
/// has to be on the same thread.
fn thread_diameter(a: &Side<'_>, b: Option<&Side<'_>>) -> Option<(Measurement, f64)> {
    let thread = a.view.thread.as_ref()?;
    let same = |b: &Side<'_>| b.view.thread.as_ref().map(|other| other.row) == Some(thread.row);
    let [first, second] = thread.lines.filter(|_| b.is_none_or(same))?;
    Some((
        Measurement::ParallelLines {
            first: anchor::line_between(first[0], first[1])?,
            second: anchor::line_between(second[0], second[1])?,
            first_span: Some(first),
            second_span: Some(second),
        },
        thread.radius * 2.0,
    ))
}

/// A linear diameter: the circle's two extremes along `along`, drawn as a
/// linear dimension across the circle. The direction is taken into the
/// circle's plane first, so the extremes are the ends of the diameter it names
/// at any lean; the value stays the circle's own diameter.
fn linear_diameter(frame: ViewFrame, circle: Circle3, along: Vec3) -> Result<Measurement, String> {
    let across = normalised(circle.axis)
        .and_then(|axis| normalised(sub3(along, scale3(axis, dot(along, axis)))))
        .ok_or_else(|| "a linear diameter's direction runs along the circle's axis".to_string())?;
    let direction = anchor::normalised2(projected_direction(frame, across))
        .ok_or_else(|| ALONG_VIEW_DIRECTION.to_string())?;
    let reach = scale3(across, circle.radius);
    Ok(Measurement::TwoPoints {
        a: project(frame, sub3(circle.centre, reach)),
        b: project(frame, add3(circle.centre, reach)),
        direction: Some(direction),
        extensions: axonometric_extensions(frame, across),
    })
}

/// The angle between two edges. The dimension's stored rays fix which ray of
/// each line is meant, and the text only chooses between that wedge and the one
/// opposite; without them the sector holding the text fixes it, chosen on the
/// sheet. The value is the angle between those rays' model directions, so a
/// right-angled corner reads 90 in an isometric view where it draws as 120 or
/// 60.
fn angle(
    context: &DimensionContext<'_>,
    space: MeasureSpace,
    a: &Side<'_>,
    b: Option<&Side<'_>>,
) -> Result<(Measurement, f64), String> {
    let Some(b) = b else {
        return Err("needs two line anchors".to_string());
    };
    let (Some((first, first3)), Some((second, second3))) =
        (a.view.line.zip(a.model.line), b.view.line.zip(b.model.line))
    else {
        return Err("needs two line anchors".to_string());
    };
    if cross2(first.dir, second.dir).abs() <= PARALLEL_TOL_RAD {
        return Err("needs two lines that are not parallel".to_string());
    }
    let Some(vertex) = intersection(first, second) else {
        return Err("needs two lines that are not parallel".to_string());
    };
    let text = [
        context.def.text_at[0] / context.placement.scale.max(1e-12),
        context.def.text_at[1] / context.placement.scale.max(1e-12),
    ];
    let toward_text = [text[0] - vertex[0], text[1] - vertex[1]];
    let frame = context.placement.frame;
    let held = context.def.rays.and_then(|[on_a, on_b]| {
        Some([
            along_ray(first, first3, on_a, frame, space)?,
            along_ray(second, second3, on_b, frame, space)?,
        ])
    });
    let sector = match held {
        Some([on_first, on_second]) => Some(held_sector(on_first, on_second, toward_text)),
        // Two rays and their opposites are two sectors, so with one side's
        // sense open the text decides between all four.
        None => angle_sector(first.dir, second.dir, toward_text),
    }
    .ok_or_else(|| "needs two lines that are not parallel".to_string())?;
    let (r1, r2, sweep) = (sector.from, sector.to, sector.sweep);
    // Each ray lies on its own line: the sector may start on either anchor.
    let from_first = (first, first3, a.view.span);
    let from_second = (second, second3, b.view.span);
    let ((from_line, from3, r1_span), (to_line, to3, r2_span)) = if sector.from_second {
        (from_second, from_first)
    } else {
        (from_first, from_second)
    };
    let d1 = scale3(from3.dir, sense(r1, from_line.dir));
    let d2 = scale3(to3.dir, sense(r2, to_line.dir));
    let across = length3(cross(d1, d2));
    if across <= PARALLEL_TOL_RAD {
        return Err("needs two lines that are not parallel".to_string());
    }
    Ok((
        Measurement::Angle {
            vertex,
            r1,
            r2,
            sweep,
            r1_span,
            r2_span,
        },
        across.atan2(dot(d1, d2)),
    ))
}

/// Which way along `line` a ray on it runs: 1 with it, -1 against it.
fn sense(ray: [f64; 2], line: [f64; 2]) -> f64 {
    if dot2(ray, line) < 0.0 {
        -1.0
    } else {
        1.0
    }
}

/// A line's drawn direction, turned to run the way its stored `ray` does. The
/// edge's own direction may reverse with any rebuild. `None` for a line square
/// to the ray, which a re-picked side can be: neither way is nearer.
fn along_ray(
    line: Line2,
    line3: Line3,
    ray: Vec3,
    frame: ViewFrame,
    space: MeasureSpace,
) -> Option<[f64; 2]> {
    // Depth the measurement ignores has no say in the sense either.
    let ray = normalised(match space {
        MeasureSpace::ViewPlane => sub3(ray, scale3(frame.n, dot(ray, frame.n))),
        MeasureSpace::Model => ray,
    })?;
    let along = dot(ray, line3.dir);
    (along.abs() > PARALLEL_TOL_RAD).then(|| line.dir.map(|part| part * along.signum()))
}

/// One sector between two lines: unit rays `from` and `to` and the positive
/// counter-clockwise sweep from one to the other.
#[derive(Clone, Copy)]
pub(crate) struct Sector {
    pub(crate) from: [f64; 2],
    pub(crate) to: [f64; 2],
    pub(crate) sweep: f64,
    /// `from` lies on the second line (and `to` on the first).
    from_second: bool,
}

/// The sector holding the text, its sweep no larger than a straight angle.
/// Two crossing lines make four sectors, two acute and two obtuse, and the
/// sweep may start on either line, so the text reaches every one of them,
/// as the part sketcher's angle does; a text on no sector (exactly on a ray)
/// takes the narrowest.
pub(crate) fn angle_sector(
    first: [f64; 2],
    second: [f64; 2],
    toward_text: [f64; 2],
) -> Option<Sector> {
    let text_angle = toward_text[1]
        .atan2(toward_text[0])
        .rem_euclid(std::f64::consts::TAU);
    let rays = |line: [f64; 2]| [line, [-line[0], -line[1]]];
    let mut best: Option<Sector> = None;
    for (from_second, starts, ends) in [(false, first, second), (true, second, first)] {
        for from in rays(starts) {
            for to in rays(ends) {
                let sweep =
                    (to[1].atan2(to[0]) - from[1].atan2(from[0])).rem_euclid(std::f64::consts::TAU);
                if sweep <= 1e-12 || sweep > std::f64::consts::PI + 1e-9 {
                    continue;
                }
                let sector = Sector {
                    from,
                    to,
                    sweep,
                    from_second,
                };
                let start = from[1].atan2(from[0]).rem_euclid(std::f64::consts::TAU);
                if (text_angle - start).rem_euclid(std::f64::consts::TAU) <= sweep + 1e-9 {
                    return Some(sector);
                }
                if best.is_none_or(|seen| sweep < seen.sweep) {
                    best = Some(sector);
                }
            }
        }
    }
    best
}

/// The wedge between two unit rays, or the one opposite the vertex when the
/// text is nearer to that. Both measure the same angle.
pub(crate) fn held_sector(first: [f64; 2], second: [f64; 2], toward_text: [f64; 2]) -> Sector {
    let bisector = [first[0] + second[0], first[1] + second[1]];
    let turn = sense(toward_text, bisector);
    let [first, second] = [first, second].map(|ray| ray.map(|part| part * turn));
    let sweep = cross2(first, second).atan2(dot2(first, second));
    let (from, to, from_second) = if sweep < 0.0 {
        (second, first, true)
    } else {
        (first, second, false)
    };
    Sector {
        from,
        to,
        sweep: sweep.abs(),
        from_second,
    }
}

fn label_for(def: &DimensionDef, value: f64, precision: u8, designation: Option<&str>) -> Label {
    let (prefix, suffix) = match def.kind {
        DimKind::Diameter => ("\u{00d8}", ""),
        DimKind::Radius => ("R", ""),
        DimKind::Angle => ("", "\u{00b0}"),
        _ => ("", ""),
    };
    let measured = designation.map_or_else(
        || format!("{prefix}{}{suffix}", format_number(value, precision)),
        str::to_string,
    );
    let main = match &def.text {
        Some(text) => text.replace("<>", &measured),
        None => measured,
    };
    let tolerance_decimals = precision.max(2);
    let (mut inline, mut above, mut below) = (None, None, None);
    if let Some(tolerance) = &def.tolerance {
        match tolerance {
            Tolerance::Symmetric { value } => {
                inline = Some(format!(
                    "\u{00b1}{}",
                    format_number(*value, tolerance_decimals)
                ));
            }
            Tolerance::Deviation { upper, lower } => {
                above = Some(format_signed(*upper, tolerance_decimals));
                below = Some(format_signed(*lower, tolerance_decimals));
            }
            Tolerance::Limits { upper, lower } => {
                above = Some(format_number(value + upper, tolerance_decimals));
                below = Some(format_number(value + lower, tolerance_decimals));
            }
        }
    }
    Label {
        main,
        suffix: inline,
        above,
        below,
    }
}

fn format_number(value: f64, decimals: u8) -> String {
    let rounded = if value.abs() < 0.5 * 10_f64.powi(-(decimals as i32)) {
        0.0
    } else {
        value
    };
    format!("{rounded:.prec$}", prec = decimals as usize)
}

fn format_signed(value: f64, decimals: u8) -> String {
    if value < 0.0 {
        format_number(value, decimals)
    } else {
        format!("+{}", format_number(value, decimals))
    }
}

fn intersection(first: Line2, second: Line2) -> Option<[f64; 2]> {
    let denominator = cross2(first.dir, second.dir);
    if denominator.abs() <= 1e-12 {
        return None;
    }
    let delta = [
        second.point[0] - first.point[0],
        second.point[1] - first.point[1],
    ];
    let t = cross2(delta, second.dir) / denominator;
    Some([
        first.point[0] + first.dir[0] * t,
        first.point[1] + first.dir[1] * t,
    ])
}

fn cross2(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn dot2(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
