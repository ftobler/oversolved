//! The title block: one 277 x 21 mm strip, bottom right on the frame, with the
//! Oversolved mark, the fields and the projection symbol.
//!
//! The strip is exactly the frame width of an A3 portrait sheet. A narrower
//! frame folds it into two bands at the frame's own width.

use std::sync::OnceLock;

use export_2d::{text, Primitive, Style, P2};

use crate::doc::features::{ProjectionAngle, SheetDef};
use crate::sheet::{line, polyline, scale_text, text_line, Rect};
use crate::style;

const STRIP_WIDTH_MM: f64 = 277.0;
const BAND_HEIGHT_MM: f64 = 21.0;
const ROW_HEIGHT_MM: f64 = BAND_HEIGHT_MM * 0.5;
const LOGO_WIDTH_MM: f64 = 47.0;
/// Where the field columns start: right of the logo and the title.
const FIELDS_X_MM: f64 = 115.5;

/// Text keeps this far off its cell's left and right rules.
const INSET_MM: f64 = 1.5;
/// Baselines, measured down from the cell's top edge.
const CAPTION_BASELINE_MM: f64 = 2.7;
const VALUE_BASELINE_MM: f64 = 6.2;
const TITLE_BASELINE_MM: f64 = 9.5;
/// The subtitle's baseline below the title's last one.
const SUBTITLE_STEP_MM: f64 = 4.2;
/// Descenders reach this share of the text height below the baseline.
const DESCENT: f64 = 0.25;

/// The projection symbol is drawn at this share of its ISO 5456-2 size, so it
/// stands in half a band beside the sheet number.
const SYMBOL_SCALE: f64 = 0.42;
/// The symbol's half length along its axis, centre line overshoots included.
const SYMBOL_HALF_LENGTH_MM: f64 = 14.0 * SYMBOL_SCALE;
const SYMBOL_MARGIN_MM: f64 = 1.0;

/// One title block field cell. `field` is the pick and title block spelling.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TitleCell {
    pub field: &'static str,
    pub caption: &'static str,
    pub rect: Rect,
}

/// The projection symbol's geometry, relative to the sheet.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProjectionSymbol {
    /// The truncated cone's side view, counter-clockwise from the small end.
    pub trapezoid: [P2; 4],
    /// The end view's inner and outer circles.
    pub circles: [(P2, f64); 2],
    /// The horizontal centre line through both views.
    pub axis: [P2; 2],
    /// The vertical centre line through the two-circle end view.
    pub centre_v: [P2; 2],
    pub angle: ProjectionAngle,
}

/// The laid-out title block, in sheet millimetres.
#[derive(Clone, Debug, PartialEq)]
pub struct TitleBlockLayout {
    pub rect: Rect,
    pub logo: Rect,
    pub cells: Vec<TitleCell>,
    pub symbol: ProjectionSymbol,
}

impl TitleBlockLayout {
    /// Whether the sheet cell holds the symbol; a tiny custom sheet's does not.
    fn symbol_fits(&self) -> bool {
        let cell = self.cells[self.cells.len() - 1].rect;
        let [left, right] = [self.symbol.axis[0][0], self.symbol.axis[1][0]];
        let [bottom, top] = [self.symbol.centre_v[0][1], self.symbol.centre_v[1][1]];
        left.min(right) > cell.x0 && bottom > cell.y0 && top < cell.y1
    }
}

/// Every pickable field, cells first. The subtitle is a line inside the title's
/// cell, so it has a pick and no cell.
pub fn pick_fields(layout: &TitleBlockLayout) -> impl Iterator<Item = &'static str> + '_ {
    layout
        .cells
        .iter()
        .map(|cell| cell.field)
        .chain(std::iter::once("subtitle"))
}

/// A field column right of the title: its field, caption, and x range on the
/// strip.
type Column = (&'static str, &'static str, f64, f64);

const TOP_ROW: [Column; 4] = [
    ("material", "Material", FIELDS_X_MM, 148.7),
    ("tolerances", "General tolerances", 148.7, 181.9),
    ("surface_finish", "Surface finish", 181.9, 215.0),
    ("number", "Drawing number", 215.0, STRIP_WIDTH_MM),
];
const BOTTOM_ROW: [Column; 6] = [
    ("drawn_by", "Drawn / date", FIELDS_X_MM, 148.7),
    ("checked_by", "Checked / date", 148.7, 181.9),
    ("approved_by", "Approved / date", 181.9, 215.0),
    ("scale", "Scale", 215.0, 233.0),
    ("revision", "Rev", 233.0, 251.2),
    ("sheet", "Sheet", 251.2, STRIP_WIDTH_MM),
];

