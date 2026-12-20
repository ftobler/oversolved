//! Sheet frame and the ISO 7200 / ASME Y14.1 title block.
//!
//! The border has even margins: 10 mm on every side for ISO and one width per
//! size for ANSI (the user chose an even frame over the ISO 5457 / ASME filing
//! margin, 2026-12-18). The title block is one layout per standard, bottom
//! right, with the projection symbol drawn as ordinary primitives so it prints
//! and picks like everything else.

use export_2d::{Primitive, Style, P2};

use crate::context::DrawingContext;
use crate::doc::features::{
    DrawingFeature, ProjectionAngle, Ratio, SheetDef, SheetSize, Standard, TitleBlock,
};
use crate::style;

/// A rectangle with an increasing y-up corner pair.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Rect {
    pub fn width(self) -> f64 {
        self.x1 - self.x0
    }

    pub fn height(self) -> f64 {
        self.y1 - self.y0
    }

    pub fn centre(self) -> P2 {
        [(self.x0 + self.x1) * 0.5, (self.y0 + self.y1) * 0.5]
    }
}

/// Distance from each paper edge to the frame line, in millimetres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Margins {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

/// One title block field cell. `field` is the pick and title block spelling.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TitleCell {
    pub field: &'static str,
    pub caption: &'static str,
    pub rect: Rect,
    /// Text height of the value, in millimetres.
    pub height: f64,
}

/// The projection symbol's geometry, relative to the sheet.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProjectionSymbol {
    /// The side view of the truncated cone: small end, large end, large end,
    /// small end, counter-clockwise.
    pub trapezoid: [P2; 4],
    /// The end view's inner and outer circles.
    pub circles: [(P2, f64); 2],
    /// The horizontal centre line through both views.
    pub axis: [P2; 2],
    /// The vertical centre line through the two-circle end view.
    pub centre_v: [P2; 2],
    pub angle: ProjectionAngle,
}

/// Every fixed piece of a sheet, in sheet millimetres with +y up.
#[derive(Clone, Debug, PartialEq)]
pub struct SheetLayout {
    pub paper_mm: [f64; 2],
    pub standard: Standard,
    pub margins: Margins,
    pub frame: Rect,
    pub title_block: Rect,
    pub cells: Vec<TitleCell>,
    pub symbol: ProjectionSymbol,
}

/// The title block width shared by both standards; the layouts differ in their
/// rows, not their footprint.
pub const TITLE_BLOCK_WIDTH_MM: f64 = 180.0;
pub const TITLE_BLOCK_HEIGHT_MM: f64 = 50.0;

/// The margins a standard uses for a sheet size.
pub fn margins(standard: Standard, size: &SheetSize) -> Margins {
    match standard {
        // The user chose an even frame over the ISO 5457 / ASME filing margin
        // (2026-12-18).
        Standard::Iso => Margins {
            left: 10.0,
            right: 10.0,
            top: 10.0,
            bottom: 10.0,
        },
        // ASME Y14.1 margin widths, reconstructed from the commonly published
        // table and NOT verified against a primary copy of the standard in this
        // tree: 0.25 in for A and B, 0.375 in for C, 0.50 in for D and E. A
        // custom sheet takes the A format's margins. Verify these widths against
        // the current edition before release.
        Standard::Ansi => match size {
            SheetSize::A0 | SheetSize::AnsiE => ansi(12.7),
            SheetSize::A1 | SheetSize::AnsiD => ansi(12.7),
            SheetSize::A2 | SheetSize::AnsiC => ansi(9.525),
            SheetSize::A3 | SheetSize::AnsiB => ansi(6.35),
            SheetSize::A4 | SheetSize::AnsiA | SheetSize::Custom { .. } => ansi(6.35),
        },
    }
}

fn ansi(width: f64) -> Margins {
    Margins {
        left: width,
        right: width,
        top: width,
        bottom: width,
    }
}

