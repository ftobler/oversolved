//! The part-schema parity helpers.
//!
//! Phase 1 has no part session: these calls only prove the Rust mirror reads
//! every document the TypeScript loader produces, round-trips it to the same
//! stable JSON, and computes the same two hashes. The part editor never loads
//! this package yet, so the helpers stay free functions with no engine object.

pub fn round_trip(json: &str) -> Result<String, String> {
    part_core::round_trip_json(json)
}

pub fn doc_hash(json: &str) -> Result<String, String> {
    part_core::doc_hash_json(json)
}

pub fn authored_hash(json: &str) -> Result<String, String> {
    part_core::authored_hash_json(json)
}

pub fn assembly_round_trip(json: &str) -> Result<String, String> {
    part_core::assembly_round_trip_json(json)
}

pub fn assembly_doc_hash(json: &str) -> Result<String, String> {
    part_core::assembly_doc_hash_json(json)
}

pub fn assembly_authored_hash(json: &str) -> Result<String, String> {
    part_core::assembly_authored_hash_json(json)
}