/// Lay the block out in the frame's bottom right corner: the full strip where
/// it fits, else folded, with the logo and title above the field columns.
pub fn layout(frame: Rect, angle: ProjectionAngle) -> TitleBlockLayout {
    let frame_width = frame.width().max(0.0);
    // A3 portrait and A4 landscape are exactly as wide as the strip.
    let folded = frame_width < STRIP_WIDTH_MM - 1e-6;
    let (width, height) = if folded {
        (frame_width, 2.0 * BAND_HEIGHT_MM)
    } else {
        (STRIP_WIDTH_MM, BAND_HEIGHT_MM)
    };
    let sy = 1.0_f64.min(frame.height().max(0.0) / height);
    let rect = Rect {
        x0: frame.x1 - width,
        y0: frame.y0,
        x1: frame.x1,
        y1: frame.y0 + height * sy,
    };
    let band = BAND_HEIGHT_MM * sy;
    let row = ROW_HEIGHT_MM * sy;
    let title_right = if folded { width } else { FIELDS_X_MM };
    let logo = Rect {
        x0: rect.x0,
        y0: rect.y1 - band,
        x1: rect.x0 + LOGO_WIDTH_MM.min(width),
        y1: rect.y1,
    };
    let mut cells = vec![TitleCell {
        field: "title",
        caption: "Title",
        rect: Rect {
            x0: logo.x1,
            x1: rect.x0 + title_right,
            ..logo
        },
    }];
    let column_x = |x: f64| {
        rect.x0
            + if folded {
                (x - FIELDS_X_MM) * width / (STRIP_WIDTH_MM - FIELDS_X_MM)
            } else {
                x
            }
    };
    let mut push = |columns: &[Column], y0: f64| {
        cells.extend(columns.iter().map(|&(field, caption, x0, x1)| TitleCell {
            field,
            caption,
            rect: Rect {
                x0: column_x(x0),
                y0,
                x1: column_x(x1),
                y1: y0 + row,
            },
        }));
    };
    push(&TOP_ROW, rect.y0 + row);
    push(&BOTTOM_ROW, rect.y0);
    let sheet_cell = cells[cells.len() - 1].rect;
    TitleBlockLayout {
        rect,
        logo,
        cells,
        symbol: projection_symbol(sheet_cell, angle),
    }
}

/// The ISO 5456-2 / ISO 128 projection symbol: the truncated cone from its small
/// end beside the two-circle end view. First angle puts the end view on the far
/// side of the small end, so the cone widens toward the circles; third mirrors it.
fn projection_symbol(cell: Rect, angle: ProjectionAngle) -> ProjectionSymbol {
    let centre = [
        cell.x1 - SYMBOL_MARGIN_MM - SYMBOL_HALF_LENGTH_MM,
        cell.centre()[1],
    ];
    let mirror = match angle {
        ProjectionAngle::FirstAngle => 1.0,
        ProjectionAngle::ThirdAngle => -1.0,
    };
    // The outline and its 2 mm overshoots run from -16 to 12 about the local
    // origin, so shift the pair 2 mm toward the circles to centre it.
    let at = |dx: f64, dy: f64| -> P2 {
        [
            centre[0] + mirror * (dx + 2.0) * SYMBOL_SCALE,
            centre[1] + dy * SYMBOL_SCALE,
        ]
    };
    // ISO 5456-2: the large end D = 10 matches the outer circle, the small end
    // d = 5 matches the inner circle, and the 10 mm length leaves a 4 mm gap.
    let trapezoid = [
        at(-14.0, -2.5),
        at(-4.0, -5.0),
        at(-4.0, 5.0),
        at(-14.0, 2.5),
    ];
    let circles = [
        (at(5.0, 0.0), 2.5 * SYMBOL_SCALE),
        (at(5.0, 0.0), 5.0 * SYMBOL_SCALE),
    ];
    ProjectionSymbol {
        trapezoid,
        circles,
        axis: [at(-16.0, 0.0), at(12.0, 0.0)],
        centre_v: [at(5.0, -7.0), at(5.0, 7.0)],
        angle,
    }
}

/// Which side of the cone the circles stand on: positive is right.
pub fn symbol_circle_side(symbol: &ProjectionSymbol) -> f64 {
    symbol.circles[0].0[0] - (symbol.trapezoid[0][0] + symbol.trapezoid[1][0]) * 0.5
}

