//! Hand-written PDF 1.4: one page per sheet, plain content streams.
//!
//! The writer is dependency free. Sheet coordinates are y-up millimetres, the
//! same convention the SVG writer consumes; every point is converted to PDF
//! points (`* 72 / 25.4`) and written straight into the page box, so no flip is
//! needed. Text is base-14 Helvetica with `/WinAnsiEncoding` and is never
//! embedded (R11): a glyph the encoding lacks prints as `?` and the export
//! answer names it instead of changing silently.
//!
//! Arcs and ellipse arcs are cubic Bezier pieces with the standard
//! `4/3 tan(t/4)` handle. A piece's radial error grows with the sixth power of
//! its angle: about `2.7e-4 r` at 90 degrees, which is 0.135 mm on the 500 mm
//! radius that fits across an A0 sheet. The piece count is chosen per arc so the
//! error stays under 1e-3 mm on such a sheet; pieces of at most 25 degrees cover
//! every radius up to 500 mm. `tests::the_bezier_bound_holds_on_an_a0_circle`
//! pins that bound on a 500 mm circle and on a small radius.

use std::collections::HashSet;
use std::f64::consts::{PI, TAU};

use crate::style::{StyleDef, StyleTable, EXPORT_INK};
use crate::text;
use crate::{Primitive, P2};

/// PDF points per millimetre.
pub const PT_PER_MM: f64 = 72.0 / 25.4;

/// The largest angle one cubic Bezier piece covers, in radians.
pub const MAX_ARC_PIECE: f64 = 25.0 * PI / 180.0;

/// One sheet's page: its laid-out size and every primitive in draw order.
pub struct Page {
    /// Names the page in an outside-WinAnsi note, e.g. `s1`.
    pub label: String,
    pub size_mm: [f64; 2],
    pub primitives: Vec<Primitive>,
}

/// The written bytes and the substitutions the writer had to make.
pub struct PdfExport {
    pub bytes: Vec<u8>,
    pub notes: Vec<String>,
}

/// Write every page in order. The title goes to the document info dictionary.
pub fn write_pdf(pages: &[Page], styles: &StyleTable, title: &str) -> PdfExport {
    let mut notes = Vec::new();
    let mut contents = Vec::with_capacity(pages.len());
    for (index, page) in pages.iter().enumerate() {
        let mut body = String::new();
        body.push_str("q\n1 j\n0 0 0 RG\n0 0 0 rg\n");
        let mut seen = HashSet::new();
        for primitive in &page.primitives {
            // The page strokes in black, so a coloured primitive sets its own
            // stroke inside a saved state and the next one is black again.
            let colour = primitive.style().colour;
            if let Some(colour) = colour {
                body.push_str("q\n");
                stroke_color(&mut body, colour.hex);
            }
            write_primitive(
                &mut body,
                primitive,
                styles,
                index,
                &page.label,
                &mut notes,
                &mut seen,
            );
            if colour.is_some() {
                body.push_str("Q\n");
            }
        }
        body.push_str("Q\n");
        contents.push(body);
    }

    let (title_bytes, missing) = encode_text(title);
    for code in missing {
        notes.push(format!(
            "The PDF title wrote '?' for U+{code:04X}: Helvetica WinAnsi has no glyph for it."
        ));
    }

    let mut objects: Vec<String> = Vec::new();
    let page_count = pages.len();
    let kids: Vec<String> = (0..page_count)
        .map(|index| format!("{} 0 R", 5 + index * 2))
        .collect();
    objects.push("<< /Type /Catalog /Pages 2 0 R >>".to_string());
    objects.push(format!(
        "<< /Type /Pages /Kids [{}] /Count {} >>",
        kids.join(" "),
        page_count
    ));
    objects.push(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_string(),
    );
    objects.push(format!(
        "<< /Title ({}) /Producer (Oversolved) >>",
        escape_literal(&title_bytes)
    ));
    for (index, page) in pages.iter().enumerate() {
        let content_id = 6 + index * 2;
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>",
            num(pt(page.size_mm[0])),
            num(pt(page.size_mm[1]))
        ));
        let body = &contents[index];
        objects.push(format!(
            "<< /Length {} >>\nstream\n{body}endstream",
            body.len()
        ));
    }

    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n");
    let mut offsets = Vec::with_capacity(objects.len());
    for (index, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{object}\nendobj\n", index + 1).as_bytes());
    }
    let xref = out.len();
    out.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R /Info 4 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    PdfExport { bytes: out, notes }
}

