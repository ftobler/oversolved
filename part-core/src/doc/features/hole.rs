//! The hole payload and its cosmetic thread metadata.

use serde::{Deserialize, Serialize};

use crate::kinds::{HoleDepthMode, HoleDirection, HoleStyle, HoleTip};
use crate::shared::{NumberOrExpr, Ref, RefOrList};

/// The thread table metadata, copied at pick time so a later table edit cannot
/// silently re-describe an old document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ThreadSpec {
    /// The table entry's designation, such as `M6x1`.
    pub designation: String,
    pub nominal: f64,
    pub pitch: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct HoleFeatureDef {
    /// The location refs: sketch points, vertices or whole sketches. A legacy
    /// single string loads as a one-item list.
    pub sketch: RefOrList,
    pub diameter: NumberOrExpr,
    pub depth_mode: HoleDepthMode,
    /// Required for a blind hole; a through-all hole stores no depth.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub depth: Option<NumberOrExpr>,
    /// `normal` is the sketch plane's own normal; a face sketch's normal points
    /// out of its face, so a hole on a face usually wants reverse. An absent
    /// direction keeps meaning normal for saved documents; a new hole seeds
    /// reverse.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direction: Option<HoleDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub target: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub style: Option<HoleStyle>,
    /// The counterbore or countersink's wide diameter at the mouth.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub cb_diameter: Option<NumberOrExpr>,
    /// The counterbore step's depth from the mouth.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub cb_depth: Option<NumberOrExpr>,
    /// The countersink's included angle in degrees; absent means 90.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub cs_angle: Option<NumberOrExpr>,
    /// A blind hole's bottom; absent means flat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub tip: Option<HoleTip>,
    /// The drill point's included angle in degrees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub tip_angle: Option<NumberOrExpr>,
    /// A cosmetic thread: metadata plus the tapped bores the solve reports.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub thread: Option<ThreadSpec>,
    /// How deep the thread is tapped, in document length units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub thread_depth: Option<NumberOrExpr>,
}
