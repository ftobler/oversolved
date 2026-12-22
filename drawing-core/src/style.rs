//! Line classes, the ISO and ANSI stroke tables, and the DXF layer names.
//!
//! A projection segment carries HLR class bits; this module turns them into the
//! style id the writers resolve. The table is the planning source: the same ids
//! reach SVG, PDF and DXF, so the DXF layer list is this table's layer names in
//! order.

use export_2d::style::{Fill, StyleDef, StyleTable};

use crate::doc::features::{LengthUnit, Standard, TangentEdges};

pub const VISIBLE: u32 = 0;
pub const HIDDEN: u32 = 1;
pub const THIN: u32 = 2;
pub const CENTER: u32 = 3;
pub const DIM: u32 = 4;
pub const TEXT: u32 = 5;
pub const HATCH: u32 = 6;
pub const FRAME: u32 = 7;
pub const TITLE: u32 = 8;
/// An invisible, pickable area (a title cell, a note's leader tip). It shares the `TITLE` layer and paints
/// nothing; the SVG writer gives it `pointer-events="all"` in interactive mode.
pub const HIT: u32 = 9;
/// A centre mark's cross, on the `CENTER` layer but solid: a dashed cross is
/// gapped exactly where the mark must meet the circle.
pub const CENTER_MARK: u32 = 10;
/// The projection symbol's centre lines, on the `CENTER` layer with a
/// dash-dot pattern scaled to fit the 14 mm and 28 mm lines inside the title
/// cell.
pub const CENTER_SYMBOL: u32 = 11;

/// The drawing-layer names, in table order. The sheet metal flat export names
/// its own layers (`OUTLINE`, `HOLES`, ...) and shares only the writer.
pub const LAYERS: [&str; 9] = [
    "VISIBLE", "HIDDEN", "THIN", "CENTER", "DIM", "TEXT", "HATCH", "FRAME", "TITLE",
];

/// The layer a style id writes on. `CENTER_MARK` and `CENTER_SYMBOL` share
/// `CENTER`; every other id is its own layer index.
pub fn layer(id: u32) -> &'static str {
    match id {
        CENTER_MARK | CENTER_SYMBOL => "CENTER",
        other => LAYERS[other as usize],
    }
}

/// The two view options that change a segment's line class: hidden lines on or
/// off, and what to do with tangent (smooth, Rg1) edges.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineOptions {
    pub hidden_lines: bool,
    pub tangent_edges: TangentEdges,
}

impl Default for LineOptions {
    fn default() -> Self {
        Self {
            hidden_lines: true,
            tangent_edges: TangentEdges::Hidden,
        }
    }
}

// ─── Drafting constants ───

// ISO 129-1:2018 clause 5 draws an extension line 1 mm clear of the object and
// 2 mm past its dimension line; clause 5.3 sets the text height to 3.5 mm and
// the arrowhead to 3 mm. ASME Y14.2-2014 sets the same extension gap and
// overshoot, and an arrowhead 3 mm long with a 1:3 width-to-length ratio.
pub const EXTENSION_GAP_MM: f64 = 1.0;
pub const EXTENSION_OVERSHOOT_MM: f64 = 2.0;
/// An arrowhead turned outside its extension line keeps this much dimension
/// line behind its base, so it has a tail to read as an arrow.
pub const OUTSIDE_ARROW_TAIL_MM: f64 = 1.0;
/// Between extension lines closer than two arrowheads plus this, the arrows
/// go outside: inside they would touch or overlap.
pub const INSIDE_ARROWS_CLEARANCE_MM: f64 = 1.0;
pub const DIM_TEXT_HEIGHT_MM: f64 = 3.5;
/// Every note draws at this one height; a note stores none of its own.
pub const NOTE_TEXT_HEIGHT_MM: f64 = 3.5;
/// ISO 129-1 clause 5.3 writes a tolerance and its stacked deviations at 0.7 of
/// the dimension text height.
pub const TOLERANCE_TEXT_SCALE: f64 = 0.7;
/// ISO 129-1 clause 8: a centre mark's arms run 2.5 mm past the circle.
pub const CENTRE_MARK_ARM_MM: f64 = 2.5;
/// ISO 129-1 clause 8: a centre line runs 2 mm past the outline.
pub const CENTRE_LINE_OVERSHOOT_MM: f64 = 2.0;
/// ASME Y14.2: a radial dimension's leader meets its text through a short
/// horizontal landing.
pub const LEADER_LANDING_MM: f64 = 3.0;
/// A note's leader runs into a line under the whole note, this far below the
/// last baseline so it clears the descenders.
pub const NOTE_UNDERLINE_GAP_MM: f64 = NOTE_TEXT_HEIGHT_MM * 0.3;
/// The unpainted disc around a note's leader tip that a drag can grab.
pub const NOTE_TIP_HIT_RADIUS_MM: f64 = 1.0;

