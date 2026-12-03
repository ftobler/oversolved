//! Measuring one dimension and writing its text.
//!
//! The measurement is in the view's model 2D frame; the printed value is that
//! length carried through the source's `unit_to_mm` into the drawing's own
//! unit, so a drawing's scale and the source's unit never leak into a number.

use crate::doc::features::{AnchorRole, DimKind, DimensionDef, LengthUnit, Tolerance};
use crate::style;

use super::anchor::{self, AnchorGeometry, AnchorState, Line2};
use super::{DimensionContext, DimensionStatus};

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
    pub measurement: Option<Measurement>,
}

impl DimensionValue {
    fn failed(status: DimensionStatus, message: String) -> Self {
        Self {
            value: None,
            text: None,
            label: None,
            status,
            message: Some(message),
            measurement: None,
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

/// The geometry a value is drawn from, in the view's model 2D frame.
#[derive(Clone, Debug, PartialEq)]
pub enum Measurement {
    /// Two points, optionally on one axis (linear), else an aligned distance.
    TwoPoints {
        a: [f64; 2],
        b: [f64; 2],
        axis: Option<usize>,
    },
    /// A single line edge's projected extent along one axis.
    LineExtent { span: [[f64; 2]; 2], axis: usize },
    /// A point's perpendicular distance to a line.
    PointLine { point: [f64; 2], line: Line2 },
    /// Two parallel lines' separation.
    ParallelLines { first: Line2, second: Line2 },
    /// A circle or arc, drawn as a radius or a diameter leader.
    Circle {
        centre: [f64; 2],
        radius: f64,
        diameter: bool,
    },
    /// Two lines meeting at a vertex, with the measured sweep in radians.
    Angle {
        vertex: [f64; 2],
        r1: [f64; 2],
        r2: [f64; 2],
        sweep: f64,
    },
}

pub(crate) fn measure(context: &DimensionContext<'_>) -> DimensionValue {
    let def = context.def;
    let a = anchor::resolve(
        &def.a,
        context.projection,
        context.placement.frame,
        context.generation,
        context.source_doc_id,
        context.resolutions,
        context.placement.scale,
    );
    let b = def.b.as_ref().map(|anchor| {
        anchor::resolve(
            anchor,
            context.projection,
            context.placement.frame,
            context.generation,
            context.source_doc_id,
            context.resolutions,
            context.placement.scale,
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
        return DimensionValue::failed(status, message);
    }
    let Some(geometry_a) = &a.geometry else {
        return DimensionValue::failed(
            DimensionStatus::Error,
            format!(
                "{} in {} lost its reference",
                context.dimension_label, context.view_label
            ),
        );
    };
    let geometry_b = b.as_ref().and_then(|b| b.geometry.as_ref());
    let unit_to_mm = context
        .projection
        .map(|projection| projection.unit_to_mm)
        .unwrap_or(1.0);
    let per_unit = if context.unit == LengthUnit::Inch {
        25.4
    } else {
        1.0
    };
    let to_value = |model: f64| model * unit_to_mm / per_unit;
    let outcome = match def.kind {
        DimKind::LinearH => linear(geometry_a, geometry_b, 0),
        DimKind::LinearV => linear(geometry_a, geometry_b, 1),
        DimKind::Aligned => aligned(geometry_a, geometry_b),
        DimKind::Radius | DimKind::Diameter => radial(def, context, geometry_a, geometry_b),
        DimKind::Angle => angle(context, geometry_a, geometry_b),
    };
    let (measurement, model_value) = match outcome {
        Ok(pair) => pair,
        // A value refusal is the warning itself, the plan's sentence, so the
        // status card shows exactly what the rule says.
        Err(message) => return DimensionValue::failed(DimensionStatus::Error, message),
    };
    let degrees = def.kind == DimKind::Angle;
    let value = if degrees {
        model_value.to_degrees()
    } else {
        to_value(model_value)
    };
    let precision = def
        .precision
        .unwrap_or_else(|| style::default_decimals(context.standard, context.unit, value));
    let label = label_for(def, value, precision);
    DimensionValue {
        value: Some(value),
        text: Some(label.flat()),
        label: Some(label),
        status: DimensionStatus::Ok,
        message: None,
        measurement: Some(measurement),
    }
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
            "{} in {} reference is ambiguous: re-pick it",
            context.dimension_label, context.view_label
        ));
    }
    if states.contains(&Some(AnchorState::Unresolved)) {
        let detail = [Some(a.detail.as_deref()), b.map(|b| b.detail.as_deref())]
            .into_iter()
            .flatten()
            .next()
            .flatten();
        return Some(match detail {
            Some(detail) => format!(
                "{} in {} lost its reference: {detail}",
                context.dimension_label, context.view_label
            ),
            None => format!(
                "{} in {} lost its reference",
                context.dimension_label, context.view_label
            ),
        });
    }
    if states.contains(&Some(AnchorState::Pending)) {
        return Some(format!(
            "{} in {} waits for the projection",
            context.dimension_label, context.view_label
        ));
    }
    None
}

fn linear(
    a: &AnchorGeometry,
    b: Option<&AnchorGeometry>,
    axis: usize,
) -> Result<(Measurement, f64), String> {
    match (a.span, b) {
        (Some(span), None) => {
            let value = (span[1][axis] - span[0][axis]).abs();
            Ok((Measurement::LineExtent { span, axis }, value))
        }
        (_, Some(b)) => {
            let value = (b.point[axis] - a.point[axis]).abs();
            Ok((
                Measurement::TwoPoints {
                    a: a.point,
                    b: b.point,
                    axis: Some(axis),
                },
                value,
            ))
        }
        _ => Err("needs two anchors or one line".to_string()),
    }
}

fn aligned(a: &AnchorGeometry, b: Option<&AnchorGeometry>) -> Result<(Measurement, f64), String> {
    let Some(b) = b else {
        // One anchor: its own line's length.
        if let Some(span) = a.span {
            let dx = span[1][0] - span[0][0];
            let dy = span[1][1] - span[0][1];
            return Ok((
                Measurement::TwoPoints {
                    a: span[0],
                    b: span[1],
                    axis: None,
                },
                (dx * dx + dy * dy).sqrt(),
            ));
        }
        return Err("needs two anchors or one line".to_string());
    };
    match (a.line, b.line) {
        (Some(first), Some(second)) => {
            let cross = cross2(first.dir, second.dir);
            if cross.abs() <= 1e-9 {
                let value = perpendicular(second.point, first);
                return Ok((Measurement::ParallelLines { first, second }, value));
            }
            let angle = cross.abs().atan2(dot2(first.dir, second.dir)).to_degrees();
            Err(format!(
                "needs two parallel lines; these meet at {angle:.1} degrees"
            ))
        }
        (Some(line), None) => Ok((
            Measurement::PointLine {
                point: b.point,
                line,
            },
            perpendicular(b.point, line),
        )),
        (None, Some(line)) => Ok((
            Measurement::PointLine {
                point: a.point,
                line,
            },
            perpendicular(a.point, line),
        )),
        (None, None) => {
            let dx = b.point[0] - a.point[0];
            let dy = b.point[1] - a.point[1];
            Ok((
                Measurement::TwoPoints {
                    a: a.point,
                    b: b.point,
                    axis: None,
                },
                (dx * dx + dy * dy).sqrt(),
            ))
        }
    }
}

fn radial(
    def: &DimensionDef,
    context: &DimensionContext<'_>,
    a: &AnchorGeometry,
    b: Option<&AnchorGeometry>,
) -> Result<(Measurement, f64), String> {
    if def.kind == DimKind::Diameter {
        if let (Some(b), AnchorRole::Outline { extreme }) = (b, &def.a.role) {
            if matches!(
                def.b.as_ref().map(|anchor| &anchor.role),
                Some(AnchorRole::Outline { .. })
            ) {
                // The two extremes must name one cylindrical or conical face;
                // two faces would measure a gap, not a diameter.
                let same_face = def
                    .b
                    .as_ref()
                    .is_some_and(|anchor| anchor.r#ref == def.a.r#ref);
                if !same_face || !is_revolution_face(context.projection, &def.a.r#ref) {
                    return Err(
                        "diameter across outlines needs two extremes of one cylindrical face"
                            .to_string(),
                    );
                }
                let axis = extreme.axis();
                let value = (b.point[axis] - a.point[axis]).abs();
                return Ok((
                    Measurement::TwoPoints {
                        a: a.point,
                        b: b.point,
                        axis: Some(axis),
                    },
                    value,
                ));
            }
        }
    }
    let Some(circle) = a.circle else {
        return Err(match def.kind {
            DimKind::Radius => "Radius needs the circle seen face on in this view".to_string(),
            _ => "Diameter needs a circle or two outline extremes".to_string(),
        });
    };
    let normal = context
        .projection
        .map(|projection| projection.frame.dir)
        .unwrap_or([0.0, 0.0, 1.0]);
    if let Some(axis) = a.axis {
        if !parallel(axis, normal) {
            let noun = if def.kind == DimKind::Radius {
                "Radius"
            } else {
                "Diameter"
            };
            return Err(format!("{noun} needs the circle seen face on in this view"));
        }
    }
    let diameter = def.kind == DimKind::Diameter;
    let value = if diameter {
        circle.radius * 2.0
    } else {
        circle.radius
    };
    Ok((
        Measurement::Circle {
            centre: circle.centre,
            radius: circle.radius,
            diameter,
        },
        value,
    ))
}

fn angle(
    context: &DimensionContext<'_>,
    a: &AnchorGeometry,
    b: Option<&AnchorGeometry>,
) -> Result<(Measurement, f64), String> {
    let Some(b) = b else {
        return Err("needs two line anchors".to_string());
    };
    let (Some(first), Some(second)) = (a.line, b.line) else {
        return Err("needs two line anchors".to_string());
    };
    if cross2(first.dir, second.dir).abs() <= 1e-9 {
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
    let (r1, r2, sweep) = angle_sector(first.dir, second.dir, toward_text)
        .ok_or_else(|| "needs two lines that are not parallel".to_string())?;
    Ok((
        Measurement::Angle {
            vertex,
            r1,
            r2,
            sweep,
        },
        sweep,
    ))
}

/// The ray pair whose sector holds the text, as unit rays and a positive
/// counter-clockwise sweep no larger than a straight angle.
fn angle_sector(
    first: [f64; 2],
    second: [f64; 2],
    toward_text: [f64; 2],
) -> Option<([f64; 2], [f64; 2], f64)> {
    let text_angle = toward_text[1]
        .atan2(toward_text[0])
        .rem_euclid(std::f64::consts::TAU);
    let mut best: Option<([f64; 2], [f64; 2], f64)> = None;
    for d1 in [first, [-first[0], -first[1]]] {
        for d2 in [second, [-second[0], -second[1]]] {
            let sweep = d2[1].atan2(d2[0]) - d1[1].atan2(d1[0]);
            let sweep = sweep.rem_euclid(std::f64::consts::TAU);
            if sweep <= 1e-12 || sweep > std::f64::consts::PI + 1e-9 {
                continue;
            }
            let start = d1[1].atan2(d1[0]).rem_euclid(std::f64::consts::TAU);
            let inside = (text_angle - start).rem_euclid(std::f64::consts::TAU) <= sweep + 1e-9;
            if inside {
                return Some((d1, d2, sweep));
            }
            if match best {
                None => true,
                Some((_, _, seen)) => sweep < seen,
            } {
                best = Some((d1, d2, sweep));
            }
        }
    }
    best
}

fn label_for(def: &DimensionDef, value: f64, precision: u8) -> Label {
    let (prefix, suffix) = match def.kind {
        DimKind::Diameter => ("\u{00d8}", ""),
        DimKind::Radius => ("R", ""),
        DimKind::Angle => ("", "\u{00b0}"),
        _ => ("", ""),
    };
    let printed = format_number(value, precision);
    let measured = format!("{prefix}{printed}{suffix}");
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

fn perpendicular(point: [f64; 2], line: Line2) -> f64 {
    let offset = [point[0] - line.point[0], point[1] - line.point[1]];
    cross2(offset, line.dir).abs()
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

/// Whether the ref names a cylindrical or conical face of the projection.
fn is_revolution_face(projection: Option<&crate::projection::Projection>, reference: &str) -> bool {
    let Some(projection) = projection else {
        return false;
    };
    projection
        .faces
        .iter()
        .find(|face| projection.face_query(face) == Some(reference))
        .is_some_and(|face| {
            matches!(
                face.facts,
                crate::projection::SurfaceFacts::Cylinder { .. }
                    | crate::projection::SurfaceFacts::Cone { .. }
            )
        })
}

fn parallel(axis: [f64; 3], normal: [f64; 3]) -> bool {
    let cross = [
        axis[1] * normal[2] - axis[2] * normal[1],
        axis[2] * normal[0] - axis[0] * normal[2],
        axis[0] * normal[1] - axis[1] * normal[0],
    ];
    let length = (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]).sqrt();
    let a = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    let n = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt();
    a > 0.0 && n > 0.0 && length <= 1e-9 * a * n
}

fn cross2(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn dot2(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
