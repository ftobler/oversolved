//! The SVG writer: one render model, export and interactive modes.
//!
//! Sheet coordinates are y-up millimetres. The writer flips once per group with
//! `matrix(1 0 0 -1 0 H)` and un-flips each text element locally, so glyphs stay
//! upright while every stroke keeps its sheet coordinate. Export mode is a plain
//! black-on-white drawing; interactive mode adds the opaque `data-pick` id and a
//! style class for hover and select, and writes ink as `currentColor` so the
//! canvas theme owns the sheet colours.

use crate::style::{Fill, StyleDef, StyleTable, EXPORT_INK};
use crate::text;
use crate::{Primitive, Style, P2};
use std::f64::consts::{PI, TAU};

/// Which of the two documents the writer produces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Export,
    Interactive,
}

/// One render group: the unit the canvas replaces when its revision moves.
#[derive(Clone, Copy, Debug)]
pub struct Group<'a> {
    pub key: &'a str,
    pub primitives: &'a [Primitive],
}

/// A complete standalone SVG for one sheet, with a white page and every group.
pub fn write_svg(
    sheet_mm: [f64; 2],
    groups: &[Group<'_>],
    styles: &StyleTable,
    mode: Mode,
) -> String {
    let [width, height] = sheet_mm;
    let mut out = String::new();
    out.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}mm\" height=\"{}mm\" viewBox=\"0 0 {} {}\">\n",
        number(width),
        number(height),
        number(width),
        number(height)
    ));
    out.push_str(&format!(
        "<rect x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" fill=\"#ffffff\"/>\n",
        number(width),
        number(height)
    ));
    for group in groups {
        out.push_str(&write_group(
            group.key,
            height,
            group.primitives,
            styles,
            mode,
        ));
        out.push('\n');
    }
    out.push_str("</svg>\n");
    out
}

/// One group's body, already flipped into the page. Interactive mode wraps it in
/// `<g data-group="key">`; export mode returns the primitives alone.
pub fn write_group(
    key: &str,
    sheet_height_mm: f64,
    primitives: &[Primitive],
    styles: &StyleTable,
    mode: Mode,
) -> String {
    let mut body = String::new();
    body.push_str(&format!(
        "<g transform=\"matrix(1 0 0 -1 0 {})\">\n",
        number(sheet_height_mm)
    ));
    for primitive in primitives {
        write_primitive(&mut body, primitive, styles, mode);
    }
    body.push_str("</g>");
    match mode {
        Mode::Interactive => format!("<g data-group=\"{}\">\n{}\n</g>", escape(key), body),
        Mode::Export => body,
    }
}

