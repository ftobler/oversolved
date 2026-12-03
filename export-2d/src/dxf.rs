//! AC1015 (R2000) DXF writer.
//!
//! R2000 from the first line, never R12: SPLINE, ELLIPSE and LWPOLYLINE only
//! exist from R2000 on, and the sheet metal flat needs SPLINE for a sampled
//! contour. The writer is pure: a `Drawing` in, UTF-8 DXF text out. It writes a
//! header, one LAYER table and the ENTITIES section, and nothing else, so a
//! golden file is readable and a diff names the primitive that moved.

use crate::{Drawing, Primitive, Unit, P2};

/// The DXF text for one drawing, ASCII with the entity order preserved.
pub fn write_dxf(drawing: &Drawing) -> String {
    let mut out = String::new();
    header(&mut out, drawing.unit);
    tables(&mut out, drawing);
    out.push_str("0\nSECTION\n2\nENTITIES\n");
    for primitive in &drawing.primitives {
        entity(&mut out, primitive);
    }
    out.push_str("0\nENDSEC\n0\nEOF\n");
    out
}

fn header(out: &mut String, unit: Unit) {
    out.push_str("0\nSECTION\n2\nHEADER\n");
    pair(out, 9, "$ACADVER");
    pair(out, 1, "AC1015");
    pair(out, 9, "$INSUNITS");
    pair(out, 70, &unit.insunits().to_string());
    out.push_str("0\nENDSEC\n");
}

fn tables(out: &mut String, drawing: &Drawing) {
    let layers = drawing.layers();
    out.push_str("0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n");
    pair(out, 70, &layers.len().to_string());
    for layer in layers {
        out.push_str("0\nLAYER\n");
        pair(out, 2, layer);
        // Layer flags 0 (not frozen, not locked) and colour 7 (white/black by
        // background). A layer's names carry the meaning; the writer does not
        // invent colours the sheet series never authored.
        pair(out, 70, "0");
        pair(out, 62, "7");
        pair(out, 6, "CONTINUOUS");
    }
    out.push_str("0\nENDTAB\n0\nENDSEC\n");
}