/// A dimension arrowhead's half width, from the standards' length and angle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ArrowHead {
    pub length_mm: f64,
    pub half_width_mm: f64,
}

/// ISO 129-1 draws a 3 mm arrowhead at a 15 degree half angle; ASME Y14.2
/// keeps the 3 mm length and sets a 1:3 width ratio (a 9.46 degree half angle).
pub fn arrow_head(standard: Standard) -> ArrowHead {
    match standard {
        Standard::Iso => ArrowHead {
            length_mm: 3.0,
            half_width_mm: 3.0 * 15.0_f64.to_radians().tan(),
        },
        Standard::Ansi => ArrowHead {
            length_mm: 3.0,
            half_width_mm: 3.0 / 6.0,
        },
    }
}

/// The decimals a dimension value carries when the author stated none.
///
/// ISO 129-1 writes a value that is whole in the drawing's unit with no
/// decimals and any other value with two. ASME Y14.5-2018 states two decimals
/// for millimetres and three for inches, so an ANSI drawing does not lose the
/// thousandth an inch dimension needs. `value` is in the drawing's own unit,
/// the same number the text prints.
pub fn default_decimals(standard: Standard, unit: LengthUnit, value: f64) -> u8 {
    match (standard, unit) {
        (Standard::Iso, _) => {
            if (value - value.round()).abs() <= 1e-9 {
                0
            } else {
                2
            }
        }
        (Standard::Ansi, LengthUnit::Inch) => 3,
        (Standard::Ansi, LengthUnit::Mm) => 2,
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
pub fn segment_style(class: u8, options: LineOptions) -> Option<u32> {
    let visible = class & 0x01 != 0;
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

/// Whether a piece is a pure tangent edge: smooth with neither the outline nor
/// the sewn silhouette bit. Its drawing belongs to the view's tangent-edge
/// option, so a drop under `Hidden` is deliberate rather than a lost line.
pub fn is_tangent_edge(class: u8) -> bool {
    class & 0x04 != 0 && class & (0x08 | 0x10) == 0
}

/// The line table for a standard.
pub fn table(standard: Standard) -> StyleTable {
    match standard {
        Standard::Iso => iso_table(),
        Standard::Ansi => ansi_table(),
    }
}

/// ISO 128-2 group 0.5: visible 0.5, hidden 0.25 dashed 3/0.75, tangent,
/// centre, dimension and hatch 0.25. The frame is the ISO 5457 0.7 border; the
/// title block rules are 0.35.
fn iso_table() -> StyleTable {
    StyleTable::new([
        StyleDef::new(VISIBLE, 0.5, "VISIBLE"),
        StyleDef::new(HIDDEN, 0.25, "HIDDEN").with_dash([3.0, 0.75]),
        StyleDef::new(THIN, 0.25, "THIN"),
        StyleDef::new(CENTER, 0.25, "CENTER").with_dash([12.0, 2.0, 2.0, 2.0]),
        // The DIM layer's only closed shapes are its arrowheads, so its fill is
        // the ink the heads are filled with; open lines and text ignore it.
        StyleDef::new(DIM, 0.25, "DIM").with_fill(Fill::Ink),
        StyleDef::new(TEXT, 0.25, "TEXT"),
        StyleDef::new(HATCH, 0.25, "HATCH"),
        StyleDef::new(FRAME, 0.7, "FRAME"),
        StyleDef::new(TITLE, 0.35, "TITLE"),
        StyleDef::new(HIT, 0.0, "TITLE").with_fill(Fill::None),
        StyleDef::new(CENTER_MARK, 0.25, "CENTER"),
        // The 12 mm ISO long-dash is longer than half the 14 mm vertical
        // symbol line, so the symbol gets its own shorter dash-dot pattern
        // (6, 1, 1, 1), which leaves gaps and inks both overshoot ends on the
        // 14 mm and 28 mm lines. The named linetype keeps DXF from falling
        // back to the full-size CENTER linetype on the shared layer.
        StyleDef::new(CENTER_SYMBOL, 0.25, "CENTER")
            .with_dash([6.0, 1.0, 1.0, 1.0])
            .with_linetype("CENTER_SYMBOL"),
    ])
}

/// The ANSI pair is 0.6 / 0.3. A dashed 3/1 hidden line and a 19/3/3/3 centre
/// line are the common ASME Y14.2 patterns.
fn ansi_table() -> StyleTable {
    StyleTable::new([
        StyleDef::new(VISIBLE, 0.6, "VISIBLE"),
        StyleDef::new(HIDDEN, 0.3, "HIDDEN").with_dash([3.0, 1.0]),
        StyleDef::new(THIN, 0.3, "THIN"),
        StyleDef::new(CENTER, 0.3, "CENTER").with_dash([19.0, 3.0, 3.0, 3.0]),
        StyleDef::new(DIM, 0.3, "DIM").with_fill(Fill::Ink),
        StyleDef::new(TEXT, 0.3, "TEXT"),
        StyleDef::new(HATCH, 0.3, "HATCH"),
        StyleDef::new(FRAME, 0.6, "FRAME"),
        StyleDef::new(TITLE, 0.3, "TITLE"),
        StyleDef::new(HIT, 0.0, "TITLE").with_fill(Fill::None),
        StyleDef::new(CENTER_MARK, 0.3, "CENTER"),
        // Same short symbol pattern as ISO: the ANSI 19 mm long-dash is longer
        // than the whole 14 mm vertical symbol line.
        StyleDef::new(CENTER_SYMBOL, 0.3, "CENTER")
            .with_dash([6.0, 1.0, 1.0, 1.0])
            .with_linetype("CENTER_SYMBOL"),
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
    fn iso_and_ansi_use_their_own_weight_pairs() {
        let iso = table(Standard::Iso);
        assert_eq!(iso.get(VISIBLE).expect("visible").width_mm, 0.5);
        assert_eq!(iso.get(HIDDEN).expect("hidden").width_mm, 0.25);
        assert_eq!(iso.get(HIDDEN).expect("hidden").dash, Some(vec![3.0, 0.75]));
        let ansi = table(Standard::Ansi);
        assert_eq!(ansi.get(VISIBLE).expect("visible").width_mm, 0.6);
        assert_eq!(ansi.get(HIDDEN).expect("hidden").width_mm, 0.3);
        assert_eq!(ansi.get(HIDDEN).expect("hidden").dash, Some(vec![3.0, 1.0]));
    }

    #[test]
    fn dim_arrowheads_are_ink_and_hit_cells_are_unfilled() {
        for standard in [Standard::Iso, Standard::Ansi] {
            let table = table(standard);
            assert_eq!(table.get(DIM).expect("the DIM style").fill, Fill::Ink);
            assert_eq!(table.get(HIT).expect("the HIT style").fill, Fill::None);
        }
    }

    #[test]
    fn a_centre_mark_is_solid_on_the_centre_layer() {
        for standard in [Standard::Iso, Standard::Ansi] {
            let table = table(standard);
            let mark = table.get(CENTER_MARK).expect("a centre mark style");
            assert_eq!(mark.layer, "CENTER");
            assert!(mark.dash.is_none(), "a cross is never gapped");
            assert!(table.get(CENTER).expect("the centre line").dash.is_some());
            assert_eq!(layer(CENTER_MARK), "CENTER");
        }
    }

    #[test]
    fn the_symbol_centre_style_is_scaled_on_the_centre_layer() {
        for standard in [Standard::Iso, Standard::Ansi] {
            let table = table(standard);
            let symbol = table.get(CENTER_SYMBOL).expect("the symbol centre style");
            assert_eq!(symbol.layer, "CENTER");
            assert_eq!(layer(CENTER_SYMBOL), "CENTER");
            assert_eq!(symbol.dash, Some(vec![6.0, 1.0, 1.0, 1.0]));
            assert_eq!(symbol.linetype.as_deref(), Some("CENTER_SYMBOL"));
            assert_ne!(
                symbol.dash,
                table.get(CENTER).expect("the full-size centre line").dash
            );
        }
    }

    #[test]
    fn the_table_is_the_dxf_layer_list() {
        for standard in [Standard::Iso, Standard::Ansi] {
            let table = table(standard);
            let names = table.layers();
            assert_eq!(names, LAYERS, "{standard:?}");
            for (index, name) in LAYERS.iter().enumerate() {
                assert_eq!(table.get(index as u32).expect(name).layer, *name);
            }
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
        let default = options(true, TangentEdges::Hidden);
        assert_eq!(segment_style(0x05, default), None);
        assert!(is_tangent_edge(0x05));
        assert_eq!(segment_style(0x15, default), Some(VISIBLE));
        assert!(!is_tangent_edge(0x15));
    }
}
