//! The read-only facts a drawing reducer or validator may consult.
//!
//! A drawing context is the paper size table in millimetres, by named size and
//! orientation. It holds nothing per session: sheet geometry is a property of
//! the standard, not of an open document, so a reducer stays a pure function of
//! the document, its payload and this table.

use crate::doc::features::{Orientation, SheetSize};

/// Paper size in millimetres, portrait (short edge first), by named size.
///
/// ISO 216 A-series and ASME Y14.1 ANSI sizes. Custom sizes carry their own
/// millimetre pair and do not consult the table.
pub const SHEET_SIZES_MM: &[(SheetSize, [f64; 2])] = &[
    (SheetSize::A0, [841.0, 1189.0]),
    (SheetSize::A1, [594.0, 841.0]),
    (SheetSize::A2, [420.0, 594.0]),
    (SheetSize::A3, [297.0, 420.0]),
    (SheetSize::A4, [210.0, 297.0]),
    (SheetSize::AnsiA, [215.9, 279.4]),
    (SheetSize::AnsiB, [279.4, 431.8]),
    (SheetSize::AnsiC, [431.8, 558.8]),
    (SheetSize::AnsiD, [558.8, 863.6]),
    (SheetSize::AnsiE, [863.6, 1117.6]),
];

#[derive(Clone, Debug, PartialEq)]
pub struct DrawingContext {
    /// Portrait dimensions for each named size the standard knows.
    sizes: Vec<(SheetSize, [f64; 2])>,
}

impl DrawingContext {
    /// The ISO and ANSI table the drawing standards use.
    pub fn standard() -> Self {
        Self {
            sizes: SHEET_SIZES_MM.to_vec(),
        }
    }

    pub fn sizes(&self) -> &[(SheetSize, [f64; 2])] {
        &self.sizes
    }

    /// Portrait paper size in millimetres, or None when the name is not in the
    /// table. A custom size answers from its own pair.
    pub fn size_mm(&self, size: &SheetSize) -> Option<[f64; 2]> {
        match size {
            SheetSize::Custom { width, height } => Some([*width, *height]),
            named => self
                .sizes
                .iter()
                .find(|(entry, _)| entry == named)
                .map(|(_, mm)| *mm),
        }
    }

    /// Paper size in millimetres in the drawn orientation: landscape swaps the
    /// portrait pair.
    pub fn paper_mm(&self, size: &SheetSize, orientation: Orientation) -> Option<[f64; 2]> {
        let [width, height] = self.size_mm(size)?;
        Some(match orientation {
            Orientation::Portrait => [width, height],
            Orientation::Landscape => [height, width],
        })
    }
}

impl Default for DrawingContext {
    fn default() -> Self {
        Self::standard()
    }
}

#[cfg(test)]
impl DrawingContext {
    /// A deliberately restricted table, so the validator's unknown-size branch
    /// has a reachable case instead of being dead code.
    pub(crate) fn with_sizes(sizes: Vec<(SheetSize, [f64; 2])>) -> Self {
        Self { sizes }
    }
}
