use super::*;
use crate::context::DrawingContext;
use crate::doc::features::{Orientation, Ratio, SheetSize, TitleBlock};
use crate::sheet;

const EPS: f64 = 1e-9;

fn sheet_def(size: SheetSize, orientation: Orientation) -> SheetDef {
    SheetDef {
        size,
        orientation,
        scale: Ratio::ONE_TO_ONE,
        title_block: TitleBlock::default(),
    }
}

/// The block on a sheet of this size, with the frame it stands in.
fn block(size: SheetSize, orientation: Orientation) -> (Rect, TitleBlockLayout) {
    let paper = sheet::paper_of(&sheet_def(size, orientation), &DrawingContext::standard())
        .expect("a known size");
    let laid_out = sheet::layout(paper, ProjectionAngle::FirstAngle);
    (laid_out.frame, laid_out.title_block)
}

fn sheet_cell() -> Rect {
    cell(&block(SheetSize::A3, Orientation::Landscape).1, "sheet")
}

fn cell(layout: &TitleBlockLayout, field: &str) -> Rect {
    layout
        .cells
        .iter()
        .find(|cell| cell.field == field)
        .unwrap_or_else(|| panic!("no {field} cell"))
        .rect
}

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < EPS,
        "expected {expected}, got {actual}"
    );
}

/// Every text drawn for `block`: its body, baseline start and height.
fn texts(layout: &TitleBlockLayout, title_block: TitleBlock) -> Vec<(String, P2, f64)> {
    let sheet = SheetDef {
        title_block,
        ..sheet_def(SheetSize::A3, Orientation::Landscape)
    };
    primitives(layout, "s1", &sheet, 1, 1)
        .into_iter()
        .filter_map(|primitive| match primitive {
            Primitive::Text {
                at, height, text, ..
            } => Some((text, at, height)),
            _ => None,
        })
        .collect()
}

/// The rectangle a text covers, descenders included.
fn covered(body: &str, at: P2, height: f64) -> Rect {
    let more = body.matches('\n').count() as f64;
    Rect {
        x0: at[0],
        y0: at[1] - more * height * text::LINE_ADVANCE - height * 0.25,
        x1: at[0] + text::width(body, height),
        y1: at[1] + height,
    }
}

fn holds(outer: Rect, inner: Rect) -> bool {
    inner.x0 >= outer.x0 - EPS
        && inner.y0 >= outer.y0 - EPS
        && inner.x1 <= outer.x1 + EPS
        && inner.y1 <= outer.y1 + EPS
}

#[test]
fn the_strip_fills_an_a3_portrait_frame_and_stands_bottom_right_on_landscape() {
    let (frame, portrait) = block(SheetSize::A3, Orientation::Portrait);
    close(portrait.rect.x0, frame.x0);
    close(portrait.rect.x1, frame.x1);
    close(portrait.rect.width(), 277.0);
    close(portrait.rect.height(), 21.0);

    let (frame, landscape) = block(SheetSize::A3, Orientation::Landscape);
    close(landscape.rect.width(), 277.0);
    close(landscape.rect.height(), 21.0);
    close(landscape.rect.x1, frame.x1);
    close(landscape.rect.y0, frame.y0);
}

#[test]
fn a_frame_narrower_than_the_strip_folds_it() {
    let (frame, portrait) = block(SheetSize::A4, Orientation::Portrait);
    close(portrait.rect.width(), 190.0);
    close(portrait.rect.width(), frame.width());
    close(portrait.rect.height(), 42.0);
    // The logo and the title stand on the field columns.
    close(portrait.logo.y0, cell(&portrait, "material").y1);
    close(cell(&portrait, "title").x1, frame.x1);

    let (_, landscape) = block(SheetSize::A4, Orientation::Landscape);
    close(landscape.rect.width(), 277.0);
    close(landscape.rect.height(), 21.0);
}

#[test]
fn the_cells_and_the_logo_tile_the_block() {
    for (size, orientation) in [
        (SheetSize::A3, Orientation::Portrait),
        (SheetSize::A4, Orientation::Portrait),
    ] {
        let (_, layout) = block(size, orientation);
        let mut rects: Vec<Rect> = layout.cells.iter().map(|cell| cell.rect).collect();
        rects.push(layout.logo);
        let area: f64 = rects.iter().map(|rect| rect.width() * rect.height()).sum();
        close(area, layout.rect.width() * layout.rect.height());
        for (index, a) in rects.iter().enumerate() {
            assert!(holds(layout.rect, *a), "{a:?} leaves the block");
            for b in &rects[index + 1..] {
                let apart = a.x1 <= b.x0 + EPS
                    || b.x1 <= a.x0 + EPS
                    || a.y1 <= b.y0 + EPS
                    || b.y1 <= a.y0 + EPS;
                assert!(apart, "{a:?} overlaps {b:?}");
            }
        }
    }
}

