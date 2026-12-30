//! The style table every writer resolves a primitive's style id through.
//!
//! A primitive carries only a numeric style id plus its layer and pick id, so
//! the same primitive list can be written by SVG, PDF and DXF with the same
//! stroke weights and dash patterns. The table is supplied by the caller:
//! drawings build theirs in `drawing-core::style`, while the sheet metal flat
//! states its own.

/// The ink colour every export writer paints on paper.
pub const EXPORT_INK: &str = "#000000";

/// A colour one primitive is printed in instead of the ink. DXF names its
/// colours by index and the other two writers by value, so it carries both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Colour {
    /// `#rrggbb`, for SVG and PDF.
    pub hex: &'static str,
    /// The AutoCAD colour index, DXF code 62.
    pub aci: u8,
}

impl Colour {
    /// Dark enough to read as a line on white paper.
    pub const RED: Colour = Colour {
        hex: "#d00000",
        aci: 1,
    };
}

/// What a style fills its closed shapes with. `Ink` is the drawing's line
/// colour: export writers paint it black, while the interactive SVG writer
/// leaves it to the canvas theme through `currentColor`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fill {
    None,
    Ink,
    Colour(String),
}

impl Fill {
    pub fn is_filled(&self) -> bool {
        !matches!(self, Fill::None)
    }

    /// The colour an export writer paints, or `None` for an unfilled shape.
    pub fn colour(&self) -> Option<&str> {
        match self {
            Fill::None => None,
            Fill::Ink => Some(EXPORT_INK),
            Fill::Colour(colour) => Some(colour),
        }
    }
}

/// One resolved style: stroke width in millimetres, an optional dash pattern in
/// millimetres, the layer name and the fill for closed shapes.
#[derive(Clone, Debug, PartialEq)]
pub struct StyleDef {
    pub id: u32,
    pub width_mm: f64,
    /// Dash lengths alternate ink and gap, starting and ending with ink.
    pub dash: Option<Vec<f64>>,
    /// An explicit DXF linetype name when this style shares a layer with a
    /// different dash pattern; absent means the layer's usual name.
    pub linetype: Option<String>,
    pub layer: String,
    pub fill: Fill,
    /// Whether a zero-width unfilled shape takes the pointer across its whole
    /// interior (`pointer-events="all"` in interactive SVG). Off keeps the
    /// stroke as the only target, as a title cell's area needs on, while a
    /// local cut's border needs it off.
    pub pointer_all: bool,
}

impl StyleDef {
    pub fn new(id: u32, width_mm: f64, layer: impl Into<String>) -> StyleDef {
        StyleDef {
            id,
            width_mm,
            dash: None,
            linetype: None,
            layer: layer.into(),
            fill: Fill::None,
            pointer_all: true,
        }
    }

    pub fn with_dash(mut self, dash: impl IntoIterator<Item = f64>) -> StyleDef {
        self.dash = Some(dash.into_iter().collect());
        self
    }

    pub fn with_linetype(mut self, linetype: impl Into<String>) -> StyleDef {
        self.linetype = Some(linetype.into());
        self
    }

    pub fn with_fill(mut self, fill: Fill) -> StyleDef {
        self.fill = fill;
        self
    }

    pub fn with_pointer_all(mut self, pointer_all: bool) -> StyleDef {
        self.pointer_all = pointer_all;
        self
    }

    /// ISO 128: a continuous line has a round cap, a dashed line a butt cap, so
    /// a hidden line still ends where it is drawn and the dash pattern keeps
    /// its lengths. The SVG and PDF writers both read this, so the screen, the
    /// SVG export and the PDF cannot drift apart; both write every join round.
    pub fn round_cap(&self) -> bool {
        self.dash.is_none()
    }
}

/// A style id to definition table, in declaration order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StyleTable {
    defs: Vec<StyleDef>,
}

impl StyleTable {
    pub fn new(defs: impl IntoIterator<Item = StyleDef>) -> StyleTable {
        StyleTable {
            defs: defs.into_iter().collect(),
        }
    }

    pub fn get(&self, id: u32) -> Option<&StyleDef> {
        self.defs.iter().find(|def| def.id == id)
    }

    /// The definition for `id`, or a hairline on the primitive's own layer when
    /// the caller supplied no entry. A missing entry is never an export failure:
    /// a drawing sheet must still print when a new style id outruns the table.
    pub fn resolve(&self, id: u32, layer: &str) -> StyleDef {
        self.get(id)
            .cloned()
            .unwrap_or_else(|| StyleDef::new(id, 0.25, layer))
    }

    pub fn defs(&self) -> &[StyleDef] {
        &self.defs
    }

    /// The layer names in table order, without duplicates. A style can share a
    /// layer (the invisible title-block hit area uses `TITLE`).
    pub fn layers(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for def in &self.defs {
            if !out.contains(&def.layer) {
                out.push(def.layer.clone());
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_continuous_line_has_a_round_cap_and_a_dashed_line_a_butt_cap() {
        assert!(StyleDef::new(1, 0.5, "VISIBLE").round_cap());
        assert!(!StyleDef::new(2, 0.35, "HIDDEN")
            .with_dash([3.0, 1.5, 3.0])
            .round_cap());
    }
}