/// Lay a sheet out: paper, border, title block and symbol.
pub fn layout(
    paper_mm: [f64; 2],
    standard: Standard,
    size: &SheetSize,
    angle: ProjectionAngle,
) -> SheetLayout {
    let margins = margins(standard, size);
    let frame = Rect {
        x0: margins.left,
        y0: margins.bottom,
        x1: paper_mm[0] - margins.right,
        y1: paper_mm[1] - margins.top,
    };
    let title_block = Rect {
        x0: frame.x1 - TITLE_BLOCK_WIDTH_MM.min(frame.width().max(0.0)),
        y0: frame.y0,
        x1: frame.x1,
        y1: frame.y0 + TITLE_BLOCK_HEIGHT_MM.min(frame.height().max(0.0)),
    };
    let (cells, symbol_cell) = match standard {
        Standard::Iso => iso_cells(title_block),
        Standard::Ansi => ansi_cells(title_block),
    };
    let symbol = projection_symbol(symbol_cell, angle);
    SheetLayout {
        paper_mm,
        standard,
        margins,
        frame,
        title_block,
        cells,
        symbol,
    }
}

fn iso_cells(block: Rect) -> (Vec<TitleCell>, Rect) {
    let (x0, y0, x1, y1) = (block.x0, block.y0, block.x1, block.y1);
    let sx = block.width() / TITLE_BLOCK_WIDTH_MM;
    let sy = block.height() / TITLE_BLOCK_HEIGHT_MM;
    let rows = [y1 - 18.0 * sy, y1 - 28.0 * sy, y1 - 39.0 * sy, y0];
    let w = |value: f64| value * sx;
    let symbol = Rect {
        x0: x1 - w(30.0),
        y0: rows[0],
        x1,
        y1,
    };
    let cells = vec![
        cell("title", "TITLE", x0, x1 - w(30.0), rows[0], y1, 5.0),
        cell(
            "number",
            "DRAWING No.",
            x0,
            x0 + w(70.0),
            rows[1],
            rows[0],
            3.5,
        ),
        cell(
            "revision",
            "REV",
            x0 + w(70.0),
            x0 + w(95.0),
            rows[1],
            rows[0],
            3.5,
        ),
        cell(
            "material",
            "MATERIAL",
            x0 + w(95.0),
            x1,
            rows[1],
            rows[0],
            3.5,
        ),
        cell("scale", "SCALE", x0, x0 + w(30.0), rows[2], rows[1], 3.5),
        cell(
            "sheet",
            "SHEET",
            x0 + w(30.0),
            x0 + w(60.0),
            rows[2],
            rows[1],
            3.5,
        ),
        cell(
            "date",
            "DATE",
            x0 + w(60.0),
            x0 + w(105.0),
            rows[2],
            rows[1],
            3.5,
        ),
        cell(
            "drawn_by",
            "DRAWN",
            x0 + w(105.0),
            x0 + w(145.0),
            rows[2],
            rows[1],
            3.5,
        ),
        cell(
            "checked_by",
            "CHECKED",
            x0 + w(145.0),
            x1,
            rows[2],
            rows[1],
            3.5,
        ),
        cell("company", "COMPANY", x0, x1, rows[3], rows[2], 3.5),
    ];
    (cells, symbol)
}

fn ansi_cells(block: Rect) -> (Vec<TitleCell>, Rect) {
    let (x0, y0, x1, y1) = (block.x0, block.y0, block.x1, block.y1);
    let sx = block.width() / TITLE_BLOCK_WIDTH_MM;
    let sy = block.height() / TITLE_BLOCK_HEIGHT_MM;
    let rows = [y1 - 20.0 * sy, y1 - 30.0 * sy, y1 - 40.0 * sy, y0];
    let w = |value: f64| value * sx;
    let symbol = Rect {
        x0: x1 - w(30.0),
        y0: rows[0],
        x1,
        y1,
    };
    let cells = vec![
        cell("title", "TITLE", x0, x1 - w(30.0), rows[0], y1, 5.0),
        cell("number", "DWG No.", x0, x0 + w(90.0), rows[1], rows[0], 3.5),
        cell(
            "revision",
            "REV",
            x0 + w(90.0),
            x0 + w(120.0),
            rows[1],
            rows[0],
            3.5,
        ),
        cell("sheet", "SHEET", x0 + w(120.0), x1, rows[1], rows[0], 3.5),
        cell(
            "material",
            "MATERIAL",
            x0,
            x0 + w(60.0),
            rows[2],
            rows[1],
            3.5,
        ),
        cell(
            "scale",
            "SCALE",
            x0 + w(60.0),
            x0 + w(90.0),
            rows[2],
            rows[1],
            3.5,
        ),
        cell("date", "DATE", x0 + w(90.0), x1, rows[2], rows[1], 3.5),
        cell("drawn_by", "DRAWN", x0, x0 + w(60.0), rows[3], rows[2], 3.5),
        cell(
            "checked_by",
            "CHECKED",
            x0 + w(60.0),
            x0 + w(120.0),
            rows[3],
            rows[2],
            3.5,
        ),
        cell(
            "company",
            "COMPANY",
            x0 + w(120.0),
            x1,
            rows[3],
            rows[2],
            3.5,
        ),
    ];
    (cells, symbol)
}

