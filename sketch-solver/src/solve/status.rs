//! What a finished solve says about the sketch: rank and free directions from
//! one decomposition per part, per-entity status, and per-constraint verdicts.

use super::norm;
use super::system::{Part, Space};
use crate::constraints::Ref;
use crate::residuals::{Membership, Problem};
use crate::tolerance::{FREE_COMPONENT_TOL, RANK_TOL, REDUNDANT_ROW_REL};
use crate::{Status, CONSTRAINT_FLAG_REDUNDANT};
use nalgebra::DMatrix;
use solver_core::sparse::SparseRow;
use std::collections::{HashMap, HashSet};

/// The singular structure of the final Jacobian: its rank and, on request, an
/// orthonormal basis of its null space (the directions the constraints leave
/// free), each with its singular value.
pub(super) struct Spectrum {
    pub rank: usize,
    /// `n x k`, one null direction per column; empty unless requested.
    pub null: DMatrix<f64>,
    pub null_sv: Vec<f64>,
}

impl Spectrum {
    /// The spectrum of a Jacobian that cannot be decomposed. Nothing is
    /// computed: rank 0 and an empty null basis are the only readings that do
    /// not invent structure, and the caller's verdict is already failure.
    pub fn non_finite() -> Spectrum {
        Spectrum {
            rank: 0,
            null: DMatrix::zeros(0, 0),
            null_sv: Vec::new(),
        }
    }

    pub fn of(j: &DMatrix<f64>, n: usize, want_null: bool) -> Spectrum {
        if n == 0 {
            return Spectrum {
                rank: 0,
                null: DMatrix::zeros(0, 0),
                null_sv: Vec::new(),
            };
        }
        // The last line of defence: nalgebra's SVD has no answer for a NaN
        // entry (its convergence test never fires there, and 0.33 panics on the
        // NaN singular value), so a single non-finite entry either spins or
        // aborts the worker. Callers gate on `Reading::jacobian_finite` as
        // well, but the matrix itself is checked here so no future caller can
        // reach the SVD with one.
        if !j.iter().all(|v| v.is_finite()) {
            return Spectrum::non_finite();
        }
        // A thin SVD of an m x n matrix only returns min(m, n) right vectors,
        // so with fewer rows than params part of the null space would be
        // missing. Zero rows change neither the rank nor the null space, so
        // pad up to square first.
        let padded;
        let j = if j.nrows() < n {
            let mut p = DMatrix::<f64>::zeros(n, n);
            p.view_mut((0, 0), (j.nrows(), n)).copy_from(j);
            padded = p;
            &padded
        } else {
            j
        };
        let svd = j.clone().svd(false, true);
        let sv = &svd.singular_values;
        // `RANK_TOL` is a numerical-rank floor on a dimensionless spectrum;
        // its own comment in `tolerance` says why it is absolute.
        let rank = sv.iter().filter(|&&s| s > RANK_TOL).count();
        let Some(v_t) = svd.v_t else {
            return Spectrum {
                rank,
                null: DMatrix::zeros(n, 0),
                null_sv: Vec::new(),
            };
        };
        let free: Vec<usize> = (0..sv.len()).filter(|&i| sv[i] <= RANK_TOL).collect();
        // The null basis is the per-entity pass's input and is skipped on
        // request.
        let mut null = DMatrix::<f64>::zeros(n, if want_null { free.len() } else { 0 });
        for (k, &i) in free.iter().enumerate().take(null.ncols()) {
            null.set_column(k, &v_t.row(i).transpose());
        }
        Spectrum {
            rank,
            null,
            null_sv: if want_null {
                free.iter().map(|&i| sv[i]).collect()
            } else {
                Vec::new()
            },
        }
    }
}