fn write_primitive(out: &mut String, primitive: &Primitive, styles: &StyleTable, mode: Mode) {
    let style = primitive.style();
    let def = styles.resolve(style.id, &style.layer);
    // A zero-width unfilled shape is the title block's invisible hit area. It
    // exists only so the canvas can pick an empty cell, so export omits it.
    if mode == Mode::Export && def.width_mm == 0.0 && def.fill == Fill::None {
        return;
    }
    match primitive {
        Primitive::Line { a, b, .. } => {
            out.push_str("<line");
            point_attrs(out, "x1", "y1", *a);
            point_attrs(out, "x2", "y2", *b);
            stroke_attrs(out, &def, primitive, mode);
            out.push_str("/>\n");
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
            // DXF always writes counter-clockwise; here a clockwise primitive is
            // the same geometric arc with its ends swapped, exactly as the DXF
            // writer does it.
            let (start_angle, end_angle) = if *ccw {
                (*start_angle, *end_angle)
            } else {
                (*end_angle, *start_angle)
            };
            let sweep = positive_sweep(start_angle, end_angle);
            if sweep >= TAU - 1e-12 {
                // A full sweep as one arc with equal ends is ambiguous to some
                // renderers, so a full circle is a circle.
                out.push_str("<circle");
                point_attrs(out, "cx", "cy", *centre);
                out.push_str(&format!(" r=\"{}\"", number(*radius)));
                stroke_attrs(out, &def, primitive, mode);
                out.push_str("/>\n");
                return;
            }
            let start = polar(*centre, *radius, start_angle);
            let end = polar(*centre, *radius, start_angle + sweep);
            out.push_str("<path d=\"");
            out.push_str(&format!(
                "M {} {} A {} {} 0 {} 1 {} {}",
                number(start[0]),
                number(start[1]),
                number(*radius),
                number(*radius),
                if sweep > PI { 1 } else { 0 },
                number(end[0]),
                number(end[1])
            ));
            out.push('"');
            stroke_attrs(out, &def, primitive, mode);
            out.push_str("/>\n");
        }
        Primitive::Circle { centre, radius, .. } => {
            if !radius.is_finite() || *radius <= 0.0 {
                return;
            }
            out.push_str("<circle");
            point_attrs(out, "cx", "cy", *centre);
            out.push_str(&format!(" r=\"{}\"", number(*radius)));
            stroke_attrs(out, &def, primitive, mode);
            out.push_str("/>\n");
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
            let start = ellipse_point(*centre, *a, *b, *rotation, *start_angle);
            let end_angle = *start_angle + sweep;
            out.push_str("<path d=\"");
            if sweep >= TAU - 1e-12 {
                // Two half arcs draw a full ellipse in every renderer; one arc
                // with equal ends does not.
                let mid = ellipse_point(*centre, *a, *b, *rotation, *start_angle + PI);
                out.push_str(&format!(
                    "M {} {} A {} {} {} 0 1 {} {} A {} {} {} 0 1 {} {}",
                    number(start[0]),
                    number(start[1]),
                    number(*a),
                    number(*b),
                    number(rotation.to_degrees()),
                    number(mid[0]),
                    number(mid[1]),
                    number(*a),
                    number(*b),
                    number(rotation.to_degrees()),
                    number(start[0]),
                    number(start[1])
                ));
            } else {
                let end = ellipse_point(*centre, *a, *b, *rotation, end_angle);
                out.push_str(&format!(
                    "M {} {} A {} {} {} {} 1 {} {}",
                    number(start[0]),
                    number(start[1]),
                    number(*a),
                    number(*b),
                    number(rotation.to_degrees()),
                    if sweep > PI { 1 } else { 0 },
                    number(end[0]),
                    number(end[1])
                ));
            }
            out.push('"');
            stroke_attrs(out, &def, primitive, mode);
            out.push_str("/>\n");
        }
        Primitive::LwPolyline { points, closed, .. } => {
            if points.is_empty() {
                return;
            }
            out.push_str(if *closed {
                "<polygon points=\""
            } else {
                "<polyline points=\""
            });
            for (index, point) in points.iter().enumerate() {
                if index > 0 {
                    out.push(' ');
                }
                out.push_str(&format!("{},{}", number(point[0]), number(point[1])));
            }
            out.push('"');
            stroke_attrs(out, &def, primitive, mode);
            out.push_str("/>\n");
        }
        Primitive::Spline { poles, .. } => {
            // No drawing view emits a Spline: the sheet flat's sampled contour
            // goes to DXF. The SVG fallback is the control polygon, which keeps
            // a hand-built test visible instead of silently dropping it.
            if poles.is_empty() {
                return;
            }
            out.push_str("<polyline points=\"");
            for (index, point) in poles.iter().enumerate() {
                if index > 0 {
                    out.push(' ');
                }
                out.push_str(&format!("{},{}", number(point[0]), number(point[1])));
            }
            out.push('"');
            stroke_attrs(out, &def, primitive, mode);
            out.push_str("/>\n");
        }
        Primitive::Text {
            at,
            height,
            text: content,
            angle,
            ..
        } => {
            // Sheet space is y-up and the group is flipped once per group, so
            // each line is un-flipped locally and placed on its baseline. The
            // group's coordinates are sheet coordinates, so the sheet angle
            // reaches the rotate unchanged.
            let rotation = if *angle == 0.0 {
                String::new()
            } else {
                format!(" rotate({})", number(angle.to_degrees()))
            };
            let below = [angle.sin(), -angle.cos()];
            for (line, body) in content.split('\n').enumerate() {
                let step = line as f64 * height * text::LINE_ADVANCE;
                let baseline = [at[0] + below[0] * step, at[1] + below[1] * step];
                out.push_str(&format!(
                    "<text x=\"0\" y=\"0\" transform=\"translate({} {}){} scale(1 -1)\" font-family=\"Helvetica, Arial, 'Liberation Sans', sans-serif\" font-size=\"{}\"",
                    number(baseline[0]),
                    number(baseline[1]),
                    rotation,
                    number(text::font_size(*height))
                ));
                pick_attrs(out, style.pick.as_deref(), &style.layer, mode);
                out.push_str(&format!(" fill=\"{}\">", ink(style, mode)));
                out.push_str(&escape(body));
                out.push_str("</text>\n");
            }
        }
    }
}

