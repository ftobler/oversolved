//! The style table every writer resolves a primitive's style id through.
//!
//! A primitive carries only a numeric style id plus its layer and pick id, so
//! the same primitive list can be written by SVG, PDF and DXF with the same
//! stroke weights and dash patterns. The table is supplied by the caller:
//! drawings build the ISO or ANSI table in `drawing-core::style`, while the
//! sheet metal flat states its own.

/// One resolved style: stroke width in millimetres, an optional dash pattern in
/// millimetres, the layer name and an optional fill colour for closed shapes.
#[derive(Clone, Debug, PartialEq)]
pub struct StyleDef {
    pub id: u32,
    pub width_mm: f64,
    /// Dash lengths alternate ink and gap, starting and ending with ink.
    pub dash: Option<Vec<f64>>,
    pub layer: String,
    pub fill: Option<String>,
}

impl StyleDef {
    pub fn new(id: u32, width_mm: f64, layer: impl Into<String>) -> StyleDef {
        StyleDef {
            id,
            width_mm,
            dash: None,
            layer: layer.into(),
            fill: None,
        }
    }

    pub fn with_dash(mut self, dash: impl IntoIterator<Item = f64>) -> StyleDef {
        self.dash = Some(dash.into_iter().collect());
        self
    }

    pub fn with_fill(mut self, fill: impl Into<String>) -> StyleDef {
        self.fill = Some(fill.into());
        self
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