#[test]
fn the_captions_are_in_normal_case_and_fit_every_sheet() {
    for size in [
        SheetSize::A0,
        SheetSize::A1,
        SheetSize::A2,
        SheetSize::A3,
        SheetSize::A4,
        SheetSize::AnsiA,
        SheetSize::AnsiB,
        SheetSize::AnsiC,
        SheetSize::AnsiD,
        SheetSize::AnsiE,
    ] {
        for orientation in [Orientation::Landscape, Orientation::Portrait] {
            let (_, layout) = block(size.clone(), orientation);
            assert_eq!(
                layout
                    .cells
                    .iter()
                    .map(|cell| cell.caption)
                    .collect::<Vec<_>>(),
                [
                    "Title",
                    "Material",
                    "General tolerances",
                    "Surface finish",
                    "Drawing number",
                    "Drawn / date",
                    "Checked / date",
                    "Approved / date",
                    "Scale",
                    "Rev",
                    "Sheet",
                ]
            );
            let drawn = texts(&layout, TitleBlock::default());
            for cell in &layout.cells {
                let (body, at, height) = drawn
                    .iter()
                    .find(|(body, ..)| body == cell.caption)
                    .expect("the caption is drawn");
                assert_eq!(*height, 1.8);
                assert!(
                    holds(cell.rect, covered(body, *at, *height)),
                    "{body} leaves its cell on {size:?} {orientation:?}"
                );
            }
        }
    }
}

#[test]
fn a_value_breaks_at_a_space_and_is_cut_when_it_still_does_not_fit() {
    let fit = |body: &str, width: f64| fit_lines(body, 2.5, width, 2);
    assert_eq!(fit("", 30.0), Vec::<String>::new());
    assert_eq!(fit("  ", 30.0), Vec::<String>::new());
    assert_eq!(fit("Steel", 30.0), ["Steel"]);
    assert_eq!(
        fit("Ada Lovelace, 2026-12-22", 30.2),
        ["Ada Lovelace,", "2026-12-22"]
    );
    let long = fit("one two three four five six seven eight", 20.0);
    assert_eq!(long.len(), 2);
    assert!(long[1].ends_with("..."), "{long:?}");
    let word = fit("Donaudampfschifffahrtsgesellschaft", 20.0);
    assert_eq!(word.len(), 1);
    assert!(word[0].starts_with("Donau") && word[0].ends_with("..."));
    for line in long.iter().chain(&word) {
        assert!(text::width(line, 2.5) <= 20.0, "{line}");
    }
    let cut = fit_lines("one two three", 2.5, 12.0, 1);
    assert_eq!(cut.len(), 1, "one line is one line");
    assert!(cut[0].ends_with("..."), "{cut:?}");
    // Not even "..." fits, so nothing is drawn past the cell.
    assert_eq!(fit("Steel", 2.5), Vec::<String>::new());
    assert_eq!(fit("Steel", -1.0), Vec::<String>::new());
}

fn filled() -> TitleBlock {
    let person = "Ada Lovelace, 2026-12-22".to_string();
    TitleBlock {
        title: "Gearbox housing upper half with bearing seats".to_string(),
        subtitle: "Left hand gjpqy".to_string(),
        number: "DWG-0000-1234-5678".to_string(),
        revision: "AB".to_string(),
        material: "EN AW-6082 T6 aluminium".to_string(),
        tolerances: "ISO 2768-mK and ISO 8015".to_string(),
        surface_finish: "Ra 3.2, sealing faces Ra 0.8".to_string(),
        drawn_by: person.clone(),
        checked_by: person.clone(),
        approved_by: person,
    }
}

#[test]
fn an_a5_sheet_still_numbers_itself() {
    let laid_out = sheet::layout([148.0, 210.0], ProjectionAngle::FirstAngle);
    let drawn = texts(&laid_out.title_block, TitleBlock::default());
    assert!(drawn.iter().any(|(body, ..)| body == "1/1"), "{drawn:?}");
}

