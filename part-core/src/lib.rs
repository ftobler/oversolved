//! The part and assembly document schema and load gate.
//!
//! This crate is a mirror plus the gate: it owns the wire types of the part and
//! assembly documents, their generated TypeScript view, their JSON Schemas, and
//! `load` (the migration rungs over `serde_json::Value` plus the field
//! validation every stored document crosses). It has no session and no reducer;
//! those arrive in later phases. The generic engine stays in `doc-core`, and this
//! crate only calls its stable-JSON hash.
//!
//! Licence rule: like `doc-core`, this crate takes no OCC dependency and needs
//! none. Every field is plain document data.

pub mod assembly;
#[cfg(test)]
mod catalog;
pub mod doc;
pub mod hash;
pub mod kinds;
pub mod load;
pub mod mutations;
#[cfg(test)]
mod schema;
pub mod session;
pub mod shared;

#[cfg(test)]
mod types;

pub use assembly::{
    AssemblyDoc, AssemblyFeature, MateAnchorDescriptor, MateFeature, MateFeatureDef, MateOffset,
    MateOffsetVec, MateRef, PartInstance, Transform3D,
};
pub use doc::features::{KnurlPattern, KnurlSpec, PartFeature, ThreadSpec};
pub use doc::view::{CurvatureKind, ViewBlock};
pub use doc::{
    Axis3, FeatureBase, PartConstraint, PartDoc, PartEntityDef, PartFinish, PartStyleEntry,
    PlaneDef,
};
pub use hash::{assembly_authored_hash, authored_hash};
pub use kinds::LengthUnit;
pub use load::{
    load, read_assembly, DocKind, LoadRefusal, Loaded, CURRENT_DOC_VERSION, MAX_ARRAY_CELLS,
    MAX_ARRAY_COUNT, MAX_EXPRESSION_LENGTH, MAX_FEATURES, MAX_FEATURE_LIST, MAX_FIT_POINTS,
    MAX_INITIAL_PARAMS,
};
pub use session::PartDocument;
pub use shared::{NumberOrExpr, Ref, RefOrList, SkipEntry, TrueLiteral};

/// Deserialise a part document and return the stable JSON of the typed value.
///
/// A field the mirror cannot read is a named error carrying the offending path,
/// which is what the parity gate reports.
pub fn round_trip_json(json: &str) -> Result<String, String> {
    let doc: PartDoc = serde_json::from_str(json).map_err(|error| format!("part: {error}"))?;
    let value = serde_json::to_value(&doc).map_err(|error| format!("part: {error}"))?;
    Ok(doc_core::hash::stable_json(&value))
}

/// Deserialise an assembly document and return the stable JSON of the typed
/// value.
pub fn assembly_round_trip_json(json: &str) -> Result<String, String> {
    let doc: AssemblyDoc =
        serde_json::from_str(json).map_err(|error| format!("assembly: {error}"))?;
    let value = serde_json::to_value(&doc).map_err(|error| format!("assembly: {error}"))?;
    Ok(doc_core::hash::stable_json(&value))
}

/// The canonical content hash of a part document text.
pub fn doc_hash_json(json: &str) -> Result<String, String> {
    let doc: PartDoc = serde_json::from_str(json).map_err(|error| format!("part: {error}"))?;
    Ok(doc_core::hash::doc_hash_of(&doc))
}

/// The canonical content hash of an assembly document text.
pub fn assembly_doc_hash_json(json: &str) -> Result<String, String> {
    let doc: AssemblyDoc =
        serde_json::from_str(json).map_err(|error| format!("assembly: {error}"))?;
    Ok(doc_core::hash::doc_hash_of(&doc))
}

/// The authored hash of a part document text.
pub fn authored_hash_json(json: &str) -> Result<String, String> {
    let doc: PartDoc = serde_json::from_str(json).map_err(|error| format!("part: {error}"))?;
    Ok(hash::authored_hash(&doc))
}

/// The authored hash of an assembly document text.
pub fn assembly_authored_hash_json(json: &str) -> Result<String, String> {
    let doc: AssemblyDoc =
        serde_json::from_str(json).map_err(|error| format!("assembly: {error}"))?;
    Ok(hash::assembly_authored_hash(&doc))
}
