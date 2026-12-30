//! Line classes, the stroke table, and the DXF layer names.
//!
//! A projection segment carries HLR class bits; this module turns them into the
//! style id the writers resolve. The table is the planning source: the same ids
//! reach SVG, PDF and DXF, so the DXF layer list is this table's layer names in
//! order.

use export_2d::style::{Fill, StyleDef, StyleTable};
use serde::Serialize;

use crate::doc::features::{LengthUnit, TangentEdges};

pub const VISIBLE: u32 = 0;
pub const HIDDEN: u32 = 1;
pub const THIN: u32 = 2;
pub const CENTER: u32 = 3;
pub const DIM: u32 = 4;
pub const TEXT: u32 = 5;
pub const HATCH: u32 = 6;
pub const FRAME: u32 = 7;
pub const TITLE: u32 = 8;
/// An invisible, pickable area (a title cell). It shares the `TITLE` layer and
/// paints nothing; the SVG writer gives it `pointer-events="all"` in
/// interactive mode.
pub const HIT: u32 = 9;
/// One piece of a centre mark or centre line, on the `CENTER` layer but solid:
/// the chain is drawn piece by piece, because a dash pattern counts from the
/// line's end and could gap exactly where the mark must meet the circle.
pub const CENTER_MARK: u32 = 10;
/// The projection symbol's centre lines, on the `CENTER` layer with a
/// dash-dot pattern scaled with the symbol.
pub const CENTER_SYMBOL: u32 = 11;
/// The title block's mark: ink without an outline, on the `TITLE` layer.
pub const LOGO: u32 = 12;

/// The unpainted stroke over a gapped centre mark, pickable like `HIT`. It has
/// the mark's `CENTER` layer, so a DXF layer filter keeps or drops both together.
pub const CENTER_HIT: u32 = 13;
/// The unpainted border of a local cut, pickable on its stroke only so the
/// area inside stays free for the part's own lines. The interactive SVG writes
/// its class without `pointer-events="all"`; export omits it like every
/// zero-width unfilled shape.
pub const CUT_HIT: u32 = 14;

/// The drawing-layer names, in table order. The sheet metal flat export names
/// its own layers (`OUTLINE`, `HOLES`, ...) and shares only the writer.
pub const LAYERS: [&str; 9] = [
    "VISIBLE", "HIDDEN", "THIN", "CENTER", "DIM", "TEXT", "HATCH", "FRAME", "TITLE",
];

/// The layer a style id writes on. The ids past the layer list share a layer;
/// every other id is its own layer index.
pub fn layer(id: u32) -> &'static str {
    match id {
        CENTER_MARK | CENTER_SYMBOL | CENTER_HIT => "CENTER",
        CUT_HIT => "THIN",
        HIT | LOGO => "TITLE",
        other => LAYERS[other as usize],
    }
}

/// The two view options that change a segment's line class: hidden lines on or
/// off, and what to do with tangent (smooth, Rg1) edges.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct LineOptions {
    pub hidden_lines: bool,
    pub tangent_edges: TangentEdges,
}

/// What a view draws with when neither it nor its base view stores a choice:
/// hidden lines off, tangent edges thin.
impl Default for LineOptions {
    fn default() -> Self {
        Self {
            hidden_lines: false,
            tangent_edges: TangentEdges::Thin,
        }
    }
}

// ─── Drafting constants ───

/// The only two line widths a drawing has: ISO 128-2 line group 0.5, whose thin
/// line is half its thick one.
pub const THICK_MM: f64 = 0.5;
pub const THIN_MM: f64 = 0.25;

// The only text sizes a drawing has, from the ISO 3098 series.
/// Title block captions, and nothing else.
pub const TEXT_CAPTION_MM: f64 = 1.8;
/// Tolerances and limits beside a dimension value, title block values.
pub const TEXT_SMALL_MM: f64 = 2.5;
/// Dimension values and notes.
pub const TEXT_NORMAL_MM: f64 = 3.5;
/// The drawing's title, section and detail letters, and view captions.
pub const TEXT_LARGE_MM: f64 = 5.0;