#[test]
fn long_values_stay_inside_their_cells() {
    for (size, orientation) in [
        (SheetSize::A3, Orientation::Landscape),
        (SheetSize::A4, Orientation::Portrait),
    ] {
        let (_, layout) = block(size, orientation);
        let drawn = texts(&layout, filled());
        assert!(drawn.iter().any(|(body, ..)| body.contains('\n')));
        for (body, at, height) in drawn {
            let covered = covered(&body, at, height);
            assert!(
                layout.cells.iter().any(|cell| holds(cell.rect, covered)),
                "{body:?} leaves its cell"
            );
        }
    }
    // The title takes two lines and the subtitle still clears them.
    let (_, layout) = block(SheetSize::A3, Orientation::Landscape);
    let drawn = texts(&layout, filled());
    let of = |start: &str| {
        let (body, at, height) = drawn
            .iter()
            .find(|(body, ..)| body.starts_with(start))
            .expect("drawn");
        (body.clone(), covered(body, *at, *height))
    };
    let (title, title_area) = of("Gearbox");
    assert_eq!(title.lines().count(), 2);
    assert!(of("Left hand").1.y1 < title_area.y0 + 0.25 * 5.0);
}

#[test]
fn an_empty_block_prints_its_captions_and_the_derived_values() {
    let (_, layout) = block(SheetSize::A3, Orientation::Landscape);
    let drawn = texts(&layout, TitleBlock::default());
    let values: Vec<&str> = drawn
        .iter()
        .filter(|(_, _, height)| *height != 1.8)
        .map(|(body, ..)| body.as_str())
        .collect();
    assert_eq!(values, ["1:1", "1 / 1"]);
}

#[test]
fn every_field_is_pickable_while_it_is_empty() {
    let (_, layout) = block(SheetSize::A3, Orientation::Landscape);
    let sheet = sheet_def(SheetSize::A3, Orientation::Landscape);
    let drawn = primitives(&layout, "s1", &sheet, 1, 1);
    let hits: Vec<&str> = drawn
        .iter()
        .filter(|primitive| primitive.style().id == style::HIT)
        .filter_map(|primitive| primitive.style().pick.as_deref())
        .collect();
    for field in pick_fields(&layout) {
        let pick = format!("t:s1:{field}");
        assert_eq!(hits.iter().filter(|hit| **hit == pick).count(), 1, "{pick}");
    }
    assert_eq!(hits.len(), 12);
    // The later area wins the pointer, and the subtitle lies in the title cell.
    let at = |pick: &str| hits.iter().position(|hit| *hit == pick);
    assert!(at("t:s1:subtitle") > at("t:s1:title"));
}

#[test]
fn the_logo_keeps_half_its_height_clear_above_and_below() {
    for (size, orientation) in [
        (SheetSize::A3, Orientation::Landscape),
        (SheetSize::A4, Orientation::Portrait),
    ] {
        let (_, layout) = block(size, orientation);
        let shapes = logo_primitives(layout.logo);
        assert_eq!(shapes.len(), 4);
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for shape in &shapes {
            let Primitive::LwPolyline {
                points,
                closed: true,
                style,
            } = shape
            else {
                panic!("a closed outline, got {shape:?}");
            };
            assert_eq!(style.id, style::LOGO);
            for point in points {
                for axis in 0..2 {
                    min[axis] = min[axis].min(point[axis]);
                    max[axis] = max[axis].max(point[axis]);
                }
            }
        }
        // The view box leaves the letters a little room, 0.4 mm at most.
        let centre = layout.logo.centre();
        for axis in 0..2 {
            assert!(((min[axis] + max[axis]) * 0.5 - centre[axis]).abs() < 0.1);
        }
        let height = max[1] - min[1];
        assert!((9.7..=10.5).contains(&height), "{height}");
        assert!(layout.logo.y1 - max[1] >= height * 0.5);
        assert!(min[1] - layout.logo.y0 >= height * 0.5);
        assert!(min[0] > layout.logo.x0 && max[0] < layout.logo.x1);
    }
}