fn cell(
    field: &'static str,
    caption: &'static str,
    x0: f64,
    x1: f64,
    y0: f64,
    y1: f64,
    height: f64,
) -> TitleCell {
    TitleCell {
        field,
        caption,
        rect: Rect { x0, y0, x1, y1 },
        height,
    }
}

/// The ISO 5456-2 / ISO 128 projection symbol: the truncated cone seen from its
/// small end beside the two-circle end view. First angle puts the end view on
/// the far side of the small end, so the cone widens toward the circles; third
/// angle mirrors it.
fn projection_symbol(cell: Rect, angle: ProjectionAngle) -> ProjectionSymbol {
    let centre = cell.centre();
    let mirror = match angle {
        ProjectionAngle::FirstAngle => 1.0,
        ProjectionAngle::ThirdAngle => -1.0,
    };
    // The outline and its 2 mm centre-line overshoots run from -16 to 12 about
    // the local origin, so shift the pair 2 mm toward the circles to sit
    // centred in the 30 mm title cell with 1 mm clearance each side.
    let at = |dx: f64, dy: f64| -> P2 { [centre[0] + mirror * (dx + 2.0), centre[1] + dy] };
    // ISO 5456-2: the large end D = 10 matches the outer circle, the small end
    // d = 5 matches the inner circle, and the 10 mm length leaves a 4 mm gap.
    let trapezoid = [
        at(-14.0, -2.5),
        at(-4.0, -5.0),
        at(-4.0, 5.0),
        at(-14.0, 2.5),
    ];
    let circles = [(at(5.0, 0.0), 2.5), (at(5.0, 0.0), 5.0)];
    let axis = [at(-16.0, 0.0), at(12.0, 0.0)];
    let centre_v = [at(5.0, -7.0), at(5.0, 7.0)];
    ProjectionSymbol {
        trapezoid,
        circles,
        axis,
        centre_v,
        angle,
    }
}

/// Every primitive for one sheet: border, title block, values and the
/// projection symbol. `sheet_number` is 1-based.
pub fn primitives(
    layout: &SheetLayout,
    sheet_id: &str,
    sheet: &SheetDef,
    sheet_number: usize,
    sheet_count: usize,
) -> Vec<Primitive> {
    let mut out = Vec::new();
    out.push(polyline(
        &[
            [layout.frame.x0, layout.frame.y0],
            [layout.frame.x1, layout.frame.y0],
            [layout.frame.x1, layout.frame.y1],
            [layout.frame.x0, layout.frame.y1],
        ],
        true,
        style::FRAME,
        style::LAYERS[style::FRAME as usize],
        None,
    ));
    if layout.paper_mm[0] <= 0.0 || layout.paper_mm[1] <= 0.0 {
        return out;
    }
    for cell in &layout.cells {
        out.push(cell_border(sheet_id, cell));
        out.push(cell_hit_area(sheet_id, cell));
        out.push(text(
            [cell.rect.x0 + 1.5, cell.rect.y0 + 2.0],
            2.5,
            cell.caption,
            style::TITLE,
            None,
        ));
        let value = value_of(cell.field, sheet, sheet_number, sheet_count);
        if !value.is_empty() {
            let baseline = cell.rect.y1 - cell.height - 1.0;
            out.push(text(
                [cell.rect.x0 + 1.5, baseline],
                cell.height,
                &value,
                style::TITLE,
                Some(format!("t:{sheet_id}:{}", cell.field)),
            ));
        }
    }
    out.extend(symbol_primitives(layout.symbol));
    out
}