fn write_primitive(
    out: &mut String,
    primitive: &Primitive,
    styles: &StyleTable,
    page: usize,
    label: &str,
    notes: &mut Vec<String>,
    seen: &mut HashSet<(usize, u32)>,
) {
    let style = primitive.style();
    let def = styles.resolve(style.id, &style.layer);
    let fill = def
        .fill
        .colour()
        .map(|fill| style.colour.map_or(fill, |colour| colour.hex));
    // A zero-width unfilled shape is the title block's invisible hit area. The
    // canvas needs it to pick an empty cell; paper never prints it.
    if def.width_mm == 0.0 && fill.is_none() {
        return;
    }
    let fill = fill.filter(|_| primitive.takes_fill());
    match primitive {
        Primitive::Line { a, b, .. } => {
            stroke_style(out, &def);
            out.push_str(&format!(
                "{} {} m\n{} {} l\nS\n",
                x(*a),
                y(*a),
                x(*b),
                y(*b)
            ));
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
            let (start, end) = if *ccw {
                (*start_angle, *end_angle)
            } else {
                (*end_angle, *start_angle)
            };
            let sweep = positive_sweep(start, end);
            stroke_style(out, &def);
            arc_path(out, *centre, *radius, start, sweep);
            out.push_str("S\n");
        }
        Primitive::Circle { centre, radius, .. } => {
            if !radius.is_finite() || *radius <= 0.0 {
                return;
            }
            if let Some(color) = fill {
                fill_color(out, color);
            }
            stroke_style(out, &def);
            arc_path(out, *centre, *radius, 0.0, TAU);
            if fill.is_some() {
                out.push_str("f\n");
            } else {
                out.push_str("S\n");
            }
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
            let sweep = positive_sweep(*start_angle, *end_angle);
            stroke_style(out, &def);
            ellipse_path(out, *centre, *a, *b, *rotation, *start_angle, sweep);
            out.push_str("S\n");
        }
        Primitive::LwPolyline { points, closed, .. } => {
            if points.is_empty() {
                return;
            }
            if let Some(color) = fill {
                fill_color(out, color);
            }
            stroke_style(out, &def);
            out.push_str(&format!("{} {} m\n", x(points[0]), y(points[0])));
            for point in &points[1..] {
                out.push_str(&format!("{} {} l\n", x(*point), y(*point)));
            }
            if *closed {
                out.push_str("h\n");
            }
            if fill.is_some() {
                out.push_str("f\n");
            } else {
                out.push_str("S\n");
            }
        }
        Primitive::Spline { poles, .. } => {
            // A drawing never emits a Spline; the sheet flat is a DXF target.
            // The control polygon keeps a hand-built test visible instead of
            // silently dropping it, the same fallback the SVG writer uses.
            if poles.is_empty() {
                return;
            }
            stroke_style(out, &def);
            out.push_str(&format!("{} {} m\n", x(poles[0]), y(poles[0])));
            for point in &poles[1..] {
                out.push_str(&format!("{} {} l\n", x(*point), y(*point)));
            }
            out.push_str("S\n");
        }
        Primitive::Text {
            at,
            height,
            text: content,
            angle,
            ..
        } => {
            write_text(
                out,
                *at,
                *height,
                content,
                *angle,
                style.colour.map_or(EXPORT_INK, |colour| colour.hex),
                &mut TextSink {
                    page,
                    label,
                    notes: &mut *notes,
                    seen: &mut *seen,
                },
            );
        }
    }
}

fn write_text(
    out: &mut String,
    at: P2,
    height: f64,
    content: &str,
    angle: f64,
    color: &str,
    sink: &mut TextSink<'_>,
) {
    if height <= 0.0 || !height.is_finite() {
        return;
    }
    let (sin, cos) = angle.sin_cos();
    let below = [sin, -cos];
    out.push_str("BT\n");
    if color == EXPORT_INK {
        out.push_str("0 g\n");
    } else {
        fill_color(out, color);
    }
    out.push_str(&format!("/F1 {} Tf\n", num(pt(text::font_size(height)))));
    for (line, body) in content.split('\n').enumerate() {
        let step = line as f64 * height * text::LINE_ADVANCE;
        let baseline = [at[0] + below[0] * step, at[1] + below[1] * step];
        let (bytes, missing) = encode_text(body);
        for code in missing {
            if sink.seen.insert((sink.page, code)) {
                let shown = char::from_u32(code)
                    .map(|value| format!(" ({value})"))
                    .unwrap_or_default();
                sink.notes.push(format!(
                    "The PDF wrote '?' for U+{code:04X}{shown} on sheet \"{}\": Helvetica WinAnsi has no glyph for it.",
                    sink.label
                ));
            }
        }
        out.push_str(&format!(
            "{} {} {} {} {} {} Tm\n({}) Tj\n",
            num(cos),
            num(sin),
            num(-sin),
            num(cos),
            num(pt(baseline[0])),
            num(pt(baseline[1])),
            escape_literal(&bytes)
        ));
    }
    out.push_str("ET\n");
}