#[test]
fn a_small_custom_sheet_keeps_the_block_in_its_frame() {
    for paper in [
        [148.0, 210.0],
        [120.0, 100.0],
        [100.0, 80.0],
        [60.0, 200.0],
        [300.0, 35.0],
        [300.0, 25.0],
    ] {
        let laid_out = sheet::layout(paper, ProjectionAngle::FirstAngle);
        let block = &laid_out.title_block;
        assert!(holds(laid_out.frame, block.rect), "{paper:?}");
        assert!(holds(block.rect, block.logo), "{paper:?}");
        for cell in &block.cells {
            assert!(holds(block.rect, cell.rect), "{paper:?} {cell:?}");
        }
        for (body, at, height) in texts(block, filled()) {
            let covered = covered(&body, at, height);
            assert!(
                block.cells.iter().any(|cell| holds(cell.rect, covered)),
                "{body:?} leaves its cell on {paper:?}"
            );
        }
        let sheet = sheet_def(SheetSize::A3, Orientation::Landscape);
        for primitive in primitives(block, "s1", &sheet, 1, 1) {
            let points = match primitive {
                Primitive::LwPolyline { points, .. } => points,
                Primitive::Line { a, b, .. } => vec![a, b],
                _ => continue,
            };
            for [x, y] in points {
                let point = Rect {
                    x0: x,
                    y0: y,
                    x1: x,
                    y1: y,
                };
                assert!(holds(block.rect, point), "{paper:?} {point:?}");
            }
        }
    }
}

#[test]
fn the_projection_symbol_stands_right_of_the_sheet_number() {
    for angle in [ProjectionAngle::FirstAngle, ProjectionAngle::ThirdAngle] {
        let laid_out = sheet::layout([420.0, 297.0], angle);
        let cell = cell(&laid_out.title_block, "sheet");
        let symbol = laid_out.title_block.symbol;
        let left = symbol.axis[0][0].min(symbol.axis[1][0]);
        let right = symbol.axis[0][0].max(symbol.axis[1][0]);
        let number_end = cell.x0 + INSET_MM + text::width("12 / 12", style::TEXT_SMALL_MM);
        assert!(number_end < left, "{angle:?}: {number_end} against {left}");
        assert!(right < cell.x1, "{angle:?}");
        assert!(symbol.centre_v[0][1] > cell.y0 && symbol.centre_v[1][1] < cell.y1);
    }
}

#[test]
fn the_projection_symbol_mirrors_across_the_two_angles() {
    let cell = sheet_cell();
    let first = projection_symbol(cell, ProjectionAngle::FirstAngle);
    let third = projection_symbol(cell, ProjectionAngle::ThirdAngle);
    assert!(
        symbol_circle_side(&first) > 0.0,
        "first angle: circles right"
    );
    assert!(
        symbol_circle_side(&third) < 0.0,
        "third angle: circles left"
    );
    for (name, symbol) in [("first", first), ("third", third)] {
        assert_eq!(symbol.circles.len(), 2, "{name}");
        assert_eq!(symbol.trapezoid.len(), 4, "{name}");
        let t = symbol.trapezoid;
        assert!(
            (t[3][0] - t[0][0]).abs() < 1e-12,
            "{name}: small end is vertical"
        );
        assert!(
            (t[2][0] - t[1][0]).abs() < 1e-12,
            "{name}: large end is vertical"
        );
        let small_height = (t[3][1] - t[0][1]).abs();
        let large_height = (t[2][1] - t[1][1]).abs();
        assert!(
            (small_height - 5.0 * SYMBOL_SCALE).abs() < 1e-12,
            "{name}: small end d = 5"
        );
        assert!(
            (large_height - 10.0 * SYMBOL_SCALE).abs() < 1e-12,
            "{name}: large end D = 10"
        );
        let circle_x = symbol.circles[0].0[0];
        assert_eq!(symbol.circles[0].0, symbol.circles[1].0);
        assert!(
            (t[1][0] - circle_x).abs() < (t[0][0] - circle_x).abs(),
            "{name}: the large end is nearer the circles"
        );
        let mut radii = [symbol.circles[0].1, symbol.circles[1].1];
        radii.sort_by(|a, b| a.total_cmp(b));
        assert!(
            (radii[0] * 2.0 - small_height).abs() < 1e-12,
            "{name}: inner circle equals the small end"
        );
        assert!(
            (radii[1] * 2.0 - large_height).abs() < 1e-12,
            "{name}: outer circle equals the large end"
        );
    }
}