/// The colour one primitive's ink is written in: its own colour or literal
/// black in export, theme-owned in the editor canvas.
fn ink(style: &Style, mode: Mode) -> &'static str {
    match mode {
        Mode::Export => style.colour.map_or(EXPORT_INK, |colour| colour.hex),
        Mode::Interactive => "currentColor",
    }
}

fn fill_attr(fill: &Fill, style: &Style, mode: Mode) -> String {
    match fill {
        Fill::None => "none".to_string(),
        Fill::Colour(_) if mode == Mode::Export && style.colour.is_some() => {
            ink(style, mode).to_string()
        }
        Fill::Ink => ink(style, mode).to_string(),
        Fill::Colour(colour) => escape(colour),
    }
}

fn stroke_attrs(out: &mut String, def: &StyleDef, primitive: &Primitive, mode: Mode) {
    let style = primitive.style();
    // SVG closes an open path with a chord when it fills one, so an open shape
    // must say `none` whatever its style fills with.
    let fill = if primitive.takes_fill() {
        &def.fill
    } else {
        &Fill::None
    };
    // The cap and join follow the shared ISO 128 rule (`StyleDef::round_cap`),
    // the same one the PDF writer uses.
    out.push_str(&format!(
        " fill=\"{}\" stroke=\"{}\" stroke-width=\"{}\" stroke-linecap=\"{}\" stroke-linejoin=\"round\"",
        fill_attr(fill, style, mode),
        ink(style, mode),
        number(def.width_mm),
        if def.round_cap() { "round" } else { "butt" }
    ));
    // A zero-width, unfilled shape is an invisible hit area a title block cell
    // uses; `pointer-events` makes it pickable even though nothing is painted.
    // A stroke-only one leaves the canvas hit copy to widen its stroke.
    if def.width_mm == 0.0 && def.fill == Fill::None && def.pointer_all && mode == Mode::Interactive
    {
        out.push_str(" pointer-events=\"all\"");
    }
    if let Some(dash) = &def.dash {
        out.push_str(" stroke-dasharray=\"");
        for (index, value) in dash.iter().enumerate() {
            if index > 0 {
                out.push(' ');
            }
            out.push_str(&number(*value));
        }
        out.push('"');
    }
    pick_attrs(out, style.pick.as_deref(), &def.layer, mode);
}

fn pick_attrs(out: &mut String, pick: Option<&str>, layer: &str, mode: Mode) {
    if mode != Mode::Interactive {
        return;
    }
    out.push_str(&format!(" class=\"{}\"", class_of(layer)));
    if let Some(pick) = pick {
        out.push_str(&format!(" data-pick=\"{}\"", escape(pick)));
    }
}

fn class_of(layer: &str) -> String {
    let mut class = String::with_capacity(layer.len());
    for character in layer.chars() {
        if character.is_ascii_alphanumeric() {
            class.push(character.to_ascii_lowercase());
        } else if !class.ends_with('-') {
            class.push('-');
        }
    }
    class.trim_matches('-').to_string()
}

fn point_attrs(out: &mut String, x_name: &str, y_name: &str, point: P2) {
    out.push_str(&format!(
        " {}=\"{}\" {}=\"{}\"",
        x_name,
        number(point[0]),
        y_name,
        number(point[1])
    ));
}

/// A sweep in `(0, 2*pi]`, so an arc whose end precedes its start still draws
/// counter-clockwise through the wrap and a full circle draws once.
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

fn ellipse_point(centre: P2, a: f64, b: f64, rotation: f64, angle: f64) -> P2 {
    let (sin_r, cos_r) = rotation.sin_cos();
    let (sin_t, cos_t) = angle.sin_cos();
    let ax = a * cos_t;
    let by = b * sin_t;
    [
        centre[0] + ax * cos_r - by * sin_r,
        centre[1] + ax * sin_r + by * cos_r,
    ]
}

