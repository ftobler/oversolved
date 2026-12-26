//! The systems a sketch is solved as.
//!
//! Two unknowns belong together only when a constraint links them, so the matrix
//! of a sketch of separate shapes is block diagonal. Every dense step is cubic
//! in the matrix it runs on, which makes the split the difference between a
//! drawing of small shapes and one matrix over all of them; geometry nothing
//! constrains is a part without a row and never reaches a matrix.
//!
//! Only the matrices are split. The shapes are still iterated together, because
//! where a free direction lands depends on when the descent stops, and that was
//! always decided by the whole sketch. A Group's part is the exception: it is
//! solved as a body, whose landing is defined by the anchor alone.
//!
//! A part owns a disjoint set of unknowns, so all parts share one candidate
//! vector: loading a part writes its own params and nothing it writes is read
//! by another.

use super::{norm, satisfied};
use crate::residuals::{dense_jacobian, Membership, Problem, RowClass, RowSet};
use crate::{Kind, Ref};
use nalgebra::DMatrix;
use solver_core::lm::{LmBlock, Swing};
use solver_core::sparse::SparseRow;
use std::cell::RefCell;
use std::collections::HashMap;

/// One independent system: the unknowns a chain of constraints links.
#[derive(Debug, Clone, Default)]
pub(super) struct Part {
    /// Columns of the part, as indices into the extended candidate, ascending.
    pub unknowns: Vec<usize>,
    pub bodies: Vec<usize>,
    /// Entities whose params the part computes.
    pub entities: Vec<usize>,
    /// Every constraint on the part in authoring order. The absorbed members of
    /// a body are listed too: they own no row but still have a verdict.
    pub constraints: Vec<usize>,
    /// The rows the part solves.
    pub rows: RowSet,
}

impl Part {
    /// The whole problem as one system, for the drag path (whose sparse solve
    /// is linear in the rows, so a split has nothing to win).
    pub fn whole(problem: &Problem) -> Part {
        let n = problem.extended_len();
        Part {
            unknowns: (0..n)
                .filter(|&i| problem.owner_of_param(i).is_none())
                .collect(),
            bodies: (0..problem.body_count()).collect(),
            entities: (0..problem.entities().len())
                .filter(|&e| problem.entity_block(e).is_some())
                .collect(),
            constraints: (0..problem.constraints().len()).collect(),
            rows: problem.every_row(),
        }
    }

    /// The part with the radii its rim distances measure to left out of the
    /// unknowns, so they keep the value they start with. `None` when there is no
    /// radius to hold.
    ///
    /// A radius stays unknown when a row that only such radii reach is wrong at
    /// the start: a new radius dimension, or an equality of two of them. It has
    /// to change whatever moves, and the other radii need not follow it.
    pub fn with_rims_held(&self, problem: &Problem, start: &[f64]) -> Option<Part> {
        let constraints = self.rows.constraints.iter();
        // A radius a Group carries is no unknown, so there is nothing to hold.
        let mut radii: Vec<usize> = constraints
            .flat_map(|&ci| problem.rim_radii(ci))
            .filter(|i| self.unknowns.contains(i))
            .collect();
        if radii.is_empty() {
            return None;
        }
        let mut probe = start.to_vec();
        let mut asked: Vec<usize> = Vec::new();
        for &ci in &self.rows.constraints {
            let one = problem.only(ci);
            if satisfied(norm(&problem.residuals_of(&one, start)), problem.scale()) {
                continue;
            }
            let rows = problem.jacobian_rows_of(&one, start, &mut probe);
            let reached: Vec<usize> = rows.iter().flatten().map(|&(i, _)| i).collect();
            if reached.iter().all(|i| radii.contains(i)) {
                asked.extend(reached);
            }
        }
        radii.retain(|i| !asked.contains(i));
        let mut held = self.clone();
        held.unknowns.retain(|i| !radii.contains(i));
        (!radii.is_empty()).then_some(held)
    }
}

