//! Step 9's loop chaining: mapped A-skin curves become closed loops by the
//! shared edge index that joins two runs, exact topology with no geometric
//! snapping. A run is a maximal sequence of kept curves inside one face loop;
//! at a dropped (seam or tangent) edge the chain continues on the other face's
//! run that starts after the same edge.

use crate::model::FlatCurve;
use crate::refusal::*;

/// One run of kept curves inside one A face's loop.
#[derive(Clone, Debug)]
pub struct Run {
    /// The dropped edge the run starts after (for the refusal's element).
    pub start_after: u32,
    /// The dropped edge the run ends before (for the refusal's element).
    pub end_before: u32,
    /// The exact source vertex ids at the run's two ends.
    pub start_vertex: u32,
    pub end_vertex: u32,
    /// The A face the run belongs to.
    pub face: u32,
    pub curves: Vec<FlatCurve>,
}

/// Chain the runs and any already-closed loops by their shared source
/// vertices. A vertex id is one OCC vertex, so this is exact topology, not a
/// snap of the flat curves.
pub fn chain_runs(
    mut runs: Vec<Run>,
    mut closed: Vec<Vec<FlatCurve>>,
) -> SheetResult<Vec<Vec<FlatCurve>>> {
    while !runs.is_empty() {
        let first = runs.remove(0);
        let start = first.start_vertex;
        let mut face = first.face;
        let mut end = first.end_vertex;
        let mut last_edge = first.end_before;
        let mut chain = first.curves;
        while end != start {
            let pick = runs
                .iter()
                .enumerate()
                .filter(|(_, r)| r.start_vertex == end)
                .min_by_key(|(_, r)| u8::from(r.face == face))
                .map(|(i, _)| i);
            let Some(idx) = pick else {
                return Err(SheetRefusal::new(RefusalCode::ChainBreak).edge(last_edge));
            };
            let next = runs.remove(idx);
            face = next.face;
            end = next.end_vertex;
            last_edge = next.end_before;
            chain.extend(next.curves);
        }
        closed.push(chain);
    }
    Ok(closed)
}
