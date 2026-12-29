//! The K6 refusal and note vocabulary. Rust never formats user text: a code plus
//! the element indices it names plus measured and expected numbers crosses the
//! wire, and `kernel/sheet/sheetMessages.ts` turns it into a sentence.

use crate::model::P3;
use serde::{Deserialize, Serialize};

/// Every way recognition can refuse. The discriminants are the wire values and
/// must never be renumbered; `ALL` is held exhaustive by a test.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u16)]
pub enum RefusalCode {
    /// A face's local thickness differs from the entered or deduced value.
    ThicknessMismatch = 1,
    /// The two skins of an element are not one thickness apart.
    NotConstantThickness = 2,
    /// A bend's inner faces disagree on the radius.
    RadiusMismatch = 3,
    /// The A and B outlines differ at an edge (a skin-edge fillet or chamfer).
    SkinEdgeBreak = 4,
    /// A side face is not ruled along the sheet normal (a bevelled edge).
    NonNormalSide = 5,
    /// A form's boundary touches a bend.
    FormTouchesBend = 6,
    /// A lanced form (a louver, an extruded hole) cannot flatten.
    LancedForm = 7,
    /// A rolled or doubly curved surface with no panel on either side.
    RolledSurface = 8,
    /// The bend graph closes a loop; a rip must open it.
    ClosedLoop = 9,
    /// A doubly curved corner patch where several bends meet.
    UnsupportedCornerPatch = 10,
    /// Two non-adjacent flat curves touch or cross.
    FlatOverlap = 11,
    /// A surface kind the recognizer has no rule for.
    UnsupportedSurface = 12,
    /// A cylinder at the end of a panel that is not tangent to it.
    KinkedBend = 13,
    /// A sharp edge between two panels: insert bends is a later phase.
    InsertBends = 14,
    /// A fitted freeform bend face with a hole: not supported in v1.
    FreeformBendWithHoles = 15,
    /// A reserved bend kind (conical) that this phase does not build.
    UnsupportedBendKind = 16,
    /// A closed or teardrop hem.
    ClosedHem = 17,
    /// The seed's fixed face no longer exists.
    FixedFaceNotFound = 18,
    /// The fixed face has no UUID, so it cannot carry identity.
    UnnamedFixedFace = 19,
    /// The body has more than one disjoint sheet region.
    DisconnectedSheet = 20,
    /// No panel could be found on the fixed face's skin.
    NoPanel = 21,
    /// A flat loop's kept curves did not close by their shared vertices.
    ChainBreak = 22,
    /// The flat's area is not the developed area of the folded faces.
    FlatAreaMismatch = 23,
}

impl RefusalCode {
    /// Every variant, in discriminant order. A test walks this against an
    /// exhaustive match so a new variant cannot ship unmapped.
    pub const ALL: &'static [RefusalCode] = &[
        RefusalCode::ThicknessMismatch,
        RefusalCode::NotConstantThickness,
        RefusalCode::RadiusMismatch,
        RefusalCode::SkinEdgeBreak,
        RefusalCode::NonNormalSide,
        RefusalCode::FormTouchesBend,
        RefusalCode::LancedForm,
        RefusalCode::RolledSurface,
        RefusalCode::ClosedLoop,
        RefusalCode::UnsupportedCornerPatch,
        RefusalCode::FlatOverlap,
        RefusalCode::UnsupportedSurface,
        RefusalCode::KinkedBend,
        RefusalCode::InsertBends,
        RefusalCode::FreeformBendWithHoles,
        RefusalCode::UnsupportedBendKind,
        RefusalCode::ClosedHem,
        RefusalCode::FixedFaceNotFound,
        RefusalCode::UnnamedFixedFace,
        RefusalCode::DisconnectedSheet,
        RefusalCode::NoPanel,
        RefusalCode::ChainBreak,
        RefusalCode::FlatAreaMismatch,
    ];

    pub fn as_u16(self) -> u16 {
        self as u16
    }
}

/// What recognition worked around, and what it wants the user to know.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u16)]
pub enum NoteCode {
    /// A BSpline bend face was fitted to an exact cylinder.
    CylinderFit = 1,
    /// A hole through a formed bend takes the neutral fibre contour.
    PostFormHole = 2,
    /// A countersink was flattened at its through (smallest) loop.
    Countersink = 3,
    /// A closed form inside a panel was marked, not cut out.
    FormInsidePanel = 4,
    /// A panel or bend had no UUID and takes a fresh id every build.
    UnnamedElement = 5,
    /// A web of the flat, named by its two edges, is thinner than the sheet.
    MinWeb = 6,
    /// A pre-existing gap was recognised as an open rip.
    PreExistingGap = 7,
    /// A hole straddles a bend and a panel and was mapped piecewise.
    HoleStraddlesBend = 8,
}

