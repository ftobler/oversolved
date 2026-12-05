//! Entity and constraint id minting for the sketch reducers.
//!
//! Every random draw goes through the caller's `IdMint`: in the browser that is
//! the TypeScript `randomId`, so the seeded drive source, the session's id
//! scope and the journal replays keep minting exactly the ids they pinned.

use std::collections::BTreeSet;

use serde_json::Value;

use crate::mutations::IdMint;

fn row_ids(rows: &[Value]) -> BTreeSet<String> {
    rows.iter()
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

/// `freshEntityIds`: `count` new 12-byte ids colliding with neither an
/// existing entity nor each other, drawn in order.
pub(crate) fn fresh_entity_ids(entities: &[Value], count: usize, mint: &mut IdMint) -> Vec<String> {
    let mut existing = row_ids(entities);
    let mut ids = Vec::with_capacity(count);
    for _ in 0..count {
        let mut id = mint(12);
        while existing.contains(&id) {
            id = mint(12);
        }
        existing.insert(id.clone());
        ids.push(id);
    }
    ids
}

/// `mintEntityId`: a supplied id is taken verbatim, not re-rolled (the caller
/// already references it), otherwise one fresh id.
pub(crate) fn mint_entity_id(entities: &[Value], given: Option<&str>, mint: &mut IdMint) -> String {
    match given {
        Some(id) => id.to_string(),
        None => fresh_entity_ids(entities, 1, mint).remove(0),
    }
}

/// `uniqueConstraintId`: `c_<kind>_<6-byte id>` not already on a constraint.
pub(crate) fn unique_constraint_id(constraints: &[Value], kind: &str, mint: &mut IdMint) -> String {
    let existing = row_ids(constraints);
    let mut id = format!("c_{kind}_{}", mint(6));
    while existing.contains(&id) {
        id = format!("c_{kind}_{}", mint(6));
    }
    id
}