/// The block's primitives. `sheet_number` is 1-based.
pub fn primitives(
    layout: &TitleBlockLayout,
    sheet_id: &str,
    sheet: &SheetDef,
    sheet_number: usize,
    sheet_count: usize,
) -> Vec<Primitive> {
    let mut out = Vec::new();
    for cell in &layout.cells {
        let pick = format!("t:{sheet_id}:{}", cell.field);
        out.push(outline(cell.rect, style::TITLE, Some(pick.clone())));
        out.push(outline(cell.rect, style::HIT, Some(pick.clone())));
        let right = if cell.field == "sheet" {
            layout.symbol.axis[0][0].min(layout.symbol.axis[1][0])
        } else {
            cell.rect.x1 - INSET_MM
        };
        let left = cell.rect.x0 + INSET_MM;
        let width = right - left;
        // Only a custom sheet is small enough to leave a text out.
        if text::width(cell.caption, style::TEXT_CAPTION_MM) <= width
            && lines_below(cell.rect, CAPTION_BASELINE_MM, style::TEXT_CAPTION_MM) > 0
        {
            out.push(text_line(
                [left, cell.rect.y1 - CAPTION_BASELINE_MM],
                style::TEXT_CAPTION_MM,
                cell.caption,
                style::TITLE,
                None,
            ));
        }
        if cell.field == "title" {
            title_text(&mut out, cell.rect, sheet_id, sheet);
            continue;
        }
        let value = value_of(cell.field, sheet, sheet_number, sheet_count);
        let max_lines = lines_below(cell.rect, VALUE_BASELINE_MM, style::TEXT_SMALL_MM);
        let lines = if matches!(cell.field, "scale" | "sheet") {
            whole_or_nothing(&value, style::TEXT_SMALL_MM, width, max_lines)
        } else {
            fit_lines(&value, style::TEXT_SMALL_MM, width, max_lines)
        };
        if !lines.is_empty() {
            out.push(text_line(
                [left, cell.rect.y1 - VALUE_BASELINE_MM],
                style::TEXT_SMALL_MM,
                &lines.join("\n"),
                style::TITLE,
                Some(pick),
            ));
        }
    }
    out.extend(logo_primitives(layout.logo));
    if layout.symbol_fits() {
        out.extend(symbol_primitives(layout.symbol));
    }
    // Last, so the thick border covers the thin rules that end on it.
    out.push(outline(layout.rect, style::FRAME, None));
    out
}

/// The title and, on the line below it, the subtitle with a pick area of its
/// own that is there while the subtitle is empty too.
fn title_text(out: &mut Vec<Primitive>, cell: Rect, sheet_id: &str, sheet: &SheetDef) {
    let left = cell.x0 + INSET_MM;
    let width = cell.width() - 2.0 * INSET_MM;
    let block = &sheet.title_block;
    let title_lines = lines_below(cell, TITLE_BASELINE_MM, style::TEXT_LARGE_MM);
    let title = fit_lines(&block.title, style::TEXT_LARGE_MM, width, title_lines);
    let first = cell.y1 - TITLE_BASELINE_MM;
    if !title.is_empty() {
        out.push(text_line(
            [left, first],
            style::TEXT_LARGE_MM,
            &title.join("\n"),
            style::TITLE,
            Some(format!("t:{sheet_id}:title")),
        ));
    }
    let more_lines = title.len().saturating_sub(1) as f64;
    let last = first - more_lines * style::TEXT_LARGE_MM * text::LINE_ADVANCE;
    let baseline = last - SUBTITLE_STEP_MM;
    let pick = format!("t:{sheet_id}:subtitle");
    // The band between the title's descenders and the subtitle's own.
    let area = Rect {
        x0: cell.x0,
        y0: baseline - DESCENT * style::TEXT_SMALL_MM,
        x1: cell.x1,
        y1: baseline + style::TEXT_SMALL_MM,
    };
    if area.y0 < cell.y0 {
        return;
    }
    out.push(outline(area, style::HIT, Some(pick.clone())));
    let subtitle = fit_lines(&block.subtitle, style::TEXT_SMALL_MM, width, 1);
    if !subtitle.is_empty() {
        out.push(text_line(
            [left, baseline],
            style::TEXT_SMALL_MM,
            &subtitle.join("\n"),
            style::TITLE,
            Some(pick),
        ));
    }
}

/// How many lines of text fit in `cell` when the first baseline is `first`
/// below its top.
fn lines_below(cell: Rect, first: f64, height: f64) -> usize {
    let room = cell.height() - first - DESCENT * height;
    if room < 0.0 {
        0
    } else {
        (room / (height * text::LINE_ADVANCE)) as usize + 1
    }
}

