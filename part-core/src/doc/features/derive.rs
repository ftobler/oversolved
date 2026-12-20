//! The derive part payload: a live reference to another part document whose
//! solids are copied into the host at solve time.

use serde::{Deserialize, Serialize};

use crate::kinds::{DeriveOperation, InstanceOrientation};
use crate::shared::{NumberOrExpr, Ref};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DerivePartDef {
    /// The source part document id, a live workspace reference.
    pub source: Ref,
    /// Target picks, or absent/empty for one copy at the host origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub targets: Option<Vec<Ref>>,
    /// Whether a copy turns onto its target normal; absent means normal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub orientation: Option<InstanceOrientation>,
    /// Degrees about the target normal; absent means 0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rotation: Option<NumberOrExpr>,
    /// Whether the target normal is reversed; absent means false.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub flip: Option<bool>,
    /// What the copies do in the host; absent means new.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub operation: Option<DeriveOperation>,
    /// The host part a boolean operation merges into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub target_body: Option<Ref>,
}
