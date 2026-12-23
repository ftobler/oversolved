//! The sheet: paper, frame, and the title block standing in its corner.

use export_2d::{Primitive, Style, P2};

use crate::context::DrawingContext;
use crate::doc::features::{DrawingFeature, ProjectionAngle, Ratio, SheetDef};
use crate::style;
use crate::title_block::{self, TitleBlockLayout};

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

/// Distance from every paper edge to the frame line, on every sheet size. The
/// user chose an even frame over the ISO 5457 filing margin (2026-12-18).
pub const FRAME_MARGIN_MM: f64 = 10.0;

/// Every fixed piece of a sheet, in sheet millimetres with +y up.
#[derive(Clone, Debug, PartialEq)]
pub struct SheetLayout {
    pub paper_mm: [f64; 2],
    pub frame: Rect,
    pub title_block: TitleBlockLayout,
}

/// Lay a sheet out: paper, border and title block.
pub fn layout(paper_mm: [f64; 2], angle: ProjectionAngle) -> SheetLayout {
    let frame = Rect {
        x0: FRAME_MARGIN_MM,
        y0: FRAME_MARGIN_MM,
        x1: paper_mm[0] - FRAME_MARGIN_MM,
        y1: paper_mm[1] - FRAME_MARGIN_MM,
    };
    SheetLayout {
        paper_mm,
        frame,
        title_block: title_block::layout(frame, angle),
    }
}

/// Every primitive for one sheet: the border and the title block.
/// `sheet_number` is 1-based.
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
    out.extend(title_block::primitives(
        &layout.title_block,
        sheet_id,
        sheet,
        sheet_number,
        sheet_count,
    ));
    out
}

pub(crate) fn scale_text(ratio: Ratio) -> String {
    format!("{}:{}", ratio.0, ratio.1)
}

pub(crate) fn line(points: [P2; 2], style_id: u32, pick: Option<String>) -> Primitive {
    Primitive::Line {
        a: points[0],
        b: points[1],
        style: Style::new(style_id, style::layer(style_id)).with_pick(pick),
    }
}

pub(crate) fn polyline(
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

pub(crate) fn text_line(
    at: P2,
    height: f64,
    text: &str,
    style_id: u32,
    pick: Option<String>,
) -> Primitive {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{Orientation, SheetSize, TitleBlock};

    fn sheet(size: SheetSize, orientation: Orientation, scale: Ratio) -> SheetDef {
        SheetDef {
            size,
            orientation,
            scale,
            title_block: TitleBlock::default(),
        }
    }

    #[test]
    fn every_sheet_size_has_a_10_mm_frame() {
        let custom = SheetSize::Custom {
            width: 300.0,
            height: 400.0,
        };
        for size in [SheetSize::A0, SheetSize::A4, SheetSize::AnsiB, custom] {
            let def = sheet(size, Orientation::Portrait, Ratio::ONE_TO_ONE);
            let paper = paper_of(&def, &DrawingContext::standard()).expect("a known size");
            assert_eq!(
                layout(paper, ProjectionAngle::FirstAngle).frame,
                Rect {
                    x0: 10.0,
                    y0: 10.0,
                    x1: paper[0] - 10.0,
                    y1: paper[1] - 10.0
                },
                "{:?}",
                def.size
            );
        }
    }

    #[test]
    fn an_a3_frame_is_a_420_by_297_page_with_even_margins() {
        let paper = [420.0, 297.0];
        let layout = layout(paper, ProjectionAngle::FirstAngle);
        assert_eq!(
            layout.frame,
            Rect {
                x0: 10.0,
                y0: 10.0,
                x1: 410.0,
                y1: 287.0
            }
        );
    }

    #[test]
    fn primitives_have_no_marks_between_the_paper_edge_and_the_frame() {
        let paper = [420.0, 297.0];
        let layout = layout(paper, ProjectionAngle::FirstAngle);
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
        assert_eq!(outside, 0, "no centring ticks outside the frame");
    }
}