/// The page and the shared note collectors a text primitive writes through, so
/// a substitution note is reported once per page.
struct TextSink<'a> {
    page: usize,
    label: &'a str,
    notes: &'a mut Vec<String>,
    seen: &'a mut HashSet<(usize, u32)>,
}

fn stroke_style(out: &mut String, def: &StyleDef) {
    out.push_str(&format!("{} w\n", num(pt(def.width_mm))));
    // The ISO 128 cap rule lives on `StyleDef::round_cap`, shared with SVG.
    out.push_str(if def.round_cap() { "1 J\n" } else { "0 J\n" });
    out.push_str("1 j\n");
    match &def.dash {
        Some(dash) => {
            let parts: Vec<String> = dash.iter().map(|value| num(pt(*value))).collect();
            out.push_str(&format!("[{}] 0 d\n", parts.join(" ")));
        }
        None => out.push_str("[] 0 d\n"),
    }
}

fn stroke_color(out: &mut String, color: &str) {
    let (r, g, b) = parse_color(color);
    out.push_str(&format!("{} {} {} RG\n", num(r), num(g), num(b)));
}

fn fill_color(out: &mut String, color: &str) {
    let (r, g, b) = parse_color(color);
    out.push_str(&format!("{} {} {} rg\n", num(r), num(g), num(b)));
}

/// `#rrggbb` to unit RGB. An unreadable colour is black, which is the only
/// ink this writer's callers author.
fn parse_color(color: &str) -> (f64, f64, f64) {
    let hex = color.strip_prefix('#').unwrap_or(color);
    if hex.len() != 6 {
        return (0.0, 0.0, 0.0);
    }
    let channel = |index: usize| u8::from_str_radix(&hex[index..index + 2], 16);
    match (channel(0), channel(2), channel(4)) {
        (Ok(r), Ok(g), Ok(b)) => (r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0),
        _ => (0.0, 0.0, 0.0),
    }
}

/// The number of cubic pieces an arc sweep needs so the radial error stays
/// under 1e-3 mm for a radius up to the 500 mm A0 half-diagonal.
pub fn arc_pieces(sweep: f64) -> usize {
    let sweep = sweep.abs();
    if !sweep.is_finite() || sweep <= 0.0 {
        return 1;
    }
    ((sweep / MAX_ARC_PIECE).ceil() as usize).max(1)
}

fn arc_path(out: &mut String, centre: P2, radius: f64, start: f64, sweep: f64) {
    let pieces = arc_pieces(sweep);
    let step = sweep / pieces as f64;
    let alpha = 4.0 / 3.0 * (step / 4.0).tan();
    let mut angle = start;
    let first = polar(centre, radius, angle);
    out.push_str(&format!("{} {} m\n", x(first), y(first)));
    for _ in 0..pieces {
        let next = angle + step;
        let p0 = polar(centre, radius, angle);
        let p1 = [
            p0[0] - alpha * radius * angle.sin(),
            p0[1] + alpha * radius * angle.cos(),
        ];
        let p3 = polar(centre, radius, next);
        let p2 = [
            p3[0] + alpha * radius * next.sin(),
            p3[1] - alpha * radius * next.cos(),
        ];
        out.push_str(&format!(
            "{} {} {} {} {} {} c\n",
            x(p1),
            y(p1),
            x(p2),
            y(p2),
            x(p3),
            y(p3)
        ));
        angle = next;
    }
}

