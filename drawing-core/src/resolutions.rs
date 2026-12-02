//! Anchor resolution tables and the never-mix-generations rule.
//!
//! The OCC Worker answers every anchor query with a three-valued resolution and
//! stamps the table with the build generation it came from. Rust compares the
//! table's generation with the view's projection generation; unequal means the
//! anchor is pending (grey), never resolved against stale geometry.

use serde::{Deserialize, Serialize};

/// The worker's answer for one query.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResolutionStatus {
    Resolved,
    Ambiguous,
    Unresolved,
}

/// One answer. `minted` is the element's current minted query and is present
/// only for a resolved answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolutionRow {
    pub query: String,
    pub status: ResolutionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minted: Option<String>,
}

/// One source build's answers, merged from every job that resolved against it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolutionTable {
    pub source_doc_id: String,
    pub generation: String,
    pub rows: Vec<ResolutionRow>,
}

impl ResolutionTable {
    pub fn row(&self, query: &str) -> Option<&ResolutionRow> {
        self.rows.iter().find(|row| row.query == query)
    }
}

/// Every table the engine holds, one per source and generation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ResolutionStore {
    tables: Vec<ResolutionTable>,
}

impl ResolutionStore {
    /// Merge answers into the table for `(source, generation)`. A later answer
    /// for the same query wins, so a resolve-only job can refresh one row
    /// without losing the rest of a full projection's table.
    pub fn merge(
        &mut self,
        source_doc_id: &str,
        generation: &str,
        rows: impl IntoIterator<Item = ResolutionRow>,
    ) -> usize {
        let table = match self
            .tables
            .iter_mut()
            .find(|t| t.source_doc_id == source_doc_id && t.generation == generation)
        {
            Some(table) => table,
            None => {
                self.tables.push(ResolutionTable {
                    source_doc_id: source_doc_id.to_string(),
                    generation: generation.to_string(),
                    rows: Vec::new(),
                });
                self.tables.last_mut().expect("the table was just pushed")
            }
        };
        let mut merged = 0;
        for row in rows {
            match table.rows.iter_mut().find(|r| r.query == row.query) {
                Some(existing) => *existing = row,
                None => table.rows.push(row),
            }
            merged += 1;
        }
        merged
    }

    pub fn table(&self, source_doc_id: &str, generation: &str) -> Option<&ResolutionTable> {
        self.tables
            .iter()
            .find(|t| t.source_doc_id == source_doc_id && t.generation == generation)
    }

    pub fn tables(&self) -> &[ResolutionTable] {
        &self.tables
    }
}

/// What an anchor reads as during derive.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AnchorState {
    /// No answer, no projection, or generations that never matched.
    Pending,
    Resolved(String),
    Ambiguous,
    Unresolved,
}

/// The generation rule: an anchor resolves only when its view's projection and
/// its source's resolution table carry the same generation. Anything else is
/// pending, never a resolution against an older build.
pub fn anchor_state(
    store: &ResolutionStore,
    source_doc_id: &str,
    projection_generation: Option<&str>,
    query: &str,
) -> AnchorState {
    let Some(generation) = projection_generation else {
        return AnchorState::Pending;
    };
    let Some(table) = store.table(source_doc_id, generation) else {
        return AnchorState::Pending;
    };
    match table.row(query) {
        Some(ResolutionRow {
            status: ResolutionStatus::Resolved,
            minted: Some(minted),
            ..
        }) => AnchorState::Resolved(minted.clone()),
        Some(ResolutionRow {
            status: ResolutionStatus::Resolved,
            minted: None,
            ..
        }) => AnchorState::Unresolved,
        Some(ResolutionRow {
            status: ResolutionStatus::Ambiguous,
            ..
        }) => AnchorState::Ambiguous,
        Some(ResolutionRow {
            status: ResolutionStatus::Unresolved,
            ..
        }) => AnchorState::Unresolved,
        None => AnchorState::Pending,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(query: &str, status: ResolutionStatus, minted: Option<&str>) -> ResolutionRow {
        ResolutionRow {
            query: query.to_string(),
            status,
            minted: minted.map(str::to_string),
        }
    }

    #[test]
    fn mismatched_generations_leave_the_anchor_pending() {
        let mut store = ResolutionStore::default();
        store.merge(
            "part-1",
            "g2",
            [row("q1", ResolutionStatus::Resolved, Some("minted-1"))],
        );
        assert_eq!(
            anchor_state(&store, "part-1", Some("g1"), "q1"),
            AnchorState::Pending
        );
        assert_eq!(
            anchor_state(&store, "part-1", None, "q1"),
            AnchorState::Pending
        );
    }

    #[test]
    fn matching_generations_resolve_the_anchor() {
        let mut store = ResolutionStore::default();
        store.merge(
            "part-1",
            "g1",
            [row("q1", ResolutionStatus::Resolved, Some("minted-1"))],
        );
        assert_eq!(
            anchor_state(&store, "part-1", Some("g1"), "q1"),
            AnchorState::Resolved("minted-1".to_string())
        );
    }

    #[test]
    fn an_unasked_query_is_pending_not_unresolved() {
        let mut store = ResolutionStore::default();
        store.merge(
            "part-1",
            "g1",
            [row("q1", ResolutionStatus::Resolved, Some("m1"))],
        );
        assert_eq!(
            anchor_state(&store, "part-1", Some("g1"), "q2"),
            AnchorState::Pending
        );
    }

    #[test]
    fn the_two_failure_values_survive() {
        let mut store = ResolutionStore::default();
        store.merge(
            "part-1",
            "g1",
            [
                row("a", ResolutionStatus::Ambiguous, None),
                row("u", ResolutionStatus::Unresolved, None),
            ],
        );
        assert_eq!(
            anchor_state(&store, "part-1", Some("g1"), "a"),
            AnchorState::Ambiguous
        );
        assert_eq!(
            anchor_state(&store, "part-1", Some("g1"), "u"),
            AnchorState::Unresolved
        );
    }

    #[test]
    fn a_second_job_merges_its_rows_into_the_same_generation() {
        let mut store = ResolutionStore::default();
        store.merge(
            "part-1",
            "g1",
            [row("a", ResolutionStatus::Resolved, Some("m-a"))],
        );
        let merged = store.merge(
            "part-1",
            "g1",
            [
                row("a", ResolutionStatus::Resolved, Some("m-a2")),
                row("b", ResolutionStatus::Unresolved, None),
            ],
        );
        assert_eq!(merged, 2);
        assert_eq!(
            store.tables().len(),
            1,
            "one table per source and generation"
        );
        let table = store.table("part-1", "g1").expect("the table remains");
        assert_eq!(table.rows.len(), 2);
        assert_eq!(table.row("a").expect("a").minted.as_deref(), Some("m-a2"));
    }
}