fn cell_border(sheet_id: &str, cell: &TitleCell) -> Primitive {
    polyline(
        &[
            [cell.rect.x0, cell.rect.y0],
            [cell.rect.x1, cell.rect.y0],
            [cell.rect.x1, cell.rect.y1],
            [cell.rect.x0, cell.rect.y1],
        ],
        true,
        style::TITLE,
        style::LAYERS[style::TITLE as usize],
        Some(format!("t:{sheet_id}:{}", cell.field)),
    )
}

/// The cell's pickable area: an unpainted closed outline over the whole cell, so
/// an empty field is still selectable. The SVG writer marks it
/// `pointer-events="all"` in interactive mode; it is invisible in export.
fn cell_hit_area(sheet_id: &str, cell: &TitleCell) -> Primitive {
    polyline(
        &[
            [cell.rect.x0, cell.rect.y0],
            [cell.rect.x1, cell.rect.y0],
            [cell.rect.x1, cell.rect.y1],
            [cell.rect.x0, cell.rect.y1],
        ],
        true,
        style::HIT,
        style::LAYERS[style::TITLE as usize],
        Some(format!("t:{sheet_id}:{}", cell.field)),
    )
}

/// The text a title block cell shows. Scale and sheet number are derived; the
/// authored fields come straight from the block.
fn value_of(field: &str, sheet: &SheetDef, sheet_number: usize, sheet_count: usize) -> String {
    let block: &TitleBlock = &sheet.title_block;
    match field {
        "title" => block.title.clone(),
        "number" => block.number.clone(),
        "revision" => block.revision.clone(),
        "material" => block.material.clone(),
        "drawn_by" => block.drawn_by.clone(),
        "checked_by" => block.checked_by.clone(),
        "date" => block.date.clone(),
        "company" => block.company.clone().unwrap_or_default(),
        "scale" => scale_text(sheet.scale),
        "sheet" => format!("{sheet_number} OF {sheet_count}"),
        _ => String::new(),
    }
}

fn scale_text(ratio: Ratio) -> String {
    format!("{}:{}", ratio.0, ratio.1)
}

fn symbol_primitives(symbol: ProjectionSymbol) -> Vec<Primitive> {
    let mut out = Vec::new();
    let t = symbol.trapezoid;
    for pair in [[t[0], t[1]], [t[1], t[2]], [t[2], t[3]], [t[3], t[0]]] {
        out.push(line(pair, style::TITLE, None));
    }
    for (centre, radius) in symbol.circles {
        out.push(Primitive::Circle {
            centre,
            radius,
            style: Style::new(style::TITLE, style::layer(style::TITLE)),
        });
    }
    out.push(line(symbol.axis, style::CENTER_SYMBOL, None));
    out.push(line(symbol.centre_v, style::CENTER_SYMBOL, None));
    out
}

fn line(points: [P2; 2], style_id: u32, pick: Option<String>) -> Primitive {
    Primitive::Line {
        a: points[0],
        b: points[1],
        style: Style::new(style_id, style::layer(style_id)).with_pick(pick),
    }
}

fn polyline(
    points: &[P2],
    closed: bool,
    style_id: u32,
    layer: &str,
    pick: Option<String>,
) -> Primitive {
    Primitive::LwPolyline {
        points: points.to_vec(),
        closed,
        style: Style::new(style_id, layer).with_pick(pick),
    }
}

fn text(at: P2, height: f64, text: &str, style_id: u32, pick: Option<String>) -> Primitive {
    Primitive::Text {
        at,
        height,
        text: text.to_string(),
        angle: 0.0,
        style: Style::new(style_id, style::LAYERS[style_id as usize]).with_pick(pick),
    }
}

