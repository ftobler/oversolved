//! Dimension values and centre marks over projected identity.
//!
//! Every value comes from the projection's own edge, vertex and face tables,
//! projected through the view frame with pure math. The drawn HLR pieces are
//! never the authority: a length stays one length even when the view splits it
//! into a visible and a hidden piece. A stored anchor is an opaque minted query
//! (architecture R5); it is resolved through the source's resolution table and
//! then looked up by string equality, never by proximity.
//!
//! Nothing here mutates the document. The render derive calls [`dimension`] for
//! each authored dimension and [`centre_marks`] for a view's derived marks, and
//! `doc-wasm` calls [`dimension`] again for the MCP measure rows.

pub(crate) mod anchor;
mod draw;
pub(crate) mod thread;
mod tool;
mod value;

use export_2d::Primitive;

use crate::doc::features::{DimensionDef, LengthUnit, Standard};
use crate::layout::Placement;
use crate::projection::Projection;
use crate::resolutions::ResolutionStore;

pub use anchor::{AnchorGeometry, AnchorState, Line2};
pub use tool::{
    anchor_at, anchor_at_with_geometry, select_anchors, AnchorPredicate, AnchorSource,
    AxisOrientation,
};
pub use value::{DimensionValue, Label, Measurement};

/// One dimension's three-valued render state. It is the same vocabulary the
/// resolution states use: a pending dimension is grey, never a failure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DimensionStatus {
    Ok,
    Pending,
    Error,
}

impl DimensionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Pending => "pending",
            Self::Error => "error",
        }
    }
}

/// Everything one dimension's derive reads. The labels are the human names the
/// status messages use, already resolved by the caller.
pub struct DimensionContext<'a> {
    pub id: &'a str,
    pub def: &'a DimensionDef,
    pub projection: Option<&'a Projection>,
    pub generation: Option<&'a str>,
    pub source_doc_id: &'a str,
    pub resolutions: &'a ResolutionStore,
    pub placement: &'a Placement,
    pub standard: Standard,
    pub unit: LengthUnit,
    pub dimension_label: String,
    pub view_label: String,
}

/// One dimension's derived answer: its primitives, its value, and the state
/// the status card shows.
pub struct DimensionOut {
    pub primitives: Vec<Primitive>,
    pub status: DimensionStatus,
    pub message: Option<String>,
    pub value: Option<f64>,
    pub text: Option<String>,
    /// The text pieces, kept so a test and a future tolerance card can read
    /// them without re-measuring.
    pub label: Option<Label>,
}

/// Derive one dimension: resolve its anchors, measure, and draw.
pub fn dimension(context: &DimensionContext<'_>) -> DimensionOut {
    let value = value::measure(context);
    let primitives = if value.status == DimensionStatus::Ok {
        draw::dimension(context, &value)
    } else {
        draw::placeholder(context)
    };
    DimensionOut {
        primitives,
        status: value.status,
        message: value.message.clone(),
        value: value.value,
        text: value.text.clone(),
        label: value.label,
    }
}

/// The centre marks and centre lines a view derives from its projection. A
/// mark is a cross on every circular edge seen face-on; a line runs along
/// every cylindrical or conical face seen side-on. Both are derived, so the
/// document stores only whether the view draws them.
pub fn centre_marks(
    placement: &Placement,
    projection: Option<&Projection>,
    marks: bool,
    lines: bool,
) -> Vec<Primitive> {
    let Some(projection) = projection else {
        return Vec::new();
    };
    draw::centre_marks(placement, projection, marks, lines)
}