#[test]
fn the_projection_symbol_outline_is_title_and_centre_lines_are_center_symbol() {
    let cell = sheet_cell();
    let symbol = projection_symbol(cell, ProjectionAngle::FirstAngle);
    let primitives = symbol_primitives(symbol);
    let mut outline = 0;
    let mut centres = Vec::new();
    for primitive in &primitives {
        match primitive {
            Primitive::Line { a, b, style, .. } => match style.id {
                style::TITLE => outline += 1,
                style::CENTER_SYMBOL => centres.push([*a, *b]),
                other => panic!("unexpected symbol line style {other}"),
            },
            Primitive::Circle { style, .. } => {
                assert_eq!(style.id, style::TITLE, "a circle is outline");
                outline += 1;
            }
            other => panic!("unexpected symbol primitive {other:?}"),
        }
    }
    assert_eq!(outline, 6, "four trapezoid edges and two circles");
    assert_eq!(centres.len(), 2, "horizontal and vertical centre lines");
    assert!(centres.contains(&symbol.axis));
    assert!(centres.contains(&symbol.centre_v));
    let table = style::table();
    assert_eq!(
        table.get(style::CENTER_SYMBOL).expect("symbol style").layer,
        "CENTER"
    );
    assert_eq!(style::layer(style::CENTER_SYMBOL), "CENTER");
}

#[test]
fn the_projection_symbol_centre_lines_pass_through_and_past_the_views() {
    let cell = sheet_cell();
    for angle in [ProjectionAngle::FirstAngle, ProjectionAngle::ThirdAngle] {
        let symbol = projection_symbol(cell, angle);
        let centre = symbol.circles[0].0;
        let outer = symbol.circles[0].1.max(symbol.circles[1].1);
        let [v0, v1] = symbol.centre_v;
        assert!((v0[0] - centre[0]).abs() < 1e-12);
        assert!((v1[0] - centre[0]).abs() < 1e-12);
        assert!(
            v0[1] < centre[1] - outer && v1[1] > centre[1] + outer,
            "{angle:?}: vertical centre line extends past the outer circle"
        );
        let [h0, h1] = symbol.axis;
        assert!((h0[1] - centre[1]).abs() < 1e-12);
        assert!((h1[1] - centre[1]).abs() < 1e-12);
        let cone_min = symbol
            .trapezoid
            .iter()
            .map(|p| p[0])
            .fold(f64::INFINITY, f64::min);
        let cone_max = symbol
            .trapezoid
            .iter()
            .map(|p| p[0])
            .fold(f64::NEG_INFINITY, f64::max);
        let shape_min = cone_min.min(centre[0] - outer);
        let shape_max = cone_max.max(centre[0] + outer);
        let axis_min = h0[0].min(h1[0]);
        let axis_max = h0[0].max(h1[0]);
        assert!(
            axis_min < shape_min,
            "{angle:?}: horizontal centre line extends past the cone's small end"
        );
        assert!(
            axis_max > shape_max,
            "{angle:?}: horizontal centre line extends past the outer circle"
        );
    }
}

#[test]
fn the_symbol_center_dash_leaves_gaps_and_inks_the_overshoots() {
    let cell = sheet_cell();
    let symbol = projection_symbol(cell, ProjectionAngle::FirstAngle);
    let horizontal = ((symbol.axis[1][0] - symbol.axis[0][0]).powi(2)
        + (symbol.axis[1][1] - symbol.axis[0][1]).powi(2))
    .sqrt();
    let vertical = ((symbol.centre_v[1][0] - symbol.centre_v[0][0]).powi(2)
        + (symbol.centre_v[1][1] - symbol.centre_v[0][1]).powi(2))
    .sqrt();
    let table = style::table();
    let symbol_style = table
        .get(style::CENTER_SYMBOL)
        .expect("the symbol CENTER style");
    let dash = symbol_style
        .dash
        .as_ref()
        .expect("a dash-dot symbol pattern");
    assert_eq!(symbol_style.layer, "CENTER");
    assert_eq!(symbol_style.linetype.as_deref(), Some("CENTER_SYMBOL"));
    let ink_at = |x: f64| {
        let cycle: f64 = dash.iter().sum();
        let mut position = x.rem_euclid(cycle);
        let mut ink = true;
        for segment in dash {
            if position < *segment {
                return ink;
            }
            position -= segment;
            ink = !ink;
        }
        true
    };
    for (name, length) in [("horizontal", horizontal), ("vertical", vertical)] {
        assert!(ink_at(0.0), "{name}: starts with ink");
        let gap_at = dash[0] + dash[1] * 0.5;
        assert!(
            length > gap_at && !ink_at(gap_at),
            "{name}: the line is long enough to show a gap"
        );
        assert!(
            ink_at(length - 1e-9),
            "{name}: ends with ink on the overshoot"
        );
    }
}