fn entity(out: &mut String, primitive: &Primitive) {
    let style = primitive.style();
    match primitive {
        Primitive::Line { a, b, .. } => {
            out.push_str("0\nLINE\n");
            pair(out, 8, &style.layer);
            point(out, 10, *a);
            point(out, 11, *b);
        }
        Primitive::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } => {
            if !radius.is_finite() || *radius <= 0.0 {
                return;
            }
            out.push_str("0\nARC\n");
            pair(out, 8, &style.layer);
            point(out, 10, *centre);
            pair(out, 40, &number(*radius));
            // DXF arcs always run counter-clockwise from code 50 to 51, so a
            // clockwise flat arc is written with its ends swapped.
            let (start, end) = if *ccw {
                (*start_angle, *end_angle)
            } else {
                (*end_angle, *start_angle)
            };
            pair(out, 50, &number(start.to_degrees()));
            pair(out, 51, &number(end.to_degrees()));
        }
        Primitive::Circle { centre, radius, .. } => {
            out.push_str("0\nCIRCLE\n");
            pair(out, 8, &style.layer);
            point(out, 10, *centre);
            pair(out, 40, &number(*radius));
        }
        Primitive::EllipseArc {
            centre,
            a,
            b,
            rotation,
            start_angle,
            end_angle,
            ..
        } => {
            if !a.is_finite() || !b.is_finite() || *a <= 0.0 || *b <= 0.0 {
                return;
            }
            out.push_str("0\nELLIPSE\n");
            pair(out, 8, &style.layer);
            point(out, 10, *centre);
            // ELLIPSE names its major axis vector and the minor/major ratio.
            // When `b` is the longer semi-axis the major vector turns with it
            // and the parameter runs the other way, so the arc is re-based.
            let (major, ratio, start, end) = if a >= b {
                (
                    [a * rotation.cos(), a * rotation.sin()],
                    b / a,
                    *start_angle,
                    *end_angle,
                )
            } else {
                (
                    [-b * rotation.sin(), b * rotation.cos()],
                    a / b,
                    std::f64::consts::FRAC_PI_2 - end_angle,
                    std::f64::consts::FRAC_PI_2 - start_angle,
                )
            };
            pair(out, 11, &number(major[0]));
            pair(out, 21, &number(major[1]));
            pair(out, 31, "0");
            pair(out, 40, &number(ratio));
            pair(out, 41, &number(start));
            pair(out, 42, &number(end));
        }
        Primitive::LwPolyline { points, closed, .. } => {
            // The DXF writer has no style table, so a filled closed polyline
            // (a drawing's arrowhead) is written as its outline. The SVG
            // export is the drawing's filled output; see feature/backlog.md.
            out.push_str("0\nLWPOLYLINE\n");
            pair(out, 8, &style.layer);
            pair(out, 90, &points.len().to_string());
            pair(out, 70, if *closed { "1" } else { "0" });
            for p in points {
                // An LWPOLYLINE vertex is 2D: it has 10/20, not the 30 elevation
                // a LINE or a SPLINE pole carries.
                point_2d(out, 10, *p);
            }
        }
        Primitive::Spline { poles, knots, .. } => {
            out.push_str("0\nSPLINE\n");
            pair(out, 8, &style.layer);
            // Planar spline, cubic, no fit points: the poles are the control
            // points and the knots are already the clamped vector.
            pair(out, 70, "8");
            pair(out, 71, "3");
            let knots = clamped_knots(knots);
            pair(out, 72, &knots.len().to_string());
            pair(out, 73, &poles.len().to_string());
            pair(out, 74, "0");
            for knot in &knots {
                pair(out, 40, &number(*knot));
            }
            for p in poles {
                point(out, 10, *p);
            }
        }
        Primitive::Text {
            at,
            height,
            text,
            angle,
            ..
        } => {
            out.push_str("0\nTEXT\n");
            pair(out, 8, &style.layer);
            point(out, 10, *at);
            pair(out, 40, &number(*height));
            if *angle != 0.0 {
                pair(out, 50, &number(angle.to_degrees()));
            }
            pair(out, 1, &single_line(text));
        }
    }
}

/// The clamped cubic knot vector of a Bezier-chain spline: multiplicity 4 at
/// both ends and 3 at every interior chord knot, which is exactly the shape
/// `FitSpline::poles()` expects. Callers pass the chord parameters (one per fit
/// point) here; a curve with fewer than two knots is passed through, because it
/// has no interior to expand.
fn clamped_knots(chord: &[f64]) -> Vec<f64> {
    if chord.len() < 2 {
        return chord.to_vec();
    }
    let mut out = Vec::with_capacity(3 * chord.len() + 2);
    out.extend([chord[0]; 4]);
    for knot in &chord[1..chord.len() - 1] {
        out.extend([*knot; 3]);
    }
    out.extend([chord[chord.len() - 1]; 4]);
    out
}

fn single_line(text: &str) -> String {
    text.replace(['\r', '\n'], " ")
}

/// Rust's shortest round-trip number, with negative zero collapsed so a golden
/// file never carries `-0`.
fn number(value: f64) -> String {
    let v = if value == 0.0 { 0.0 } else { value };
    format!("{v}")
}

fn pair(out: &mut String, code: u16, value: &str) {
    out.push_str(&code.to_string());
    out.push('\n');
    out.push_str(value);
    out.push('\n');
}

fn point(out: &mut String, code: u16, p: P2) {
    pair(out, code, &number(p[0]));
    pair(out, code + 10, &number(p[1]));
    pair(out, code + 20, "0");
}

/// A 2D point: only the two in-plane codes. An LWPOLYLINE vertex takes no
/// elevation, unlike a LINE endpoint or a SPLINE pole.
fn point_2d(out: &mut String, code: u16, p: P2) {
    pair(out, code, &number(p[0]));
    pair(out, code + 10, &number(p[1]));
}
