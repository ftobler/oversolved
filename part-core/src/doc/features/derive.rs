//! The derive part payload: a live reference to another part document whose
//! solids are copied once into the host at its origin.

use serde::{Deserialize, Serialize};

use crate::shared::Ref;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DerivePartDef {
    /// The source part document id, a live workspace reference.
    pub source: Ref,
}
