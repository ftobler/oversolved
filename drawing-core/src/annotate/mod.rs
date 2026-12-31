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
pub(crate) mod cut_edge;
mod draw;
mod extension;
mod grab;
mod infer;
pub(crate) mod knurl;
mod label;
mod leader;
pub(crate) mod model;
mod outline;
mod snap;
pub(crate) mod thread;
mod thread_anchor;
mod tool;
mod value;

use export_2d::style::Colour;
use export_2d::Primitive;

use crate::doc::features::{DimensionDef, LastDimension, LengthUnit};
use crate::layout::Placement;
use crate::projection::{Projection, Vec3};
use crate::resolutions::ResolutionStore;

pub use anchor::{AnchorGeometry, AnchorState, Line2};
pub(crate) use draw::{arrow_points, body_shown, centre_mark, face_axis};
pub(crate) use grab::note_box;
pub use grab::{GrabPoint, GrabShapes, GrabSlot, TextBox};
pub use infer::{infer_kind, InferredKind};
pub(crate) use leader::leader_tip;
pub use leader::{leader_anchor_at, LeaderAt};
pub(crate) use outline::piece_extreme;
pub use snap::{
    snap_text, SnapGeometry, SnapGeometryKind, SnapKind, SnapRequest, SnapResult, SNAP_GRID_MM,
};
pub use tool::{
    anchor_at, anchor_at_with_geometry, centre_mark_anchor_at, marked_anchor, select_anchors,
    AnchorAt, AnchorPredicate, AnchorSource, AxisOrientation,
};
pub use value::{effective_space, view_space, DimensionValue, Label, Measurement};

pub(crate) use snap::dimension_geometry;
pub(crate) use tool::outline_extreme;
pub(crate) use value::{lost_message, INSERT_AGAIN};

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
    pub unit: LengthUnit,
    pub dimension_label: String,
    pub view_label: String,
    /// What the dimension last measured, for drawing it while it cannot be
    /// measured. A snap reads no lost dimension, so it passes none.
    pub last: Option<&'a LastDimension>,
}

/// One dimension's derived answer: its primitives, its value, and the state
/// the status card shows.
pub struct DimensionOut {
    pub primitives: Vec<Primitive>,
    /// What a drag can take hold of; absent when nothing is drawn.
    pub grab: Option<GrabShapes>,
    pub status: DimensionStatus,
    pub message: Option<String>,
    /// An error no edit of the dimension can mend: its reference is gone.
    pub lost: bool,
    pub value: Option<f64>,
    pub text: Option<String>,
    /// The text pieces, so the report can name the main text without its
    /// tolerance and nothing has to measure again.
    pub label: Option<Label>,
    /// The state to draw from once this dimension can no longer be measured;
    /// present only when it was measured now.
    pub measured: Option<LastDimension>,
    /// The rays that hold an angle's wedge as it is measured now.
    pub rays: Option<[Vec3; 2]>,
}

/// Print a failed annotation in red, so a reader sees it is not current.
pub(crate) fn mark_lost(primitives: &mut [Primitive]) {
    for primitive in primitives {
        primitive.style_mut().colour = Some(Colour::RED);
    }
}

/// Derive one dimension: resolve its anchors, measure, and draw. One that
/// cannot be measured is drawn as it last measured, but reports no value: the
/// old number must never pass for a current one.
pub fn dimension(context: &DimensionContext<'_>) -> DimensionOut {
    let value = value::measure(context);
    let (drawn, swapped) = match (&value.label, &value.measurement, context.last) {
        (Some(label), Some(measurement), _) => (
            draw::dimension(context, label, measurement, value.elements),
            value.swapped,
        ),
        (_, _, Some(last)) => {
            let (label, measurement) = value::recall(context, last);
            // Lost, or pending until its projection and references are back:
            // the last state stores points, not the elements they lie on, so
            // the extension lines keep their gap to the points only.
            let drawn = draw::dimension(context, &label, &measurement, Default::default());
            (drawn, last.swapped)
        }
        _ => (draw::placeholder(context), false),
    };
    let mut primitives = drawn.primitives;
    if value.status == DimensionStatus::Error {
        mark_lost(&mut primitives);
    }
    DimensionOut {
        primitives,
        grab: drawn.text.map(|text| GrabShapes {
            text,
            points: grab::dimension_points(context.def, swapped, &drawn.sides),
        }),
        measured: value::remember(context, &value),
        rays: value.rays,
        lost: value.lost,
        status: value.status,
        message: value.message.clone(),
        value: value.value,
        text: value.text.clone(),
        label: value.label,
    }
}