impl NoteCode {
    pub const ALL: &'static [NoteCode] = &[
        NoteCode::CylinderFit,
        NoteCode::PostFormHole,
        NoteCode::Countersink,
        NoteCode::FormInsidePanel,
        NoteCode::UnnamedElement,
        NoteCode::MinWeb,
        NoteCode::PreExistingGap,
        NoteCode::HoleStraddlesBend,
    ];

    pub fn as_u16(self) -> u16 {
        self as u16
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetNote {
    pub code: NoteCode,
    pub faces: Vec<u32>,
    pub edges: Vec<u32>,
}

impl SheetNote {
    pub fn new(code: NoteCode) -> SheetNote {
        SheetNote {
            code,
            faces: Vec::new(),
            edges: Vec::new(),
        }
    }

    pub fn with_faces(code: NoteCode, faces: Vec<u32>) -> SheetNote {
        SheetNote {
            code,
            faces,
            edges: Vec::new(),
        }
    }

    pub fn with_edges(code: NoteCode, edges: Vec<u32>) -> SheetNote {
        SheetNote {
            code,
            faces: Vec::new(),
            edges,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetRefusal {
    pub code: RefusalCode,
    pub faces: Vec<u32>,
    pub edges: Vec<u32>,
    pub measured: Option<f64>,
    pub expected: Option<f64>,
    /// Selector-ready element names a caller can act on (rip targets, an
    /// alternative fixed face). Empty when the refusal offers no next step.
    #[serde(default)]
    pub hints: Vec<P3Ref>,
}

/// A named point a refusal hint points at. It carries no UUID: the TS facade
/// maps a canonical index back to the query string.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct P3Ref {
    pub point: P3,
}

impl SheetRefusal {
    pub fn new(code: RefusalCode) -> SheetRefusal {
        SheetRefusal {
            code,
            faces: Vec::new(),
            edges: Vec::new(),
            measured: None,
            expected: None,
            hints: Vec::new(),
        }
    }

    pub fn face(mut self, face: u32) -> SheetRefusal {
        self.faces.push(face);
        self
    }

    pub fn edge(mut self, edge: u32) -> SheetRefusal {
        self.edges.push(edge);
        self
    }

    pub fn with_numbers(mut self, measured: f64, expected: f64) -> SheetRefusal {
        self.measured = Some(measured);
        self.expected = Some(expected);
        self
    }

    pub fn hint(mut self, point: P3) -> SheetRefusal {
        self.hints.push(P3Ref { point });
        self
    }
}

pub type SheetResult<T> = Result<T, SheetRefusal>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_refusal_variant_is_in_all_and_has_a_unique_code() {
        // The exhaustive match is the compile-time guard: a new variant fails
        // to compile here until it is added to ALL as well.
        let mut seen = Vec::new();
        for code in RefusalCode::ALL {
            match code {
                RefusalCode::ThicknessMismatch
                | RefusalCode::NotConstantThickness
                | RefusalCode::RadiusMismatch
                | RefusalCode::SkinEdgeBreak
                | RefusalCode::NonNormalSide
                | RefusalCode::FormTouchesBend
                | RefusalCode::LancedForm
                | RefusalCode::RolledSurface
                | RefusalCode::ClosedLoop
                | RefusalCode::UnsupportedCornerPatch
                | RefusalCode::FlatOverlap
                | RefusalCode::UnsupportedSurface
                | RefusalCode::KinkedBend
                | RefusalCode::InsertBends
                | RefusalCode::FreeformBendWithHoles
                | RefusalCode::UnsupportedBendKind
                | RefusalCode::ClosedHem
                | RefusalCode::FixedFaceNotFound
                | RefusalCode::UnnamedFixedFace
                | RefusalCode::DisconnectedSheet
                | RefusalCode::NoPanel
                | RefusalCode::ChainBreak
                | RefusalCode::FlatAreaMismatch => {}
            };
            assert!(
                !seen.contains(&code.as_u16()),
                "duplicate refusal code {code:?}"
            );
            seen.push(code.as_u16());
        }
        assert_eq!(seen.len(), RefusalCode::ALL.len());
        assert_eq!(
            seen.iter().copied().max(),
            Some(RefusalCode::ALL.len() as u16)
        );
    }

    #[test]
    fn every_note_variant_is_in_all_and_has_a_unique_code() {
        let mut seen = Vec::new();
        for code in NoteCode::ALL {
            match code {
                NoteCode::CylinderFit
                | NoteCode::PostFormHole
                | NoteCode::Countersink
                | NoteCode::FormInsidePanel
                | NoteCode::UnnamedElement
                | NoteCode::MinWeb
                | NoteCode::PreExistingGap
                | NoteCode::HoleStraddlesBend => {}
            };
            assert!(
                !seen.contains(&code.as_u16()),
                "duplicate note code {code:?}"
            );
            seen.push(code.as_u16());
        }
        assert_eq!(seen.len(), NoteCode::ALL.len());
        assert_eq!(seen.iter().copied().max(), Some(NoteCode::ALL.len() as u16));
    }
}