// ISO 129-1:2018 clause 5: an extension line runs 2 mm past its dimension line,
// with a 3 mm arrowhead.
/// The gap between a measured element and its extension line. The outline's own
/// width takes 0.25 mm of it, and 1 mm reads as attached.
pub const EXTENSION_GAP_MM: f64 = 2.0;
pub const EXTENSION_OVERSHOOT_MM: f64 = 2.0;
/// An arrowhead turned outside its extension line keeps this much dimension
/// line behind its base, so it has a tail to read as an arrow.
pub const OUTSIDE_ARROW_TAIL_MM: f64 = 1.0;
/// Between extension lines closer than two arrowheads plus this, the arrows
/// go outside: inside they would touch or overlap.
pub const INSIDE_ARROWS_CLEARANCE_MM: f64 = 1.0;
/// ISO 129-1 clause 8: a centre mark's arms run 2.5 mm past the circle.
pub const CENTRE_MARK_ARM_MM: f64 = 2.5;
/// ISO 129-1 clause 8: a centre line runs 2 mm past the outline.
pub const CENTRE_LINE_OVERSHOOT_MM: f64 = 2.0;
/// The dash through the centre runs this far to each side; a short mark may
/// cut it down to `CENTRE_DASH_MIN_MM`.
pub const CENTRE_DASH_MM: f64 = 3.0;
pub const CENTRE_DASH_MIN_MM: f64 = 1.0;
pub const CENTRE_GAP_MM: f64 = 1.0;
pub const CENTRE_DOT_MM: f64 = 1.0;
/// The shortest long dash. It is longer than either overshoot, so the last one
/// always crosses the circle or the outline.
pub const CENTRE_LONG_DASH_MIN_MM: f64 = 3.5;
/// About how often gap, dot, gap and long dash repeat along an arm.
pub const CENTRE_REPEAT_MM: f64 = 9.0;
/// Enough for an arm across the longest sheet. A shallow arc's centre can lie
/// far outside it; past this the long dashes stretch instead of multiplying.
pub const CENTRE_REPEATS_MAX: f64 = 150.0;
/// A note's leader runs into a line under the whole note, this far below the
/// last baseline so it clears the descenders.
pub const NOTE_UNDERLINE_GAP_MM: f64 = TEXT_NORMAL_MM * 0.3;
/// The dot a note's leader ends in when it points at a place, not at a line.
pub const NOTE_DOT_DIAMETER_MM: f64 = 1.0;

/// An arrowhead's length along its line and half its width across it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ArrowHead {
    pub length_mm: f64,
    pub half_width_mm: f64,
}

/// ISO 129-1 draws a 3 mm arrowhead at a 15 degree half angle.
pub fn arrow_head() -> ArrowHead {
    ArrowHead {
        length_mm: 3.0,
        half_width_mm: 3.0 * 15.0_f64.to_radians().tan(),
    }
}

/// The decimals a dimension value carries when the author stated none: none
/// for a value that is whole in the drawing's unit (ISO 129-1), else two in
/// millimetres and three in inches, so an inch dimension keeps its
/// thousandth. `value` is in the drawing's own unit, the same number the text
/// prints.
pub fn default_decimals(unit: LengthUnit, value: f64) -> u8 {
    if (value - value.round()).abs() <= 1e-9 {
        return 0;
    }
    match unit {
        LengthUnit::Mm => 2,
        LengthUnit::Inch => 3,
    }
}