/// Union-find over the extended candidate's indices.
struct Links(Vec<usize>);

impl Links {
    fn root(&mut self, mut i: usize) -> usize {
        while self.0[i] != i {
            self.0[i] = self.0[self.0[i]];
            i = self.0[i];
        }
        i
    }

    fn join(&mut self, a: usize, b: usize) {
        let (a, b) = (self.root(a), self.root(b));
        // The smaller index leads, so parts come out in drawing order.
        self.0[a.max(b)] = a.min(b);
    }
}

/// Split the problem into its independent parts, in drawing order.
pub(super) fn split(problem: &Problem) -> Vec<Part> {
    let len = problem.extended_len();
    let mut links = Links((0..len).collect());
    // The index that stands for a param: itself, or its body's first unknown.
    let stand_in = |i: usize| match problem.owner_of_param(i) {
        Some(body) => problem.body_unknowns(body).start,
        None => i,
    };
    for body in 0..problem.body_count() {
        let unknowns = problem.body_unknowns(body);
        for i in unknowns.clone() {
            links.join(unknowns.start, i);
        }
    }
    let entity_at: Vec<Option<usize>> = (0..problem.entities().len())
        .map(|e| {
            let block = problem.entity_block(e)?;
            let first = stand_in(block.clone().next()?);
            for i in block {
                links.join(first, stand_in(i));
            }
            Some(first)
        })
        .collect();
    let constraint_at: Vec<Option<usize>> = problem
        .constraints()
        .iter()
        .zip(problem.constraint_wire_indices())
        .map(|(c, &wire)| {
            let body = problem
                .membership(wire)
                .map(|m| problem.body_unknowns(m.body()).start);
            let refs = c.refs.iter().filter_map(|(_, r)| match r {
                Ref::Entity { index, .. } => entity_at.get(*index as usize).copied().flatten(),
                Ref::External { .. } => None,
            });
            let mut at = None;
            for i in body.into_iter().chain(refs) {
                links.join(*at.get_or_insert(i), i);
            }
            at
        })
        .collect();

    let mut parts: Vec<Part> = Vec::new();
    let mut by_root: HashMap<usize, usize> = HashMap::new();
    let mut part_of = vec![usize::MAX; len];
    for (i, slot) in part_of.iter_mut().enumerate() {
        let own = problem.owner_of_param(i).is_none();
        let part = *by_root.entry(links.root(stand_in(i))).or_insert_with(|| {
            parts.push(Part::default());
            parts.len() - 1
        });
        *slot = part;
        if own {
            parts[part].unknowns.push(i);
        }
    }
    for body in 0..problem.body_count() {
        parts[part_of[problem.body_unknowns(body).start]]
            .bodies
            .push(body);
    }
    for (e, at) in entity_at.iter().enumerate() {
        if let Some(at) = at {
            parts[part_of[*at]].entities.push(e);
        }
    }
    // A constraint between external points alone has no unknown to move, but it
    // can still be wrong: it gets a part of its own so its rows are judged.
    let mut loose = Part::default();
    for (ci, at) in constraint_at.iter().enumerate() {
        let part = match at {
            Some(at) => &mut parts[part_of[*at]],
            None => &mut loose,
        };
        part.constraints.push(ci);
        let wire = problem.constraint_wire_indices()[ci];
        if !matches!(problem.membership(wire), Some(Membership::Absorbed(_))) {
            part.rows.constraints.push(ci);
        }
    }
    let every = problem.every_row();
    for i in every.pinned {
        parts[part_of[i]].rows.pinned.push(i);
    }
    for pin in every.equality_pins {
        parts[part_of[pin.0]].rows.equality_pins.push(pin);
    }
    if !loose.constraints.is_empty() {
        parts.push(loose);
    }
    parts
}

struct Candidate {
    x: Vec<f64>,
    /// A copy of `x`, the finite-difference rows' perturbation buffer.
    probe: Vec<f64>,
}

