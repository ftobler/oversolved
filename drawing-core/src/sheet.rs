//! Sheet frame, centring marks and the ISO 7200 / ASME Y14.1 title block.
//!
//! The border is ISO 5457 (a 20 mm filing margin on the left edge and 10 mm on
//! the other edges for A0 to A4) or the ASME Y14.1 margin table. The title block
//! is one layout per standard, bottom right, with the projection symbol drawn as
//! ordinary primitives so it prints and picks like everything else.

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
    /// The side view of the truncated cone: large end, small end, small end,
    /// large end, counter-clockwise.
    pub trapezoid: [P2; 4],
    /// Outer and inner circle of the front view.
    pub circles: [(P2, f64); 2],
    /// The symbol's horizontal centre line.
    pub axis: [P2; 2],
    pub angle: ProjectionAngle,
}

/// Every fixed piece of a sheet, in sheet millimetres with +y up.
#[derive(Clone, Debug, PartialEq)]
pub struct SheetLayout {
    pub paper_mm: [f64; 2],
    pub standard: Standard,
    pub margins: Margins,
    pub frame: Rect,
    /// Four short lines crossing the frame at each side's midpoint.
    pub centring: Vec<[P2; 2]>,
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
        // ISO 5457: the left filing edge is wider than the other three.
        Standard::Iso => Margins {
            left: 20.0,
            right: 10.0,
            top: 10.0,
            bottom: 10.0,
        },
        // ASME Y14.1 margin widths, reconstructed from the commonly published
        // table and NOT verified against a primary copy of the standard in this
        // tree: 0.50 / 0.25 in for A and B, 0.75 / 0.375 for C, 0.75 / 0.50 for
        // D, 1.00 / 0.50 for E. A custom sheet takes the A format's margins.
        // Verify these against the current edition before release.
        Standard::Ansi => match size {
            SheetSize::A0 | SheetSize::AnsiE => ansi(25.4, 12.7),
            SheetSize::A1 | SheetSize::AnsiD => ansi(19.05, 12.7),
            SheetSize::A2 | SheetSize::AnsiC => ansi(19.05, 9.525),
            SheetSize::A3 | SheetSize::AnsiB => ansi(12.7, 6.35),
            SheetSize::A4 | SheetSize::AnsiA | SheetSize::Custom { .. } => ansi(12.7, 6.35),
        },
    }
}

fn ansi(left: f64, other: f64) -> Margins {
    Margins {
        left,
        right: other,
        top: other,
        bottom: other,
    }
}

/// Lay a sheet out: paper, border, centring marks, title block and symbol.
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
        centring: centring_marks(paper_mm, frame),
        title_block,
        cells,
        symbol,
    }
}

/// Four 10 mm marks running from the frame line out toward the trim edge, at
/// the middle of each side.
fn centring_marks(paper_mm: [f64; 2], frame: Rect) -> Vec<[P2; 2]> {
    const LENGTH: f64 = 10.0;
    let [width, height] = paper_mm;
    let cx = width * 0.5;
    let cy = height * 0.5;
    vec![
        [[(frame.x0 - LENGTH).max(0.0), cy], [frame.x0, cy]],
        [[frame.x1, cy], [(frame.x1 + LENGTH).min(width), cy]],
        [[cx, (frame.y0 - LENGTH).max(0.0)], [cx, frame.y0]],
        [[cx, frame.y1], [cx, (frame.y1 + LENGTH).min(height)]],
    ]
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

/// The ISO 5457 / ISO 128 projection symbol: the truncated cone's side view
/// beside its two-circle front view. First angle puts the side view left of the
/// front view; third angle mirrors that.
fn projection_symbol(cell: Rect, angle: ProjectionAngle) -> ProjectionSymbol {
    let centre = cell.centre();
    let mirror = match angle {
        ProjectionAngle::FirstAngle => 1.0,
        ProjectionAngle::ThirdAngle => -1.0,
    };
    let at = |dx: f64, dy: f64| -> P2 { [centre[0] + mirror * dx, centre[1] + dy] };
    let trapezoid = [
        at(-13.0, -6.0),
        at(-3.0, -2.5),
        at(-3.0, 2.5),
        at(-13.0, 6.0),
    ];
    let circles = [(at(5.0, 0.0), 2.5), (at(5.0, 0.0), 5.0)];
    let axis = [at(-15.0, 0.0), at(12.0, 0.0)];
    ProjectionSymbol {
        trapezoid,
        circles,
        axis,
        angle,
    }
}

/// Every primitive for one sheet: border, centring marks, title block, values
/// and the projection symbol. `sheet_number` is 1-based.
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
    for mark in &layout.centring {
        out.push(line(*mark, style::FRAME, None));
    }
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
    out.extend(symbol_primitives(layout.symbol, style::TITLE));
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

fn symbol_primitives(symbol: ProjectionSymbol, style_id: u32) -> Vec<Primitive> {
    let mut out = Vec::new();
    let t = symbol.trapezoid;
    for pair in [[t[0], t[1]], [t[1], t[2]], [t[2], t[3]], [t[3], t[0]]] {
        out.push(line(pair, style_id, None));
    }
    for (centre, radius) in symbol.circles {
        out.push(Primitive::Circle {
            centre,
            radius,
            style: Style::new(style_id, style::LAYERS[style_id as usize]),
        });
    }
    out.push(line(symbol.axis, style_id, None));
    out
}

fn line(points: [P2; 2], style_id: u32, pick: Option<String>) -> Primitive {
    Primitive::Line {
        a: points[0],
        b: points[1],
        style: Style::new(style_id, style::LAYERS[style_id as usize]).with_pick(pick),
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
    fn iso_5457_margins_are_20_left_and_10_elsewhere() {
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
                    left: 20.0,
                    right: 10.0,
                    top: 10.0,
                    bottom: 10.0
                },
                "{size:?}"
            );
        }
    }

    #[test]
    fn ansi_margins_move_with_the_sheet_size() {
        assert_eq!(margins(Standard::Ansi, &SheetSize::AnsiA).left, 12.7);
        assert_eq!(margins(Standard::Ansi, &SheetSize::AnsiB).right, 6.35);
        assert_eq!(margins(Standard::Ansi, &SheetSize::AnsiC).right, 9.525);
        assert_eq!(margins(Standard::Ansi, &SheetSize::AnsiD).right, 12.7);
        assert_eq!(margins(Standard::Ansi, &SheetSize::AnsiE).left, 25.4);
    }

    #[test]
    fn an_a3_frame_is_a_420_by_297_page_with_four_centring_marks() {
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
                x0: 20.0,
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
        assert_eq!(layout.centring.len(), 4);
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
        assert_eq!(first.circles.len(), 2);
        assert_eq!(first.trapezoid.len(), 4);
        // The trapezoid's large end is 12 mm tall and its small end 5 mm.
        assert!((first.trapezoid[3][1] - first.trapezoid[0][1] - 12.0).abs() < 1e-12);
        assert!((first.trapezoid[2][1] - first.trapezoid[1][1] - 5.0).abs() < 1e-12);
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
        assert_eq!(m.left, 20.0);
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
}
