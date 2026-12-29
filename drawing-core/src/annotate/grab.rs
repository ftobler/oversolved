//! What a drag in the editor can take hold of on an annotation: the box around
//! its words, and the points that re-pick what it is attached to. All of it is
//! on the sheet, in millimetres, and none of it is ever printed.

use export_2d::text;
use serde::Serialize;

use crate::doc::features::{Anchor, AnchorRole, CutPoint, DimKind, DimensionDef, SectionEdgeRole};
use crate::style;

use super::label::DESCENDER;

/// Two sides nearer to each other than this are one spot to the pointer.
const SAME_SPOT_MM: f64 = 1e-6;

/// The characters that reach below the baseline.
const DESCENDING: &str = "gjpqyQ()[]{}|,;_$§¶µμÇçýÿþ‚„";

/// The room a line needs below its baseline: some when a character of it
/// descends, none for plain numbers. A box adds the same above the capitals,
/// so they stand in its middle and the outline looks even around them.
pub(super) fn descender_room(line: &str, height: f64) -> f64 {
    if line.contains(|character| DESCENDING.contains(character)) {
        height * DESCENDER
    } else {
        0.0
    }
}

/// The rectangle around an annotation's words, turned by `angle` about its
/// centre. It is centred on their capitals.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct TextBox {
    pub centre: [f64; 2],
    /// Along the reading direction, then across it.
    pub size: [f64; 2],
    pub angle: f64,
}

impl TextBox {
    /// Level text whose first baseline starts at `at`.
    pub(crate) fn level(at: [f64; 2], body: &str, height: f64) -> Self {
        let below = body.matches('\n').count() as f64 * height * text::LINE_ADVANCE;
        let last = body.rsplit('\n').next().unwrap_or_default();
        let room = descender_room(last, height);
        let (bottom, top) = (at[1] - below - room, at[1] + height + room);
        let width = text::width(body, height);
        Self {
            centre: [at[0] + width * 0.5, (bottom + top) * 0.5],
            size: [width, top - bottom],
            angle: 0.0,
        }
    }
}

/// What dragging a point changes: the anchor stored as `a` or `b`, or the tip
/// of a note's leader.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrabSlot {
    A,
    B,
    Tip,
}

/// One point of an annotation that can be dragged to another element.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct GrabPoint {
    pub at: [f64; 2],
    pub slot: GrabSlot,
    /// Only on the length of a single line, which is stored as one anchor: the
    /// end that stays, which the other slot has to take when this one moves.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keeps: Option<Anchor>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct GrabShapes {
    pub text: TextBox,
    pub points: Vec<GrabPoint>,
}

/// Where the drawn dimension meets one side: where its extension line leaves
/// the element, if it has one, and the tip of its arrow.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct DrawnSide {
    pub leaves: Option<[f64; 2]>,
    pub tip: [f64; 2],
}

impl DrawnSide {
    pub(super) fn at_arrow(tip: [f64; 2]) -> Self {
        Self { leaves: None, tip }
    }
}

/// Whether a drawn dimension has sides to drag. Only the length of a single
/// element may not: just an edge and a cut edge have roles for their ends, so
/// the end of an outline or a thread line cannot be stored and stay in place.
pub(super) fn has_sides(def: &DimensionDef) -> bool {
    def.b.is_some()
        || matches!(def.kind, DimKind::Radius | DimKind::Diameter)
        || matches!(def.a.role, AnchorRole::Whole | AnchorRole::SectionEdge(_))
        || def.a.role.names_point()
}

/// The points of a dimension drawn with `sides`, in the order its measurement
/// names them. `swapped` says that order starts with the stored `b`.
pub(super) fn dimension_points(
    def: &DimensionDef,
    swapped: bool,
    sides: &[DrawnSide],
) -> Vec<GrabPoint> {
    if !has_sides(def) {
        return Vec::new();
    }
    let point = |at, slot, keeps| GrabPoint { at, slot, keeps };
    let (first, second) = match sides {
        [] => return Vec::new(),
        [only] => return vec![point(only.tip, GrabSlot::A, None)],
        [first, second, ..] => (first, second),
    };
    let mut at = [first, second].map(|side| side.leaves.unwrap_or(side.tip));
    // Both legs of an angle can leave from its vertex. Their arrows are apart.
    if (at[0][0] - at[1][0]).hypot(at[0][1] - at[1][1]) <= SAME_SPOT_MM {
        at = [first.tip, second.tip];
    }
    if def.b.is_some() {
        let slots = if swapped {
            [GrabSlot::B, GrabSlot::A]
        } else {
            [GrabSlot::A, GrabSlot::B]
        };
        return vec![point(at[0], slots[0], None), point(at[1], slots[1], None)];
    }
    if matches!(def.kind, DimKind::Radius | DimKind::Diameter) {
        // Both sides are on the one circle.
        return at.map(|at| point(at, GrabSlot::A, None)).to_vec();
    }
    let end = |role, cut_point| {
        let role = match def.a.role {
            AnchorRole::SectionEdge(cut) => AnchorRole::SectionEdge(SectionEdgeRole {
                at: Some(cut_point),
                ..cut
            }),
            _ => role,
        };
        Some(Anchor {
            role,
            ..def.a.clone()
        })
    };
    vec![
        point(at[0], GrabSlot::A, end(AnchorRole::End, CutPoint::End)),
        point(at[1], GrabSlot::B, end(AnchorRole::Start, CutPoint::Start)),
    ]
}

/// The box around a note's or a text's words.
pub(crate) fn note_box(at: [f64; 2], body: &str) -> TextBox {
    TextBox::level(at, body, style::TEXT_NORMAL_MM)
}