/// Rust's shortest round-trip number rounded to a nanometre, with negative zero
/// collapsed. Sheet values come from decimal paper arithmetic (12.7 mm margins),
/// so the round keeps `233.64999999999998` out of a golden. A non-finite value
/// would make an SVG the browser refuses, so it writes 0.
fn number(value: f64) -> String {
    if value == 0.0 || !value.is_finite() {
        return "0".to_string();
    }
    let rounded = (value * 1e6).round() / 1e6;
    let rounded = if rounded == 0.0 { 0.0 } else { rounded };
    format!("{rounded}")
}

/// XML-escape text content and attribute values. Both quotes are escaped so one
/// function serves either context.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Unit;

    fn styles() -> StyleTable {
        StyleTable::new([
            StyleDef::new(1, 0.5, "VISIBLE"),
            StyleDef::new(2, 0.25, "HIDDEN").with_dash([3.0, 0.75]),
        ])
    }

    fn line(pick: Option<&str>) -> Primitive {
        Primitive::Line {
            a: [0.0, 0.0],
            b: [10.0, 5.0],
            style: Style::new(1, "VISIBLE").with_pick(pick.map(str::to_string)),
        }
    }

    #[test]
    fn export_mode_writes_millimetres_and_the_y_flip() {
        let svg = write_svg(
            [420.0, 297.0],
            &[Group {
                key: "view:v1",
                primitives: &[line(None)],
            }],
            &styles(),
            Mode::Export,
        );
        assert!(svg.starts_with(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"420mm\" height=\"297mm\" viewBox=\"0 0 420 297\">"
        ));
        assert!(svg.contains("<g transform=\"matrix(1 0 0 -1 0 297)\">"));
        assert!(svg.contains("<line x1=\"0\" y1=\"0\" x2=\"10\" y2=\"5\""));
        assert!(!svg.contains("data-pick"));
        assert!(!svg.contains("data-group"));
    }

    #[test]
    fn interactive_mode_adds_the_group_and_the_pick() {
        let group = write_group(
            "view:v1",
            297.0,
            &[line(Some("e:v1:q"))],
            &styles(),
            Mode::Interactive,
        );
        assert!(group.starts_with("<g data-group=\"view:v1\">"));
        assert!(group.contains("class=\"visible\""));
        assert!(group.contains("data-pick=\"e:v1:q\""));
    }

    #[test]
    fn interactive_mode_writes_ink_as_current_color_while_export_stays_black() {
        let table = StyleTable::new([
            StyleDef::new(1, 0.5, "VISIBLE"),
            StyleDef::new(4, 0.25, "DIM").with_fill(Fill::Ink),
        ]);
        let primitives = [
            line(None),
            Primitive::Text {
                at: [5.0, 5.0],
                height: 3.5,
                text: "Bracket".to_string(),
                angle: 0.0,
                style: Style::new(1, "VISIBLE"),
            },
            Primitive::LwPolyline {
                points: vec![[0.0, 0.0], [3.0, 0.0], [1.5, 1.0]],
                closed: true,
                style: Style::new(4, "DIM"),
            },
        ];
        let interactive = write_group("view:v1", 10.0, &primitives, &table, Mode::Interactive);
        assert!(!interactive.contains("#000000"), "{interactive}");
        assert!(!interactive.contains("#ffffff"), "{interactive}");
        assert!(
            interactive.contains("fill=\"none\" stroke=\"currentColor\""),
            "strokes follow the canvas ink: {interactive}"
        );
        assert!(
            interactive.contains(" fill=\"currentColor\">Bracket</text>"),
            "text follows the canvas ink: {interactive}"
        );
        let arrowhead = interactive
            .lines()
            .find(|line| line.starts_with("<polygon"))
            .expect("the DIM arrowhead");
        assert!(arrowhead.contains("fill=\"currentColor\""), "{arrowhead}");
        assert!(arrowhead.contains("stroke=\"currentColor\""), "{arrowhead}");

        let export = write_group("view:v1", 10.0, &primitives, &table, Mode::Export);
        let expected = concat!(
            "<g transform=\"matrix(1 0 0 -1 0 10)\">\n",
            "<line x1=\"0\" y1=\"0\" x2=\"10\" y2=\"5\" fill=\"none\" stroke=\"#000000\" stroke-width=\"0.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n",
            "<text x=\"0\" y=\"0\" transform=\"translate(5 5) scale(1 -1)\" font-family=\"Helvetica, Arial, 'Liberation Sans', sans-serif\" font-size=\"4.874652\" fill=\"#000000\">Bracket</text>\n",
            "<polygon points=\"0,0 3,0 1.5,1\" fill=\"#000000\" stroke=\"#000000\" stroke-width=\"0.25\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n",
            "</g>"
        );
        assert_eq!(export, expected);
    }

    #[test]
    fn only_closed_shapes_take_an_ink_fill() {
        let table = StyleTable::new([StyleDef::new(4, 0.25, "DIM").with_fill(Fill::Ink)]);
        let style = || Style::new(4, "DIM");
        let arc = |end_angle: f64| Primitive::Arc {
            centre: [0.0, 0.0],
            radius: 5.0,
            start_angle: 0.0,
            end_angle,
            ccw: true,
            style: style(),
        };
        let polyline = |closed: bool| Primitive::LwPolyline {
            points: vec![[0.0, 0.0], [3.0, 0.0], [1.5, 1.0]],
            closed,
            style: style(),
        };
        let open = [
            Primitive::Line {
                a: [0.0, 0.0],
                b: [1.0, 0.0],
                style: style(),
            },
            arc(2.0),
            // Written as a circle, but still an arc: the PDF strokes it too.
            arc(TAU),
            Primitive::EllipseArc {
                centre: [0.0, 0.0],
                a: 5.0,
                b: 2.0,
                rotation: 0.0,
                start_angle: 0.0,
                end_angle: 2.0,
                style: style(),
            },
            polyline(false),
            Primitive::Spline {
                knots: vec![0.0, 1.0],
                poles: vec![[0.0, 0.0], [1.0, 1.0]],
                style: style(),
            },
        ];
        let closed = [
            polyline(true),
            Primitive::Circle {
                centre: [0.0, 0.0],
                radius: 1.0,
                style: style(),
            },
        ];
        for (mode, ink) in [
            (Mode::Export, "fill=\"#000000\""),
            (Mode::Interactive, "fill=\"currentColor\""),
        ] {
            for (primitives, fill) in [(&open[..], "fill=\"none\""), (&closed[..], ink)] {
                for primitive in primitives {
                    let group =
                        write_group("g", 10.0, std::slice::from_ref(primitive), &table, mode);
                    assert!(group.contains(fill), "{group}");
                }
            }
        }
    }

    #[test]
    fn a_style_fill_is_xml_escaped() {
        let table = StyleTable::new([
            StyleDef::new(1, 0.2, "VISIBLE").with_fill(Fill::Colour("a\"b".into()))
        ]);
        let dot = Primitive::Circle {
            centre: [0.0, 0.0],
            radius: 1.0,
            style: Style::new(1, "VISIBLE"),
        };
        let group = write_group("view:v1", 10.0, &[dot], &table, Mode::Export);
        assert!(group.contains("fill=\"a&quot;b\""), "{group}");
    }

    #[test]
    fn a_zero_width_unfilled_style_is_a_pickable_hit_area() {
        let table = StyleTable::new([StyleDef::new(1, 0.0, "TITLE").with_fill(Fill::None)]);
        let hit = Primitive::LwPolyline {
            points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]],
            closed: true,
            style: Style::new(1, "TITLE").with_pick(Some("t:s1:title".to_string())),
        };
        let group = write_group("sheet:s1", 10.0, &[hit], &table, Mode::Interactive);
        assert!(group.contains("pointer-events=\"all\""), "{group}");
        assert!(group.contains("data-pick=\"t:s1:title\""));
        let export = write_group(
            "sheet:s1",
            10.0,
            &[Primitive::LwPolyline {
                points: vec![[0.0, 0.0], [10.0, 0.0]],
                closed: false,
                style: Style::new(1, "TITLE").with_pick(Some("t:s1:title".to_string())),
            }],
            &table,
            Mode::Export,
        );
        assert!(
            !export.contains("pointer-events"),
            "export is not interactive"
        );

        let stroke_only = StyleTable::new([StyleDef::new(1, 0.0, "THIN")
            .with_fill(Fill::None)
            .with_pointer_all(false)]);
        let outline = Primitive::LwPolyline {
            points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]],
            closed: true,
            style: Style::new(1, "THIN").with_pick(Some("lc:c1".to_string())),
        };
        let group = write_group(
            "annotations:v1",
            10.0,
            &[outline],
            &stroke_only,
            Mode::Interactive,
        );
        assert!(group.contains("data-pick=\"lc:c1\""), "{group}");
        assert!(
            !group.contains("pointer-events"),
            "a stroke-only hit area keeps the canvas hit stroke: {group}"
        );
    }

    #[test]
    fn a_hidden_style_carries_its_dash_array() {
        let hidden = Primitive::Line {
            a: [0.0, 0.0],
            b: [1.0, 0.0],
            style: Style::new(2, "HIDDEN"),
        };
        let group = write_group("view:v1", 10.0, &[hidden], &styles(), Mode::Export);
        assert!(group.contains("stroke-width=\"0.25\""));
        assert!(group.contains("stroke-dasharray=\"3 0.75\""));
        // ISO 128: a dashed line keeps butt caps so its dashes keep their
        // lengths; the join is round like every stroke.
        assert!(
            group.contains("stroke-linecap=\"butt\" stroke-linejoin=\"round\""),
            "{group}"
        );
    }

    #[test]
    fn text_is_xml_escaped_and_unflipped_locally() {
        let note = Primitive::Text {
            at: [5.0, 5.0],
            height: 3.5,
            text: "<script>&\"'".to_string(),
            angle: 0.0,
            style: Style::new(1, "TEXT"),
        };
        let group = write_group("annotations:v1", 10.0, &[note], &styles(), Mode::Export);
        assert!(group.contains("&lt;script&gt;&amp;&quot;&apos;"));
        assert!(!group.contains("<script>"));
        assert!(group.contains("transform=\"translate(5 5) scale(1 -1)\""));
        assert!(group.contains(&format!("font-size=\"{}\"", number(text::font_size(3.5)))));
    }

    #[test]
    fn a_rotated_text_carries_the_sheet_rotation() {
        let text = Primitive::Text {
            at: [5.0, 5.0],
            height: 3.5,
            text: "R4".to_string(),
            angle: std::f64::consts::FRAC_PI_2,
            style: Style::new(1, "TEXT"),
        };
        let group = write_group("annotations:v1", 10.0, &[text], &styles(), Mode::Export);
        assert!(
            group.contains("translate(5 5) rotate(90) scale(1 -1)"),
            "a positive sheet angle reaches the SVG rotate unchanged: {group}"
        );
    }

    #[test]
    fn a_full_sweep_arc_is_written_as_a_circle() {
        let arc = Primitive::Arc {
            centre: [1.0, 2.0],
            radius: 3.0,
            start_angle: 0.0,
            end_angle: TAU,
            ccw: true,
            style: Style::new(1, "VISIBLE"),
        };
        let group = write_group("view:v1", 10.0, &[arc], &styles(), Mode::Export);
        assert!(
            group.contains("<circle cx=\"1\" cy=\"2\" r=\"3\""),
            "a full sweep is a circle, not an ambiguous path: {group}"
        );
        assert!(!group.contains(" A "), "no arc command is written");
    }

    #[test]
    fn a_clockwise_arc_is_the_same_geometric_arc_traversed_the_other_way() {
        let arc = Primitive::Arc {
            centre: [1.0, 2.0],
            radius: 3.0,
            start_angle: 0.0,
            end_angle: std::f64::consts::FRAC_PI_2,
            ccw: false,
            style: Style::new(1, "VISIBLE"),
        };
        let group = write_group("view:v1", 10.0, &[arc], &styles(), Mode::Export);
        let path = group
            .lines()
            .find(|line| line.contains("<path d="))
            .expect("the arc path");
        assert!(
            path.contains("A 3 3 0 1 1"),
            "the clockwise quarter is the 270-degree complement: {path}"
        );
    }

    #[test]
    fn the_drawing_unit_does_not_scale_svg_coordinates() {
        // Sheet coordinates reach the writer already in millimetres; `Unit`
        // belongs to the DXF header, not to this writer.
        let drawing = crate::Drawing::new(Unit::Inch, vec![line(None)]);
        assert_eq!(drawing.unit, Unit::Inch);
        let svg = write_svg([10.0, 10.0], &[], &styles(), Mode::Export);
        assert!(svg.contains("viewBox=\"0 0 10 10\""));
    }
}