fn ellipse_path(
    out: &mut String,
    centre: P2,
    a: f64,
    b: f64,
    rotation: f64,
    start: f64,
    sweep: f64,
) {
    let pieces = arc_pieces(sweep);
    let step = sweep / pieces as f64;
    let alpha = 4.0 / 3.0 * (step / 4.0).tan();
    let (sin_r, cos_r) = rotation.sin_cos();
    let point = |t: f64| -> P2 {
        let (sin_t, cos_t) = t.sin_cos();
        let along = a * cos_t;
        let across = b * sin_t;
        [
            centre[0] + along * cos_r - across * sin_r,
            centre[1] + along * sin_r + across * cos_r,
        ]
    };
    let derivative = |t: f64| -> P2 {
        let (sin_t, cos_t) = t.sin_cos();
        let along = -a * sin_t;
        let across = b * cos_t;
        [
            along * cos_r - across * sin_r,
            along * sin_r + across * cos_r,
        ]
    };
    let mut angle = start;
    let first = point(angle);
    out.push_str(&format!("{} {} m\n", x(first), y(first)));
    for _ in 0..pieces {
        let next = angle + step;
        let p0 = point(angle);
        let d0 = derivative(angle);
        let p1 = [p0[0] + alpha * d0[0], p0[1] + alpha * d0[1]];
        let p3 = point(next);
        let d3 = derivative(next);
        let p2 = [p3[0] - alpha * d3[0], p3[1] - alpha * d3[1]];
        out.push_str(&format!(
            "{} {} {} {} {} {} c\n",
            x(p1),
            y(p1),
            x(p2),
            y(p2),
            x(p3),
            y(p3)
        ));
        angle = next;
    }
}

/// A sweep in `(0, 2*pi]`, matching the SVG writer: an arc whose end precedes
/// its start draws counter-clockwise through the wrap and equal ends draw once.
fn positive_sweep(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(TAU);
    if sweep <= 1e-12 {
        TAU
    } else {
        sweep
    }
}

fn polar(centre: P2, radius: f64, angle: f64) -> P2 {
    [
        centre[0] + radius * angle.cos(),
        centre[1] + radius * angle.sin(),
    ]
}

fn pt(mm: f64) -> f64 {
    mm * PT_PER_MM
}

fn x(point: P2) -> String {
    num(pt(point[0]))
}

fn y(point: P2) -> String {
    num(pt(point[1]))
}

/// A PDF real rounded to a ten-thousandth of a point, negative zero collapsed.
/// The writer never emits scientific notation, which some readers reject.
fn num(value: f64) -> String {
    if value == 0.0 || !value.is_finite() {
        return "0".to_string();
    }
    let rounded = (value * 10_000.0).round() / 10_000.0;
    if rounded == 0.0 {
        return "0".to_string();
    }
    format!("{rounded}")
}

/// WinAnsi (CP1252) bytes for one line, plus the code points that had no glyph.
fn encode_text(text: &str) -> (Vec<u8>, Vec<u32>) {
    let mut bytes = Vec::with_capacity(text.len());
    let mut missing = Vec::new();
    for character in text.chars() {
        match winansi(character) {
            Some(byte) => bytes.push(byte),
            None => {
                bytes.push(b'?');
                if !missing.contains(&(character as u32)) {
                    missing.push(character as u32);
                }
            }
        }
    }
    (bytes, missing)
}

/// Escape a PDF literal string: the three metacharacters and every byte outside
/// printable ASCII as an octal escape, so the file stays ASCII.
fn escape_literal(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for byte in bytes {
        match *byte {
            b'(' => out.push_str("\\("),
            b')' => out.push_str("\\)"),
            b'\\' => out.push_str("\\\\"),
            0x20..=0x7e => out.push(*byte as char),
            other => out.push_str(&format!("\\{other:03o}")),
        }
    }
    out
}