/// The style a segment class resolves to, or `None` when the class is dropped.
///
/// Class bits: 1 visible, 2 sharp, 4 smooth (Rg1), 8 sewn (RgN), 16 outline.
/// An outline or sewn silhouette piece draws as VISIBLE when visible and HIDDEN
/// (when hidden lines are on) otherwise, ahead of the smooth bit: HLR can mark a
/// silhouette that coincides with a seam or a tangent join as smooth, and that
/// piece is a real outline, not a tangent edge. When HLR leaves the outline bit
/// off a visible tangent piece whose face meets the viewer edge-on along it, the
/// producer (`projectViews.ts`, `edgeOnSilhouette`) adds the bit, so an edge-on
/// face proves an outline even then. The smooth bit therefore
/// governs only a pure tangent piece, whose treatment is the view's tangent-edge
/// option; a hidden tangent is always dropped. A hidden sharp edge is HIDDEN
/// when hidden lines are on.
///
/// Bit 32 is a break line, the border of a local cut where it runs across
/// material. It is no line of the part, so it is thin whatever the view's
/// options say, and a piece behind the part is not drawn at all.
pub fn segment_style(class: u8, options: LineOptions) -> Option<u32> {
    let visible = class & 0x01 != 0;
    if is_break(class) {
        return visible.then_some(THIN);
    }
    if class & (0x08 | 0x10) != 0 {
        if visible {
            return Some(VISIBLE);
        }
        return if options.hidden_lines {
            Some(HIDDEN)
        } else {
            None
        };
    }
    if is_tangent_edge(class) {
        if !visible {
            return None;
        }
        return match options.tangent_edges {
            TangentEdges::Hidden => None,
            TangentEdges::Thin => Some(THIN),
            TangentEdges::Visible => Some(VISIBLE),
        };
    }
    if visible {
        return Some(VISIBLE);
    }
    if class & 0x02 != 0 && options.hidden_lines {
        Some(HIDDEN)
    } else {
        None
    }
}

/// Whether a piece is the border of a local cut rather than a line of the part.
pub fn is_break(class: u8) -> bool {
    class & 0x20 != 0
}

/// Whether a piece is a pure tangent edge: smooth with neither the outline nor
/// the sewn silhouette bit. Its drawing belongs to the view's tangent-edge
/// option, so a drop under `Hidden` is deliberate rather than a lost line.
pub fn is_tangent_edge(class: u8) -> bool {
    class & 0x04 != 0 && class & (0x08 | 0x10) == 0
}