/// The paper size a sheet draws on, from its own definition.
pub fn paper_of(sheet: &SheetDef, ctx: &DrawingContext) -> Option<[f64; 2]> {
    ctx.paper_mm(&sheet.size, sheet.orientation)
}

/// The 1-based sheet number and the total sheet count, in document order.
pub fn sheet_number(doc: &crate::doc::DrawingDoc, sheet_id: &str) -> Option<(usize, usize)> {
    let mut count = 0;
    let mut found = None;
    for feature in &doc.features {
        if let DrawingFeature::Sheet { id, .. } = feature {
            count += 1;
            if id == sheet_id {
                found = Some(count);
            }
        }
    }
    found.map(|number| (number, count))
}

/// The half-turn of the projection symbol, exposed for the sheet golden's
/// structural check: the circles sit on the front-view side.
pub fn symbol_circle_side(symbol: &ProjectionSymbol) -> f64 {
    symbol.circles[0].0[0] - (symbol.trapezoid[0][0] + symbol.trapezoid[1][0]) * 0.5
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{Orientation, SheetSize, Standard};

    fn sheet(size: SheetSize, orientation: Orientation, scale: Ratio) -> SheetDef {
        SheetDef {
            size,
            orientation,
            scale,
            title_block: TitleBlock::default(),
        }
    }

    #[test]
    fn iso_margins_are_10_on_every_side() {
        for size in [
            SheetSize::A0,
            SheetSize::A1,
            SheetSize::A2,
            SheetSize::A3,
            SheetSize::A4,
        ] {
            let m = margins(Standard::Iso, &size);
            assert_eq!(
                m,
                Margins {
                    left: 10.0,
                    right: 10.0,
                    top: 10.0,
                    bottom: 10.0
                },
                "{size:?}"
            );
        }
    }

    #[test]
    fn ansi_margins_are_even_and_move_with_the_sheet_size() {
        for (size, width) in [
            (SheetSize::AnsiA, 6.35),
            (SheetSize::AnsiB, 6.35),
            (SheetSize::AnsiC, 9.525),
            (SheetSize::AnsiD, 12.7),
            (SheetSize::AnsiE, 12.7),
        ] {
            let m = margins(Standard::Ansi, &size);
            assert_eq!(m.left, width, "{size:?}");
            assert_eq!(m.left, m.right, "{size:?}");
            assert_eq!(m.left, m.top, "{size:?}");
            assert_eq!(m.left, m.bottom, "{size:?}");
        }
    }

    #[test]
    fn an_a3_frame_is_a_420_by_297_page_with_even_margins() {
        let paper = [420.0, 297.0];
        let layout = layout(
            paper,
            Standard::Iso,
            &SheetSize::A3,
            ProjectionAngle::FirstAngle,
        );
        assert_eq!(
            layout.frame,
            Rect {
                x0: 10.0,
                y0: 10.0,
                x1: 410.0,
                y1: 287.0
            }
        );
        assert_eq!(
            layout.title_block,
            Rect {
                x0: 230.0,
                y0: 10.0,
                x1: 410.0,
                y1: 60.0
            }
        );
        assert_eq!(layout.cells.len(), 10);
        assert_eq!(layout.cells[0].field, "title");
        assert_eq!(
            layout
                .cells
                .iter()
                .map(|c| c.field)
                .filter(|f| *f == "sheet")
                .count(),
            1
        );
    }

    #[test]
    fn the_projection_symbol_mirrors_across_the_two_angles() {
        let cell = Rect {
            x0: 380.0,
            y0: 42.0,
            x1: 410.0,
            y1: 60.0,
        };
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
            assert!((small_height - 5.0).abs() < 1e-12, "{name}: small end 5 mm");
            assert!(
                (large_height - 10.0).abs() < 1e-12,
                "{name}: large end 10 mm"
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
        let cell = Rect {
            x0: 380.0,
            y0: 42.0,
            x1: 410.0,
            y1: 60.0,
        };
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
        let table = style::table(Standard::Iso);
        assert_eq!(
            table.get(style::CENTER_SYMBOL).expect("symbol style").layer,
            "CENTER"
        );
        assert_eq!(style::layer(style::CENTER_SYMBOL), "CENTER");
    }

    #[test]
    fn the_projection_symbol_centre_lines_pass_through_and_past_the_views() {
        let cell = Rect {
            x0: 380.0,
            y0: 42.0,
            x1: 410.0,
            y1: 60.0,
        };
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
    fn the_projection_symbol_fits_its_title_cell() {
        for standard in [Standard::Iso, Standard::Ansi] {
            for angle in [ProjectionAngle::FirstAngle, ProjectionAngle::ThirdAngle] {
                let laid_out = layout([420.0, 297.0], standard, &SheetSize::A3, angle);
                let cell = match standard {
                    Standard::Iso => iso_cells(laid_out.title_block).1,
                    Standard::Ansi => ansi_cells(laid_out.title_block).1,
                };
                let symbol = laid_out.symbol;
                let mut min = [f64::INFINITY, f64::INFINITY];
                let mut max = [f64::NEG_INFINITY, f64::NEG_INFINITY];
                let mut include = |point: P2| {
                    min[0] = min[0].min(point[0]);
                    min[1] = min[1].min(point[1]);
                    max[0] = max[0].max(point[0]);
                    max[1] = max[1].max(point[1]);
                };
                for point in symbol.trapezoid {
                    include(point);
                }
                for (centre, radius) in symbol.circles {
                    include([centre[0] - radius, centre[1] - radius]);
                    include([centre[0] + radius, centre[1] + radius]);
                }
                for point in symbol.axis.into_iter().chain(symbol.centre_v) {
                    include(point);
                }
                assert!(
                    min[0] >= cell.x0 && min[1] >= cell.y0,
                    "{standard:?} {angle:?}: {min:?} outside {cell:?}"
                );
                assert!(
                    max[0] <= cell.x1 && max[1] <= cell.y1,
                    "{standard:?} {angle:?}: {max:?} outside {cell:?}"
                );
            }
        }
    }

    #[test]
    fn the_symbol_center_dash_leaves_gaps_and_inks_the_overshoots_in_both_standards() {
        let cell = Rect {
            x0: 380.0,
            y0: 42.0,
            x1: 410.0,
            y1: 60.0,
        };
        let symbol = projection_symbol(cell, ProjectionAngle::FirstAngle);
        let horizontal = ((symbol.axis[1][0] - symbol.axis[0][0]).powi(2)
            + (symbol.axis[1][1] - symbol.axis[0][1]).powi(2))
        .sqrt();
        let vertical = ((symbol.centre_v[1][0] - symbol.centre_v[0][0]).powi(2)
            + (symbol.centre_v[1][1] - symbol.centre_v[0][1]).powi(2))
        .sqrt();
        for standard in [Standard::Iso, Standard::Ansi] {
            let table = style::table(standard);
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
                assert!(ink_at(0.0), "{standard:?} {name}: starts with ink");
                let gap_at = dash[0] + dash[1] * 0.5;
                assert!(
                    length > gap_at && !ink_at(gap_at),
                    "{standard:?} {name}: the line is long enough to show a gap"
                );
                assert!(
                    ink_at(length - 1e-9),
                    "{standard:?} {name}: ends with ink on the overshoot"
                );
            }
        }
    }

    #[test]
    fn scale_and_sheet_number_are_derived_fields() {
        let sheet = sheet(SheetSize::A3, Orientation::Landscape, Ratio(1, 2));
        assert_eq!(value_of("scale", &sheet, 1, 3), "1:2");
        assert_eq!(value_of("sheet", &sheet, 1, 3), "1 OF 3");
        assert_eq!(value_of("title", &sheet, 1, 1), "");
    }

    #[test]
    fn a_custom_sheet_uses_the_iso_margins() {
        let m = margins(
            Standard::Iso,
            &SheetSize::Custom {
                width: 300.0,
                height: 400.0,
            },
        );
        assert_eq!(m.left, 10.0);
        assert_eq!(m.right, 10.0);
    }

    #[test]
    fn a_title_block_never_outgrows_its_frame() {
        let paper = [100.0, 80.0];
        let layout = layout(
            paper,
            Standard::Iso,
            &SheetSize::Custom {
                width: 100.0,
                height: 80.0,
            },
            ProjectionAngle::FirstAngle,
        );
        assert!(layout.title_block.x0 >= layout.frame.x0);
        assert!(layout.title_block.y1 <= layout.frame.y1);
        assert!(layout
            .cells
            .iter()
            .all(|cell| cell.rect.x0 >= layout.frame.x0));
    }

    #[test]
    fn primitives_include_the_frame_cells_and_symbol() {
        let paper = [420.0, 297.0];
        let layout = layout(
            paper,
            Standard::Iso,
            &SheetSize::A3,
            ProjectionAngle::FirstAngle,
        );
        let mut sheet = sheet(SheetSize::A3, Orientation::Landscape, Ratio::ONE_TO_ONE);
        sheet.title_block = TitleBlock {
            title: "Bracket".to_string(),
            number: "DWG-1".to_string(),
            revision: "A".to_string(),
            material: "Steel".to_string(),
            drawn_by: "AB".to_string(),
            checked_by: "CD".to_string(),
            date: "2026-12-02".to_string(),
            company: Some("Oversolved".to_string()),
        };
        let all_primitives = primitives(&layout, "s1", &sheet, 1, 1);
        let circles = all_primitives
            .iter()
            .filter(|p| matches!(p, Primitive::Circle { .. }))
            .count();
        assert_eq!(circles, 2, "the projection symbol's two circles");
        let picks = all_primitives
            .iter()
            .filter(|p| {
                p.style()
                    .pick
                    .as_deref()
                    .map(|id| id.starts_with("t:s1:"))
                    .unwrap_or(false)
            })
            .count();
        assert_eq!(picks, 30, "ten borders, ten hit areas and ten values");
        let hits = all_primitives
            .iter()
            .filter(|p| p.style().id == style::HIT)
            .count();
        assert_eq!(hits, 10, "one unpainted hit area per cell");

        let mut empty = sheet.clone();
        empty.title_block = TitleBlock::default();
        let empty_primitives = primitives(&layout, "s1", &empty, 1, 1);
        assert!(
            empty_primitives.iter().any(|p| {
                p.style().id == style::HIT && p.style().pick.as_deref() == Some("t:s1:title")
            }),
            "an empty title cell is still pickable"
        );
    }

    #[test]
    fn primitives_have_no_marks_between_the_paper_edge_and_the_frame() {
        let paper = [420.0, 297.0];
        for standard in [Standard::Iso, Standard::Ansi] {
            let layout = layout(paper, standard, &SheetSize::A3, ProjectionAngle::FirstAngle);
            let sheet = sheet(SheetSize::A3, Orientation::Landscape, Ratio::ONE_TO_ONE);
            let in_margin = |point: P2| {
                point[0] >= 0.0
                    && point[0] <= paper[0]
                    && point[1] >= 0.0
                    && point[1] <= paper[1]
                    && (point[0] < layout.frame.x0
                        || point[0] > layout.frame.x1
                        || point[1] < layout.frame.y0
                        || point[1] > layout.frame.y1)
            };
            let outside = primitives(&layout, "s1", &sheet, 1, 1)
                .iter()
                .filter(|primitive| match primitive {
                    Primitive::Line { a, b, .. } => in_margin(*a) || in_margin(*b),
                    Primitive::LwPolyline { points, .. } => points.iter().any(|p| in_margin(*p)),
                    Primitive::Circle { centre, radius, .. } => {
                        in_margin(*centre)
                            || in_margin([centre[0] - radius, centre[1] - radius])
                            || in_margin([centre[0] + radius, centre[1] + radius])
                    }
                    Primitive::Text { at, .. } => in_margin(*at),
                    other => panic!("unexpected sheet primitive {other:?}"),
                })
                .count();
            assert_eq!(
                outside, 0,
                "{standard:?}: no centring ticks outside the frame"
            );
        }
    }
}