/// What the parts of one solve share: the candidate vector and the map from its
/// indices to each part's columns.
pub(super) struct Space<'p, 'a> {
    pub problem: &'p Problem<'a>,
    seed: Vec<f64>,
    /// `usize::MAX` for an index no part solves: a value that is held.
    column: Vec<usize>,
    candidate: RefCell<Candidate>,
}

impl<'p, 'a> Space<'p, 'a> {
    pub fn new(problem: &'p Problem<'a>, parts: &[Part], seed: Vec<f64>) -> Self {
        let mut column = vec![usize::MAX; seed.len()];
        for part in parts {
            for (k, &i) in part.unknowns.iter().enumerate() {
                column[i] = k;
            }
        }
        let candidate = RefCell::new(Candidate {
            x: seed.clone(),
            probe: seed.clone(),
        });
        Space {
            problem,
            seed,
            column,
            candidate,
        }
    }

    /// `part` with its rim radii held (see `Part::with_rims_held`), in a space of
    /// its own, so a try that fails leaves nothing behind here.
    pub fn with_rims_held(&self, part: &Part) -> Option<(Part, Space<'p, 'a>)> {
        let held = part.with_rims_held(self.problem, &self.seed)?;
        let parts = std::slice::from_ref(&held);
        let space = Space::new(self.problem, parts, self.seed.clone());
        Some((held, space))
    }

    /// One part as a system of its own.
    pub fn system<'s>(&'s self, part: &Part) -> System<'s, 'p, 'a> {
        let rows = self.row_count(&part.rows);
        System {
            space: self,
            unknowns: part.unknowns.clone(),
            blocks: vec![LmBlock {
                rows: (0..rows).collect(),
                cols: (0..part.unknowns.len()).collect(),
            }],
            rows: part.rows.clone(),
            entities: part.entities.clone(),
            bodies: part.bodies.clone(),
        }
    }

    /// Parts without a body as one system with a block per part. Its state is
    /// every entity param and its rows are in authoring order, so whatever the
    /// drivers sum or compare reads as it would for the undivided sketch: a
    /// step is judged against the size of the whole drawing, params nothing
    /// constrains included.
    pub fn lockstep<'s>(&'s self, parts: &[&Part]) -> System<'s, 'p, 'a> {
        let problem = self.problem;
        let mut owner = vec![usize::MAX; problem.constraints().len()];
        let mut home = vec![usize::MAX; problem.x0.len()];
        for (k, part) in parts.iter().enumerate() {
            for &ci in &part.rows.constraints {
                owner[ci] = k;
            }
            for &i in &part.unknowns {
                home[i] = k;
            }
        }
        let mut rows = problem.every_row();
        rows.constraints.retain(|&ci| owner[ci] != usize::MAX);
        rows.pinned.retain(|&i| home[i] != usize::MAX);
        rows.equality_pins.retain(|&(i, _)| home[i] != usize::MAX);

        let mut blocks: Vec<LmBlock> = parts
            .iter()
            .map(|part| LmBlock {
                rows: Vec::new(),
                cols: part.unknowns.clone(),
            })
            .collect();
        let mut next = 0;
        let mut give = |part: usize, count: usize| {
            blocks[part].rows.extend(next..next + count);
            next += count;
        };
        for &ci in &rows.constraints {
            give(owner[ci], self.row_count(&problem.only(ci)));
        }
        for &i in &rows.pinned {
            give(home[i], 1);
        }
        for &(i, _) in &rows.equality_pins {
            give(home[i], 1);
        }
        // Rows between external points have no unknown and so no matrix; they
        // stay in the cost.
        blocks.retain(|block| !block.cols.is_empty());
        System {
            space: self,
            unknowns: (0..problem.x0.len()).collect(),
            blocks,
            rows,
            entities: parts.iter().flat_map(|p| p.entities.clone()).collect(),
            bodies: Vec::new(),
        }
    }

    /// How many residual rows a selection has.
    fn row_count(&self, rows: &RowSet) -> usize {
        self.problem.residuals_of(rows, &self.seed).len()
    }

    /// Column of an extended index in the part that owns it.
    pub fn column(&self, i: usize) -> usize {
        self.column[i]
    }

    /// The candidate as the parts left it.
    pub fn candidate(&self) -> Vec<f64> {
        self.candidate.borrow().x.clone()
    }
}

