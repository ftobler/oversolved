//! Surface marks: cosmetic declarations on picked faces. A thread is the first
//! mark type; a knurl joins the same tagged union without changing the feature.

use serde::{Deserialize, Serialize};

use crate::shared::{NumberOrExpr, Ref};

/// A thread's two numbers and, only when the numbers do not say it, its name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ThreadSpec {
    /// The major diameter in millimetres (the M number), whatever the document
    /// unit is.
    pub nominal: f64,
    /// The pitch in millimetres per turn.
    pub pitch: f64,
    /// A non-M thread's name, such as `1/4-20 UNC` or `G 1/4`. Absent for an M
    /// thread, whose text is derived from the two numbers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
}

/// The knurl pattern the tool makes: axial ridges, one diagonal hand, or the
/// two crossing hands of a diamond knurl.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum KnurlPattern {
    Straight,
    DiagonalLeft,
    DiagonalRight,
    Diamond,
}

/// A knurl's pattern, pitch and, only when the pattern and pitch do not say
/// it, its name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct KnurlSpec {
    pub pattern: KnurlPattern,
    /// The pitch in millimetres, the ridge spacing a knurl tool is named by.
    pub pitch: f64,
    /// A knurl's own name, replacing the DIN 82 text. Absent for a standard
    /// knurl whose text is derived from its pattern and pitch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
}

/// What a surface mark declares, tagged so a second mark type needs no format
/// change.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MarkSpec {
    Thread(ThreadSpec),
    Knurl(KnurlSpec),
}

/// A cosmetic mark on one or more cylinder faces. It never changes geometry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SurfaceMarkFeatureDef {
    /// The cylinder faces the mark declares.
    pub faces: Vec<Ref>,
    /// Mark the whole face and follow it as later features reshape it. Absent
    /// means true; false counts `length` from one end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub full_length: Option<bool>,
    /// The run length from one end of the face when not full length.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub length: Option<NumberOrExpr>,
    /// Count the length from the other end of the face.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub reverse: Option<bool>,
    /// The mark itself, a thread or a knurl.
    pub mark: MarkSpec,
}