/// The line table every drawing uses. Visible edges and the sheet frame draw
/// thick, every other line thin; the frame is deliberately not the wider ISO
/// 5457 border, so a sheet carries two widths only. Hidden lines dash 3/0.75.
pub fn table() -> StyleTable {
    StyleTable::new([
        StyleDef::new(VISIBLE, THICK_MM, "VISIBLE"),
        StyleDef::new(HIDDEN, THIN_MM, "HIDDEN").with_dash([3.0, 0.75]),
        StyleDef::new(THIN, THIN_MM, "THIN"),
        StyleDef::new(CENTER, THIN_MM, "CENTER").with_dash([12.0, 2.0, 2.0, 2.0]),
        // The DIM layer's only closed shapes are its arrowheads and a note
        // leader's dot, so its fill is their ink; open lines and text ignore it.
        StyleDef::new(DIM, THIN_MM, "DIM").with_fill(Fill::Ink),
        StyleDef::new(TEXT, THIN_MM, "TEXT"),
        StyleDef::new(HATCH, THIN_MM, "HATCH"),
        StyleDef::new(FRAME, THICK_MM, "FRAME"),
        StyleDef::new(TITLE, THIN_MM, "TITLE"),
        StyleDef::new(HIT, 0.0, "TITLE").with_fill(Fill::None),
        StyleDef::new(CENTER_MARK, THIN_MM, "CENTER"),
        // The 12 mm ISO long-dash is longer than either of the symbol's lines
        // (5.9 mm and 11.8 mm), so the symbol gets its own dash-dot pattern at
        // its own scale, which leaves gaps and inks both overshoot ends. The
        // named linetype keeps DXF from falling back to the full-size CENTER
        // linetype on the shared layer.
        StyleDef::new(CENTER_SYMBOL, THIN_MM, "CENTER")
            .with_dash([2.5, 0.42, 0.42, 0.42])
            .with_linetype("CENTER_SYMBOL"),
        StyleDef::new(LOGO, 0.0, "TITLE").with_fill(Fill::Ink),
        StyleDef::new(CENTER_HIT, 0.0, "CENTER").with_fill(Fill::None),
        StyleDef::new(CUT_HIT, 0.0, "THIN")
            .with_fill(Fill::None)
            .with_pointer_all(false),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(hidden_lines: bool, tangent_edges: TangentEdges) -> LineOptions {
        LineOptions {
            hidden_lines,
            tangent_edges,
        }
    }

    #[test]
    fn the_stated_class_and_option_rows_map_as_tabled() {
        let show = options(true, TangentEdges::Hidden);
        let hide = options(false, TangentEdges::Hidden);
        let thin = options(true, TangentEdges::Thin);
        let tangent = options(true, TangentEdges::Visible);
        let cases = [
            (0, show, None),
            (1, show, Some(VISIBLE)),
            (2, show, Some(HIDDEN)),
            (3, show, Some(VISIBLE)),
            (4, show, None),
            (4, tangent, None),
            (5, tangent, Some(VISIBLE)),
            (5, thin, Some(THIN)),
            (6, show, None),
            (8, show, Some(HIDDEN)),
            (9, show, Some(VISIBLE)),
            (10, show, Some(HIDDEN)),
            (11, show, Some(VISIBLE)),
            (16, show, Some(HIDDEN)),
            (17, show, Some(VISIBLE)),
            (2, hide, None),
            (10, hide, None),
            (16, hide, None),
            (18, hide, None),
        ];
        for (class, option, expected) in cases {
            assert_eq!(
                segment_style(class, option),
                expected,
                "class {class:#x} under {option:?}"
            );
        }
    }

    #[test]
    fn text_sizes_are_the_iso_series() {
        assert_eq!(
            [
                TEXT_CAPTION_MM,
                TEXT_SMALL_MM,
                TEXT_NORMAL_MM,
                TEXT_LARGE_MM
            ],
            [1.8, 2.5, 3.5, 5.0]
        );
    }

    #[test]
    fn every_line_draws_in_one_of_two_weights() {
        let table = table();
        for def in table.defs() {
            let expected = match def.id {
                VISIBLE | FRAME => 0.5,
                HIT | LOGO | CENTER_HIT | CUT_HIT => 0.0,
                _ => 0.25,
            };
            assert_eq!(def.width_mm, expected, "style {}", def.id);
        }
    }

    #[test]
    fn the_hidden_line_dash_is_pinned() {
        let table = table();
        assert_eq!(
            table.get(HIDDEN).expect("hidden").dash,
            Some(vec![3.0, 0.75])
        );
    }

    #[test]
    fn default_decimals_drop_on_a_whole_value_and_follow_the_unit() {
        for (unit, value, decimals) in [
            (LengthUnit::Mm, 25.0, 0),
            (LengthUnit::Mm, 25.4, 2),
            (LengthUnit::Inch, 0.125, 3),
            (LengthUnit::Inch, 1.0, 0),
        ] {
            assert_eq!(default_decimals(unit, value), decimals, "{value} {unit:?}");
        }
    }

    #[test]
    fn dim_arrowheads_are_ink_and_hit_cells_are_unfilled() {
        let table = table();
        assert_eq!(table.get(DIM).expect("the DIM style").fill, Fill::Ink);
        assert_eq!(table.get(HIT).expect("the HIT style").fill, Fill::None);
        let cut = table.get(CUT_HIT).expect("the cut border hit style");
        assert_eq!(cut.fill, Fill::None);
        assert!(
            !cut.pointer_all,
            "the border takes the pointer on its stroke only"
        );
        assert_eq!(layer(CUT_HIT), "THIN");
    }

    #[test]
    fn a_centre_mark_piece_is_solid_on_the_centre_layer() {
        let table = table();
        let mark = table.get(CENTER_MARK).expect("a centre mark style");
        assert_eq!(mark.layer, "CENTER");
        assert!(mark.dash.is_none(), "the pieces make the gaps");
        assert!(table.get(CENTER).expect("the section line").dash.is_some());
        assert_eq!(layer(CENTER_MARK), "CENTER");
    }

    #[test]
    fn the_symbol_centre_style_is_scaled_on_the_centre_layer() {
        let table = table();
        let symbol = table.get(CENTER_SYMBOL).expect("the symbol centre style");
        assert_eq!(symbol.layer, "CENTER");
        assert_eq!(layer(CENTER_SYMBOL), "CENTER");
        assert_eq!(symbol.dash, Some(vec![2.5, 0.42, 0.42, 0.42]));
        assert_eq!(symbol.linetype.as_deref(), Some("CENTER_SYMBOL"));
        assert_ne!(
            symbol.dash,
            table.get(CENTER).expect("the full-size centre line").dash
        );
    }

    #[test]
    fn the_table_is_the_dxf_layer_list() {
        let table = table();
        assert_eq!(table.layers(), LAYERS);
        for (index, name) in LAYERS.iter().enumerate() {
            assert_eq!(table.get(index as u32).expect(name).layer, *name);
        }
    }

    #[test]
    fn the_tangent_options_level_is_what_changes_a_smooth_edge() {
        assert_eq!(
            segment_style(5, options(true, TangentEdges::Hidden)),
            None,
            "a hidden tangent edge is dropped"
        );
        assert_eq!(
            segment_style(5, options(true, TangentEdges::Thin)),
            Some(THIN)
        );
        assert_eq!(
            segment_style(5, options(true, TangentEdges::Visible)),
            Some(VISIBLE)
        );
        assert_eq!(segment_style(4, options(true, TangentEdges::Visible)), None);
    }

    #[test]
    fn an_outline_or_sewn_silhouette_beats_the_smooth_bit() {
        let all_tangent = [
            TangentEdges::Hidden,
            TangentEdges::Thin,
            TangentEdges::Visible,
        ];
        for tangent_edges in all_tangent {
            for hidden_lines in [true, false] {
                let shown = options(hidden_lines, tangent_edges);
                for class in [0x15, 0x0d] {
                    // 1|4|16 visible outline and 1|4|8 visible sewn seam.
                    assert_eq!(
                        segment_style(class, shown),
                        Some(VISIBLE),
                        "class {class:#x} under {shown:?}"
                    );
                }
            }
            let hidden = options(true, tangent_edges);
            assert_eq!(
                segment_style(0x14, hidden),
                Some(HIDDEN),
                "4|16 hidden outline with the smooth bit"
            );
            assert_eq!(
                segment_style(0x0c, hidden),
                Some(HIDDEN),
                "4|8 hidden sewn seam with the smooth bit"
            );
            let no_hidden = options(false, tangent_edges);
            assert_eq!(segment_style(0x14, no_hidden), None);
            assert_eq!(segment_style(0x0c, no_hidden), None);
        }
    }

    #[test]
    fn a_tangent_join_relabelled_as_outline_draws_under_hidden_tangents() {
        // The producer adds the outline bit to a visible tangent join whose face
        // meets the viewer edge-on (a rounded lip's wall seen from above). The
        // relabelled class 1|4|16 draws VISIBLE and is no longer a tangent edge,
        // while the same piece without the bit stays a deliberate drop.
        let hidden = options(true, TangentEdges::Hidden);
        assert_eq!(segment_style(0x05, hidden), None);
        assert!(is_tangent_edge(0x05));
        assert_eq!(segment_style(0x15, hidden), Some(VISIBLE));
        assert!(!is_tangent_edge(0x15));
    }
}