/// The equation system the drivers iterate on: one part, or several in lockstep
/// (see [`Space::lockstep`]).
pub(super) struct System<'s, 'p, 'a> {
    pub space: &'s Space<'p, 'a>,
    /// Extended index of each entry of the state `q`.
    unknowns: Vec<usize>,
    /// The part each block stands for, as positions in the rows and in `q`. A
    /// state entry in no block is carried along but never written.
    pub blocks: Vec<LmBlock>,
    rows: RowSet,
    entities: Vec<usize>,
    pub bodies: Vec<usize>,
}

impl System<'_, '_, '_> {
    /// Length of the state.
    pub fn len(&self) -> usize {
        self.unknowns.len()
    }

    pub fn seed(&self) -> Vec<f64> {
        let seed = &self.space.seed;
        self.unknowns.iter().map(|&i| seed[i]).collect()
    }

    /// The state the shared candidate holds now.
    pub fn here(&self) -> Vec<f64> {
        self.state_in(self.space)
    }

    /// This system's state as another space of the same problem holds it.
    pub fn state_in(&self, space: &Space) -> Vec<f64> {
        let candidate = space.candidate.borrow();
        self.unknowns.iter().map(|&i| candidate.x[i]).collect()
    }

    /// Make `q` the shared candidate's values for this system.
    pub fn load(&self, q: &[f64]) {
        let mut candidate = self.space.candidate.borrow_mut();
        let Candidate { x, probe } = &mut *candidate;
        for buffer in [x, probe] {
            for &k in self.blocks.iter().flat_map(|block| &block.cols) {
                buffer[self.unknowns[k]] = q[k];
            }
            for &body in &self.bodies {
                self.space.problem.place_body(body, buffer);
            }
        }
    }

    pub fn residuals(&self, q: &[f64]) -> Vec<f64> {
        self.load(q);
        let candidate = self.space.candidate.borrow();
        self.space.problem.residuals_of(&self.rows, &candidate.x)
    }

    /// The Jacobian rows, each over the columns of the part it belongs to.
    pub fn jacobian_rows(&self, q: &[f64]) -> Vec<SparseRow> {
        self.jacobian_rows_over(&self.rows, q)
    }

    fn jacobian_rows_over(&self, rows: &RowSet, q: &[f64]) -> Vec<SparseRow> {
        self.load(q);
        let problem = self.space.problem;
        let mut candidate = self.space.candidate.borrow_mut();
        let Candidate { x, probe } = &mut *candidate;
        problem
            .jacobian_rows_of(rows, x, probe)
            .iter()
            .map(|row| {
                problem
                    .chain(x, row, &|_| true)
                    .into_iter()
                    .map(|(i, v)| (self.space.column[i], v))
                    .filter(|&(column, _)| column != usize::MAX)
                    .collect()
            })
            .collect()
    }

    /// One dense Jacobian per block.
    pub fn jacobians(&self, q: &[f64]) -> Vec<DMatrix<f64>> {
        let mut rows = self.jacobian_rows(q);
        self.blocks
            .iter()
            .map(|block| {
                let own: Vec<SparseRow> = block
                    .rows
                    .iter()
                    .map(|&r| std::mem::take(&mut rows[r]))
                    .collect();
                dense_jacobian(&own, block.cols.len())
            })
            .collect()
    }

    /// The Jacobian of a one-part system without the constraints `keep` turns
    /// down.
    pub fn jacobian_keeping(&self, q: &[f64], keep: &dyn Fn(usize) -> bool) -> DMatrix<f64> {
        let mut rows = self.rows.clone();
        rows.constraints.retain(|&ci| keep(ci));
        dense_jacobian(&self.jacobian_rows_over(&rows, q), self.unknowns.len())
    }

    pub fn contract_rows(&self, q: &[f64]) -> Vec<(f64, RowClass)> {
        self.load(q);
        let candidate = self.space.candidate.borrow();
        self.space
            .problem
            .contract_rows_of(&self.rows, &candidate.x)
    }

    /// Entities of the system whose params at `q` are not usable geometry.
    pub fn invalid_geometry(&self, q: &[f64]) -> Vec<usize> {
        self.load(q);
        let candidate = self.space.candidate.borrow();
        invalid_geometry(self.space.problem, &self.entities, &candidate.x)
    }

    /// The turns among the unknowns of a one-part system, by column.
    pub fn swings(&self) -> Vec<(usize, Swing)> {
        let bodies = self.bodies.iter();
        bodies
            .filter_map(|&body| self.space.problem.body_swing(body))
            .map(|(i, swing)| (self.space.column[i], swing))
            .collect()
    }

    /// The seed anchor's price per unknown of a one-part system: `weight` per
    /// entity param, and what each body's unknown moves of its members.
    pub fn priced(&self, weight: &dyn Fn(usize) -> f64) -> Vec<f64> {
        let problem = self.space.problem;
        let mut out = vec![0.0; self.unknowns.len()];
        for &body in &self.bodies {
            for (i, price) in problem.body_prices(body) {
                out[self.space.column[i]] = price;
            }
        }
        // `weight` speaks of entity params only, which end where bodies begin.
        let own = |&&i: &&usize| i < problem.x0.len();
        for &i in self.unknowns.iter().filter(own) {
            out[self.space.column[i]] = weight(i);
        }
        out
    }
}