/// The WinAnsi byte for a character, or `None` when the encoding has no slot.
/// Latin-1 is direct; the 0x80..0x9F block is CP1252's typographic set.
fn winansi(character: char) -> Option<u8> {
    let code = character as u32;
    if (0x20..=0x7e).contains(&code) || (0xa0..=0xff).contains(&code) {
        return Some(code as u8);
    }
    let byte = match code {
        0x20ac => 0x80,
        0x201a => 0x82,
        0x0192 => 0x83,
        0x201e => 0x84,
        0x2026 => 0x85,
        0x2020 => 0x86,
        0x2021 => 0x87,
        0x02c6 => 0x88,
        0x2030 => 0x89,
        0x0160 => 0x8a,
        0x2039 => 0x8b,
        0x0152 => 0x8c,
        0x017d => 0x8e,
        0x2018 => 0x91,
        0x2019 => 0x92,
        0x201c => 0x93,
        0x201d => 0x94,
        0x2022 => 0x95,
        0x2013 => 0x96,
        0x2014 => 0x97,
        0x02dc => 0x98,
        0x2122 => 0x99,
        0x0161 => 0x9a,
        0x203a => 0x9b,
        0x0153 => 0x9c,
        0x017e => 0x9e,
        0x0178 => 0x9f,
        _ => return None,
    };
    Some(byte)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bezier(p0: P2, p1: P2, p2: P2, p3: P2, t: f64) -> P2 {
        let u = 1.0 - t;
        let a = u * u * u;
        let b = 3.0 * u * u * t;
        let c = 3.0 * u * t * t;
        let d = t * t * t;
        [
            a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
            a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
        ]
    }

    #[test]
    fn the_bezier_bound_holds_on_an_a0_circle() {
        for radius in [500.0_f64, 0.5, 3.5] {
            let pieces = arc_pieces(TAU);
            let step = TAU / pieces as f64;
            let alpha = 4.0 / 3.0 * (step / 4.0).tan();
            let mut worst: f64 = 0.0;
            for piece in 0..pieces {
                let start = piece as f64 * step;
                let end = start + step;
                let p0 = polar([0.0, 0.0], radius, start);
                let p1 = [
                    p0[0] - alpha * radius * start.sin(),
                    p0[1] + alpha * radius * start.cos(),
                ];
                let p3 = polar([0.0, 0.0], radius, end);
                let p2 = [
                    p3[0] + alpha * radius * end.sin(),
                    p3[1] - alpha * radius * end.cos(),
                ];
                for sample in 0..=400 {
                    let t = sample as f64 / 400.0;
                    let point = bezier(p0, p1, p2, p3, t);
                    let error = (point[0] * point[0] + point[1] * point[1]).sqrt() - radius;
                    worst = worst.max(error.abs());
                }
            }
            assert!(
                worst < 1e-3,
                "radius {radius}: radial error {worst} mm is over the 1e-3 mm bound"
            );
        }
    }

    #[test]
    fn a_winansi_string_escapes_its_metacharacters() {
        let (bytes, missing) = encode_text("a(b)c\\d");
        assert!(missing.is_empty());
        assert_eq!(escape_literal(&bytes), "a\\(b\\)c\\\\d");
        assert_eq!(escape_literal(&encode_text("\u{00d8}").0), "\\330");
        assert_eq!(escape_literal(&encode_text("\u{00b1}").0), "\\261");
        assert_eq!(escape_literal(&encode_text("\u{00b0}").0), "\\260");
    }

    #[test]
    fn a_character_outside_winansi_becomes_a_question_mark_with_a_note() {
        let page = Page {
            label: "s1".to_string(),
            size_mm: [420.0, 297.0],
            primitives: vec![Primitive::Text {
                at: [10.0, 10.0],
                height: 3.5,
                text: "A\u{2300}B".to_string(),
                angle: 0.0,
                style: crate::Style::new(5, "TEXT"),
            }],
        };
        let styles = StyleTable::new([StyleDef::new(5, 0.25, "TEXT")]);
        let export = write_pdf(&[page], &styles, "test");
        let content = String::from_utf8_lossy(&export.bytes);
        assert!(content.contains("(A?B) Tj"));
        assert_eq!(export.notes.len(), 1);
        assert!(export.notes[0].contains("U+2300"));
        assert!(export.notes[0].contains("sheet \"s1\""));
    }

    #[test]
    fn an_arc_piece_count_never_drops_below_one() {
        assert_eq!(arc_pieces(0.0), 1);
        assert_eq!(arc_pieces(MAX_ARC_PIECE / 2.0), 1);
        assert_eq!(arc_pieces(MAX_ARC_PIECE * 1.5), 2);
        assert_eq!(arc_pieces(TAU), 15);
    }

    #[test]
    fn a_closed_polyline_is_closed_before_it_is_stroked() {
        let page = Page {
            label: "s1".to_string(),
            size_mm: [420.0, 297.0],
            primitives: vec![Primitive::LwPolyline {
                points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0]],
                closed: true,
                style: crate::Style::new(1, "VISIBLE"),
            }],
        };
        let styles = StyleTable::new([StyleDef::new(1, 0.5, "VISIBLE")]);
        let export = write_pdf(&[page], &styles, "");
        let content = String::from_utf8_lossy(&export.bytes);
        assert!(content.contains("h\nS\n"), "the closing segment is drawn");
    }
}
