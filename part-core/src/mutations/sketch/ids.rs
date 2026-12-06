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

/// `count` new 12-byte ids colliding with neither an existing entity nor each
/// other, drawn in order. The sugar reducers mint a whole run up front because a
/// rectangle names all four lines while constraining them to one another.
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

/// The id for one new entity: a supplied id is taken verbatim, not re-rolled
/// (the caller already references it, as the dimension tool does with the
/// projection it makes in the same click), otherwise one fresh id.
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{fresh_entity_ids, mint_entity_id};

    /// A mint that offers every id twice in a row, so a guard that only reads
    /// the stored rows (not the ids handed out in the same run) would repeat one.
    fn repeating() -> impl FnMut(usize) -> String {
        let mut calls = 0;
        move |_| {
            calls += 1;
            format!("id{}", (calls - 1) / 2)
        }
    }

    #[test]
    fn a_run_skips_stored_ids_and_its_own() {
        let mut mint = repeating();
        let ids = fresh_entity_ids(&[json!({ "id": "id0" })], 3, &mut mint);
        assert_eq!(ids, ["id1", "id2", "id3"]);
    }

    #[test]
    fn a_count_of_zero_draws_nothing() {
        let mut draws = 0;
        let ids = fresh_entity_ids(&[], 0, &mut |_| {
            draws += 1;
            String::new()
        });
        assert!(ids.is_empty());
        assert_eq!(draws, 0);
    }

    #[test]
    fn a_supplied_id_is_kept_even_when_taken_and_draws_nothing() {
        let mut draws = 0;
        let id = mint_entity_id(&[json!({ "id": "l1" })], Some("l1"), &mut |_| {
            draws += 1;
            String::new()
        });
        assert_eq!(id, "l1");
        assert_eq!(draws, 0);
    }
}