/// The largest diagonal entry of `JᵀJ` that parts with a body would bring in the
/// row form, at the drawn geometry.
///
/// The row form had one matrix for everything, so a Group's rows set the
/// damping and the anchor of the shapes beside it. Handing the same number to
/// the shapes' own descent keeps them where they always landed.
pub(super) fn stated_curvature(problem: &Problem, parts: &[&Part]) -> f64 {
    let mut probe = problem.x0.clone();
    let mut curvature = vec![0.0_f64; problem.x0.len()];
    for part in parts {
        for &ci in &part.constraints {
            let wire = problem.constraint_wire_indices()[ci];
            let rows = match problem.membership(wire) {
                Some(_) => problem.stated_group_rows(ci, &problem.x0),
                None => problem.jacobian_rows_of(&problem.only(ci), &problem.x0, &mut probe),
            };
            for (i, v) in rows.into_iter().flatten() {
                curvature[i] += v * v;
            }
        }
        // A pin row is one unit on its own param.
        let targets = part.rows.equality_pins.iter().map(|&(i, _)| i);
        for i in part.rows.pinned.iter().copied().chain(targets) {
            curvature[i] += 1.0;
        }
    }
    curvature.into_iter().fold(0.0, f64::max)
}

/// The entities among `entities` whose params are not usable geometry: any
/// non-finite value, or a circle/arc radius that is not strictly positive. The
/// radius is the one signed field the residual stack can drive through zero
/// (a line's direction is a difference, an ellipse's axes are floored in the
/// conic residual), and the document's radius convention is a magnitude.
pub(super) fn invalid_geometry(problem: &Problem, entities: &[usize], x: &[f64]) -> Vec<usize> {
    entities
        .iter()
        .copied()
        .filter(|&index| {
            let Some(block) = problem.entity_block(index) else {
                return false;
            };
            let params = &x[block];
            params.iter().any(|v| !v.is_finite())
                || (matches!(problem.entities()[index].kind, Kind::Circle | Kind::Arc)
                    && params[2] <= 0.0)
        })
        .collect()
}