/// A derived value, which a cut would turn into a wrong one: "1 / 12" without
/// its spaces if it must, else not at all.
fn whole_or_nothing(body: &str, height: f64, width: f64, max_lines: usize) -> Vec<String> {
    [body.to_string(), body.replace(' ', "")]
        .into_iter()
        .filter(|line| max_lines > 0 && text::width(line, height) <= width)
        .take(1)
        .collect()
}

/// `body` broken into at most `max_lines` lines no wider than `width`: at the
/// last space that fits, and what still does not fit is cut with "...". Where
/// not even that fits, the text is left out.
fn fit_lines(body: &str, height: f64, width: f64, max_lines: usize) -> Vec<String> {
    let fits = |line: &str| text::width(line, height) <= width;
    let one_line = body.replace('\n', " ");
    let mut rest = one_line.trim();
    let mut lines = Vec::new();
    while !rest.is_empty() && lines.len() < max_lines {
        if fits(rest) {
            lines.push(rest.to_string());
            break;
        }
        let split = rest
            .match_indices(' ')
            .map(|(at, _)| rest.split_at(at))
            .take_while(|(head, _)| fits(head.trim_end()))
            .last();
        match split {
            Some((head, tail)) if lines.len() + 1 < max_lines => {
                lines.push(head.trim_end().to_string());
                rest = tail.trim_start();
            }
            _ => {
                let cut = |end: usize| format!("{}...", rest[..end].trim_end());
                lines.extend(
                    rest.char_indices()
                        .map(|(end, _)| cut(end))
                        .take_while(|line| fits(line))
                        .last(),
                );
                break;
            }
        }
    }
    lines
}

/// The text a cell shows; scale and sheet number are derived.
fn value_of(field: &str, sheet: &SheetDef, sheet_number: usize, sheet_count: usize) -> String {
    let block = &sheet.title_block;
    match field {
        "number" => block.number.clone(),
        "revision" => block.revision.clone(),
        "material" => block.material.clone(),
        "tolerances" => block.tolerances.clone(),
        "surface_finish" => block.surface_finish.clone(),
        "drawn_by" => block.drawn_by.clone(),
        "checked_by" => block.checked_by.clone(),
        "approved_by" => block.approved_by.clone(),
        "scale" => scale_text(sheet.scale),
        "sheet" => format!("{sheet_number} / {sheet_count}"),
        _ => String::new(),
    }
}

/// The view box of `app/src/components/brand/osGlyphs.ts`, whose units the
/// outlines are in: x, y (down), width, height.
const MARK_BOX: [f64; 4] = [23.0, 58.0, 159.0, 85.0];

/// The OS mark with its slash cut out, as four closed outlines without holes: a
/// plain polygon fill draws it in every format. `brandFiles.test.ts` holds
/// them to the app's own mark.
fn mark_outlines() -> &'static [Vec<P2>] {
    static OUTLINES: OnceLock<Vec<Vec<P2>>> = OnceLock::new();
    OUTLINES.get_or_init(|| {
        serde_json::from_str(include_str!("os_mark.json")).expect("the mark's outlines parse")
    })
}

/// The mark centred in its cell at half the cell's height, so it keeps half of
/// its own height clear above and below.
fn logo_primitives(cell: Rect) -> Vec<Primitive> {
    let [box_x, box_y, box_width, box_height] = MARK_BOX;
    let scale = cell.height() * 0.5 / box_height;
    // Only a custom sheet narrower than the logo cell gets here.
    if box_width * scale > cell.width() {
        return Vec::new();
    }
    let centre = cell.centre();
    mark_outlines()
        .iter()
        .map(|outline| {
            let points: Vec<P2> = outline
                .iter()
                .map(|[x, y]| {
                    [
                        centre[0] + (x - box_x - box_width * 0.5) * scale,
                        centre[1] - (y - box_y - box_height * 0.5) * scale,
                    ]
                })
                .collect();
            polyline(&points, true, style::LOGO, style::layer(style::LOGO), None)
        })
        .collect()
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

fn outline(rect: Rect, style_id: u32, pick: Option<String>) -> Primitive {
    polyline(
        &[
            [rect.x0, rect.y0],
            [rect.x1, rect.y0],
            [rect.x1, rect.y1],
            [rect.x0, rect.y1],
        ],
        true,
        style_id,
        style::layer(style_id),
        pick,
    )
}

#[cfg(test)]
#[path = "title_block/tests.rs"]
mod tests;