/// True when some direction the constraints leave free moves an entity.
///
/// The null basis lives on the part's unknowns, so an entity a body computes
/// reads it through the body's motion: it is free exactly when the body can
/// move it, which a circle on the centre of a pure turn cannot be. For every
/// other entity this is the same test as pinning it (appending identity rows)
/// and watching the rank rise, which is how it used to run: one SVD per
/// entity, 5.9 s for 200 lines against 0.2 s for the solve itself.
/// `FREE_COMPONENT_TOL` is absolute because the basis is orthonormal.
pub(super) fn entity_is_free(space: &Space, x: &[f64], entity: usize, null: &DMatrix<f64>) -> bool {
    let Some(mut block) = space.problem.entity_block(entity) else {
        return true;
    };
    block.any(|i| {
        let columns = space.problem.param_columns(x, i);
        (0..null.ncols()).any(|k| {
            let moved: f64 = columns
                .iter()
                .map(|&(col, d)| d * null[(space.column(col), k)])
                .sum();
            moved.abs() > FREE_COMPONENT_TOL
        })
    })
}

/// Per-entity null-space direction (provisional, first-cut). For each entity of
/// the part we report the `(dx, dy)` movement of its anchor point (the first two
/// params: line start / circle/arc center / point xy) under the freest
/// null-space direction of the part's Jacobian. A fully constrained entity
/// reports `(0, 0)`, and so does one no constraint touches: it has no
/// preferred direction.
///
/// This is the seed of what the frontend drag math (`dofProjection`, not yet
/// written) will consume to project a cursor delta onto allowed directions; the
/// exact reduction across multiple null directions is refined when drag is
/// wired (phase 5). Emitted as `entity_count` pairs flattened.
pub(super) fn vertex_freedom(
    space: &Space,
    x: &[f64],
    part: &Part,
    spectrum: &Spectrum,
    out: &mut [f64],
) {
    // The freest direction is the null vector with the smallest singular
    // value. It comes out of the status pass's SVD; a separate JᵀJ eigen
    // solve used to cost another O(n³) for this output alone.
    let best = (0..spectrum.null_sv.len()).min_by(|&a, &b| {
        spectrum.null_sv[a]
            .partial_cmp(&spectrum.null_sv[b])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let Some(best) = best else {
        return; // fully constrained: no free direction
    };
    let moved = |i: usize| -> f64 {
        space
            .problem
            .param_columns(x, i)
            .iter()
            .map(|&(col, d)| d * spectrum.null[(space.column(col), best)])
            .sum()
    };
    for &entity in &part.entities {
        let Some(block) = space.problem.entity_block(entity).filter(|b| b.len() >= 2) else {
            continue;
        };
        let (dx, dy) = (moved(block.start), moved(block.start + 1));
        let mag = (dx * dx + dy * dy).sqrt();
        if mag > 1e-9 {
            out[entity * 2] = dx / mag;
            out[entity * 2 + 1] = dy / mag;
        }
    }
}

/// An orthonormal basis of the rows seen so far, over whichever columns they
/// touched.
#[derive(Clone, Default)]
struct Span {
    /// Extended column -> position in the basis vectors. A vector stored before
    /// a column was first touched is shorter and reads zero there.
    place: HashMap<usize, usize>,
    columns: Vec<usize>,
    basis: Vec<Vec<f64>>,
}

impl Span {
    /// Orthogonalise `row` (modified Gram-Schmidt, with a second pass so the
    /// basis stays accurate as it grows) and keep the remainder when it is a
    /// new direction. `stated` is the norm of the row as the constraint states
    /// it: a row a closed body has taken over is round-off, and round-off
    /// measured against itself would look like a direction.
    fn add(&mut self, row: &SparseRow, stated: f64) -> bool {
        for &(col, _) in row {
            if !self.place.contains_key(&col) {
                self.place.insert(col, self.columns.len());
                self.columns.push(col);
            }
        }
        let mut v = vec![0.0; self.columns.len()];
        for &(col, value) in row {
            v[self.place[&col]] += value;
        }
        for _ in 0..2 {
            for b in &self.basis {
                let d = super::dot(&v, b);
                if d != 0.0 {
                    for (vi, bi) in v.iter_mut().zip(b) {
                        *vi -= d * bi;
                    }
                }
            }
        }
        let after = norm(&v);
        if after <= REDUNDANT_ROW_REL * stated {
            return false;
        }
        for vi in &mut v {
            *vi /= after;
        }
        self.basis.push(v);
        true
    }

    /// The same span with every column of `body`'s members replaced by what the
    /// body's motion makes of it.
    fn through_body(&self, problem: &Problem, x: &[f64], body: usize) -> Span {
        let mut out = Span::default();
        for b in &self.basis {
            let row: SparseRow = self
                .columns
                .iter()
                .zip(b)
                .filter(|&(_, &v)| v != 0.0)
                .map(|(&col, &v)| (col, v))
                .collect();
            out.add(&problem.chain(x, &row, &|b| b == body), 1.0);
        }
        out
    }
}

fn row_norm(row: &SparseRow) -> f64 {
    row.iter().map(|&(_, v)| v * v).sum::<f64>().sqrt()
}

/// Flag the redundant constraints of one part: an incremental rank walk over
/// the constraint rows in authoring order.
///
/// A constraint whose rows all land in the span of every earlier constraint's
/// rows is redundant; blame falls on the LATER constraint, which is the one the
/// user just authored. Rows are taken at the final params, so the walk sees the
/// same linear structure the verdict was computed from; the pin and
/// equality-pin rows are deliberately not part of the span, matching the plan's
/// "earlier constraints" reading (a projected entity's pins would otherwise
/// make every constraint on it redundant).
///
/// Order is what makes a body more than its three unknowns here. A dimension
/// authored BEFORE its group drove geometry the group then took over, so
/// neither is redundant, while the same dimension after it is. The walk
/// therefore reads member params as unknowns of their own until it has passed
/// the group, judges the group's own rows as the wire states them, and from
/// there on works on the body. Only members something else already named can
/// lose a row that way: every other member brings params no earlier row
/// touched, so its rows are new without looking. That keeps the walk at the
/// size of what the user constrained, not of what was imported.
///
/// One pass, no SVD: the per-constraint SVD variant was measured at 5.9 s for
/// 200 lines.
pub(super) fn redundancy_flags(
    problem: &Problem,
    part: &Part,
    x: &[f64],
    skip: &HashSet<usize>,
    flags: &mut [u8],
) {
    let mut probe = x.to_vec();
    let mut span = Span::default();
    let mut closed: HashSet<usize> = HashSet::new();
    let mut touched: HashSet<u32> = HashSet::new();
    let wire_of = |ci: usize| problem.constraint_wire_indices()[ci];
    let membership = |ci: usize| problem.membership(wire_of(ci));
    // True when some row of the constraint is a new direction, or it has none.
    fn drives(
        span: &mut Span,
        rows: &[SparseRow],
        chain: impl Fn(&SparseRow) -> SparseRow,
    ) -> bool {
        let mut new = rows.is_empty();
        for row in rows {
            new |= span.add(&chain(row), row_norm(row));
        }
        new
    }

    let mut at = 0;
    while at < part.constraints.len() {
        let ci = part.constraints[at];
        let Some(body) = membership(ci).map(Membership::body) else {
            at += 1;
            if skip.contains(&wire_of(ci)) {
                continue;
            }
            let rows = problem.jacobian_rows_of(&problem.only(ci), x, &mut probe);
            if !drives(&mut span, &rows, |row| {
                problem.chain(x, row, &|b| closed.contains(&b))
            }) {
                flags[wire_of(ci)] = CONSTRAINT_FLAG_REDUNDANT;
            }
            touched.extend(
                problem.constraints()[ci]
                    .refs
                    .iter()
                    .filter_map(|(_, r)| match r {
                        Ref::Entity { index, .. } => Some(*index),
                        Ref::External { .. } => None,
                    }),
            );
            continue;
        };

        let len = part.constraints[at..]
            .iter()
            .take_while(|&&ci| membership(ci).map(Membership::body) == Some(body))
            .count();
        let run = &part.constraints[at..at + len];
        at += len;
        let mut named: HashMap<u32, usize> = HashMap::new();
        for target in run.iter().filter_map(|&ci| problem.group_target(ci)) {
            *named.entry(target).or_default() += 1;
        }
        let frame: HashSet<u32> = problem.frame_entities(ci).collect();
        let mut stated = span.clone();
        for &ci in run {
            let shared = problem
                .group_target(ci)
                .is_some_and(|t| named[&t] > 1 || frame.contains(&t) || touched.contains(&t));
            if !shared && matches!(membership(ci), Some(Membership::Absorbed(_))) {
                continue;
            }
            let rows = problem.stated_group_rows(ci, x);
            if !drives(&mut stated, &rows, |row| {
                problem.chain(x, row, &|b| closed.contains(&b))
            }) {
                flags[wire_of(ci)] = CONSTRAINT_FLAG_REDUNDANT;
            }
        }
        closed.insert(body);
        span = span.through_body(problem, x, body);
        for &ci in run {
            let rows = problem.jacobian_rows_of(&problem.only(ci), x, &mut probe);
            drives(&mut span, &rows, |row| {
                problem.chain(x, row, &|b| closed.contains(&b))
            });
        }
        touched.extend(named.into_keys());
    }
}

/// Per-constraint miss of one part at the final params, as a fraction of the
/// sketch scale.
///
/// A row's raw residual mixes units across kinds (a parallel row is a cross
/// product, i.e. a squared length, while a distance row is a length), so
/// comparing raw magnitudes would always blame the squared-unit rows. Dividing
/// each row's residual by its Jacobian row norm turns it into the position-space
/// step that would zero that row alone, which IS comparable across kinds; the
/// largest such step over a constraint's rows is its miss, and dividing by the
/// sketch scale makes the value a unit-free fraction. The frontend reads these
/// to pick the culprits of an unsatisfied solve (top contributors covering 90%
/// of the total miss), so it needs exactly this: how far each constraint is
/// from being satisfiable in the units of the sketch.
///
/// The norm is taken over entity params, not over the part's unknowns: a
/// dimension inside a body has no unknown to move, but it still says how far
/// its entity would have to. For the same reason an absorbed member is charged
/// with the strain the other rows put on it (`Problem::group_strain`).
pub(super) fn constraint_miss(
    problem: &Problem,
    part: &Part,
    x: &[f64],
    skip: &HashSet<usize>,
    miss: &mut [f64],
) {
    let scale = problem.scale();
    let denom = if scale > 0.0 { scale } else { 1.0 };
    let mut probe = x.to_vec();
    let mut load: HashMap<usize, f64> = HashMap::new();
    let mut charge = |rows: &[SparseRow], residuals: &[f64]| {
        let mut worst = 0f64;
        for (row, residual) in rows.iter().zip(residuals) {
            let width = row_norm(row);
            if width > 0.0 {
                worst = worst.max(residual.abs() / width);
            }
            for &(i, v) in row {
                if problem.owner_of_param(i).is_some() {
                    *load.entry(i).or_default() += v * residual;
                }
            }
        }
        worst / denom
    };
    for &ci in &part.rows.constraints {
        let wire = problem.constraint_wire_indices()[ci];
        if skip.contains(&wire) {
            continue;
        }
        let one = problem.only(ci);
        let rows = problem.jacobian_rows_of(&one, x, &mut probe);
        miss[wire] = charge(&rows, &problem.residuals_of(&one, x));
    }
    // Pins pull on a member like any constraint, but have no wire entry.
    let mut pins = part.rows.clone();
    pins.constraints.clear();
    charge(
        &problem.jacobian_rows_of(&pins, x, &mut probe),
        &problem.residuals_of(&pins, x),
    );
    if load.is_empty() {
        return;
    }
    let load = |i: usize| load.get(&i).copied().unwrap_or(0.0);
    for &ci in &part.constraints {
        let wire = problem.constraint_wire_indices()[ci];
        if matches!(problem.membership(wire), Some(Membership::Absorbed(_))) {
            miss[wire] = problem.group_strain(ci, x, &load) / denom;
        }
    }
}

/// The status of every entity of a part, from the part's own verdict.
pub(super) fn entity_status(
    space: &Space,
    part: &Part,
    x: &[f64],
    status: Status,
    spectrum: Option<&Spectrum>,
    out: &mut [u8],
) {
    for &entity in &part.entities {
        out[entity] = match (status, spectrum) {
            // Without a row there is nothing that could hold the entity.
            (Status::Underconstrained, Some(spectrum))
                if !entity_is_free(space, x, entity, &spectrum.null) =>
            {
                Status::FullyConstrained
            }
            _ => status,
        }
        .to_u8();
    }
}
