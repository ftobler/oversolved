//! Dimension values and centre marks over projected identity.
//!
//! Every value comes from the projection's own edge, vertex and face tables in
//! model space (3D), never from the projected picture: the view only decides
//! where a dimension is drawn and, for a principal view, that depth is
//! ignored. The drawn HLR pieces are never the authority: a length stays one
//! length even when the view splits it into a visible and a hidden piece. A
//! stored anchor is an opaque minted query (architecture R5); it is resolved
//! through the source's resolution table and then looked up by string
//! equality, never by proximity.
//!
//! Nothing here mutates the document. The render derive calls [`dimension`] for
//! each authored dimension and builds each authored centre mark through
//! [`anchor`] plus the draw helpers, and `doc-wasm` calls [`dimension`] again
//! for the MCP measure rows.

pub(crate) mod anchor;
mod draw;
mod infer;
mod label;
pub(crate) mod model;
mod snap;
pub(crate) mod thread;
mod tool;
mod value;

use export_2d::Primitive;

use crate::doc::features::{DimensionDef, LengthUnit, Standard};
use crate::layout::Placement;
use crate::projection::Projection;
use crate::resolutions::ResolutionStore;

pub use anchor::{AnchorGeometry, AnchorState, Line2};
pub(crate) use draw::{body_shown, centre_cross, centre_line};
pub use infer::{infer_kind, InferredKind};
pub use snap::{
    snap_text, SnapGeometry, SnapGeometryKind, SnapKind, SnapRequest, SnapResult, SNAP_GRID_MM,
};
pub use tool::{
    anchor_at, anchor_at_with_geometry, centre_mark_anchor_at, select_anchors, AnchorAt,
    AnchorPredicate, AnchorSource, AxisOrientation,
};
pub use value::{effective_space, view_space, DimensionValue, Label, Measurement};

pub(crate) use snap::dimension_geometry;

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
    /// A section view's cut plane offset along its view normal, in model
    /// units: the depth of every cut curve, which the projection alone does
    /// not carry. Absent for any other view.
    pub cut_depth: Option<f64>,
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
