//! A distance to a rim moves things before it resizes them.
//!
//! A free radius is one of the ways to answer a gap, so a plain descent shares a
//! change between moving the curve and resizing it, down to a radius of zero.
//! The radii that rim distances measure to are therefore left out of the
//! unknowns first. That is a hold, not a weight: the rows stay the real ones, and
//! an answer counts only when the real part reads satisfied with it. Radii that
//! have to change are released one group at a time, so the curves beside them
//! keep their size.

use super::system::{split, Part, Space};
use super::{norm, satisfied};
use crate::residuals::Problem;
use crate::{Input, Kind, PointSelector, Ref};

/// Held tries before every radius goes free. A try releases all radii the last
/// one was pulling on, so this counts the links of a chain of curves that each
/// force the next one to resize, not the curves.
const HELD_TRIES: usize = 4;

/// A held radius takes part in a miss when its share of the gradient is at least
/// this much of the largest one. Radii beside the miss read zero there, up to
/// what the descent's own stop tests leave.
const PULLED_REL: f64 = 1e-3;

/// The radii one part holds.
pub(super) struct Rims {
    held: Vec<usize>,
    /// Rows that only these radii reach, such as an equality of two of them:
    /// when one radius has to change, so does the rest of the row.
    tied: Vec<Vec<usize>>,
}

impl Rims {
    /// The radii the part's rim distances measure to. A radius that a row wrong
    /// at the start reaches alone, such as a new radius dimension, is not held:
    /// it has to change whatever moves.
    pub fn of(problem: &Problem, part: &Part, start: &[f64]) -> Rims {
        let constraints = part.rows.constraints.iter();
        // A radius a Group carries is no unknown, so there is nothing to hold.
        let held: Vec<usize> = constraints
            .flat_map(|&ci| problem.rim_radii(ci))
            .filter(|i| part.unknowns.contains(i))
            .collect();
        let mut rims = Rims {
            held,
            tied: Vec::new(),
        };
        if rims.held.is_empty() {
            return rims;
        }
        let mut probe = start.to_vec();
        let mut asked: Vec<usize> = Vec::new();
        for &ci in &part.rows.constraints {
            let one = problem.only(ci);
            let rows = problem.jacobian_rows_of(&one, start, &mut probe);
            let reached: Vec<usize> = rows.iter().flatten().map(|&(i, _)| i).collect();
            if reached.is_empty() || !reached.iter().all(|i| rims.held.contains(i)) {
                continue;
            }
            if !satisfied(norm(&problem.residuals_of(&one, start)), problem.scale()) {
                asked.extend(&reached);
            }
            rims.tied.push(reached);
        }
        rims.release(asked);
        rims
    }

    fn is_empty(&self) -> bool {
        self.held.is_empty()
    }

    fn release(&mut self, mut free: Vec<usize>) {
        let mut known = 0;
        while known < free.len() {
            known = free.len();
            for row in &self.tied {
                if row.iter().any(|i| free.contains(i)) {
                    free.extend(row.iter().filter(|i| !free.contains(i)).collect::<Vec<_>>());
                }
            }
        }
        self.held.retain(|i| !free.contains(i));
    }

    /// Release the radii that would bring the answer the space holds closer.
    /// Returns whether there was one.
    fn release_pulled(&mut self, space: &Space, part: &Part) -> bool {
        let system = space.system(part);
        let q = system.here();
        let residuals = system.residuals(&q);
        let mut gradient = vec![0.0; q.len()];
        for (row, r) in system.jacobian_rows(&q).iter().zip(&residuals) {
            for &(column, v) in row {
                gradient[column] += v * r;
            }
        }
        let pull = |i: &usize| gradient[space.column(*i)].abs();
        let most = self.held.iter().map(pull).fold(0.0, f64::max);
        // No radius helps: whatever is wrong is not theirs to answer.
        if !most.is_finite() || most <= PULLED_REL * norm(&residuals) {
            return false;
        }
        let pulled = self.held.iter().copied();
        self.release(pulled.filter(|i| pull(i) > PULLED_REL * most).collect());
        true
    }

    /// Solve `part` with these radii held, releasing the ones that turn out to
    /// have to change. `solve` gets the held part in a space of its own, leaves
    /// its answer in `space` too, and says whether that answers the real part.
    /// `None` when only a solve with every radius free is left.
    pub fn solve_held<T>(
        mut self,
        space: &Space,
        part: &Part,
        mut solve: impl FnMut(&Space, &Part) -> Option<T>,
    ) -> Option<T> {
        for _ in 0..HELD_TRIES {
            if self.is_empty() {
                return None;
            }
            let mut held = part.clone();
            held.unknowns.retain(|i| !self.held.contains(i));
            if let Some(answer) = solve(&space.of_part(&held), &held) {
                return Some(answer);
            }
            if !self.release_pulled(space, part) {
                return None;
            }
        }
        None
    }

    /// The radii a drag holds: those of the parts it pulls on, less the radii of
    /// the rims it pulls. `None` when no such part measures a rim, whatever the
    /// rest of the sketch does: that is at rest.
    pub fn of_drag(problem: &Problem, input: &Input, start: &[f64]) -> Option<Rims> {
        (0..problem.constraints().len()).find_map(|ci| problem.rim_radii(ci).next())?;
        let pull = Pull::of(problem, input);
        let mut rims = Rims {
            held: Vec::new(),
            tied: Vec::new(),
        };
        let mut measured = false;
        for part in split(problem) {
            if !part.entities.iter().any(|e| pull.entities.contains(e)) {
                continue;
            }
            let mut constraints = part.rows.constraints.iter();
            measured |= constraints.any(|&ci| problem.rim_radii(ci).next().is_some());
            let own = Rims::of(problem, &part, start);
            rims.held.extend(own.held);
            rims.tied.extend(own.tied);
        }
        if !rims.is_empty() {
            rims.release(pull.rims(problem));
        }
        measured.then_some(rims)
    }
}

/// What a drag frame pulls on.
struct Pull {
    entities: Vec<usize>,
    /// Anchored radii the frame's seed changed: an arc's end or a circle's rim
    /// was pulled, which the host writes as a new radius. Holding that one would
    /// hand the cursor's guess back as the answer, and the next frame guesses
    /// from there.
    radii: Vec<usize>,
}

impl Pull {
    fn of(problem: &Problem, input: &Input) -> Pull {
        let runs: Vec<std::ops::Range<usize>> = input
            .options
            .drag_anchors
            .iter()
            .map(|a| {
                let start = a.param_offset as usize;
                start..start.saturating_add(a.param_count as usize)
            })
            .collect();
        let anchored = |i: usize| runs.iter().any(|run| run.contains(&i));
        let entities: Vec<usize> = (0..problem.entities().len())
            .filter(|&e| problem.entity_block(e).is_some_and(|mut b| b.any(anchored)))
            .collect();
        let radii = entities
            .iter()
            .filter(|&&e| matches!(problem.entities()[e].kind, Kind::Circle | Kind::Arc))
            .filter_map(|&e| Some(problem.entity_block(e)?.start + 2))
            .filter(|&i| anchored(i) && problem.x0[i] != problem.reference()[i])
            .collect();
        Pull { entities, radii }
    }

    /// The radii of every rim the frame pulls: directly, or by a point that
    /// coincidents hold on it.
    ///
    /// The host moves only what is under the cursor and leaves the rest where the
    /// last frame solved it, so a coincident that is wrong at the start is the
    /// one being pulled at. That is what tells a line's pulled end from its other
    /// end, which the anchor covers just the same.
    fn rims(&self, problem: &Problem) -> Vec<usize> {
        let mut radii = self.radii.clone();
        let joints: Vec<(usize, [Ref; 2])> = (0..problem.constraints().len())
            .filter_map(|ci| Some((ci, problem.joint(ci)?)))
            .collect();
        let is_pulled = |r: &Ref| self.entities.iter().any(|&e| names(r, e));
        let mut points: Vec<Ref> = Vec::new();
        let mut reach = |points: &mut Vec<Ref>, to: Ref| {
            let Ref::Entity { index, point } = to else {
                return;
            };
            let curve = matches!(
                problem.entities()[index as usize].kind,
                Kind::Circle | Kind::Arc
            );
            // A pulled curve answers for itself, see `radii`.
            if curve && point != PointSelector::Center && !is_pulled(&to) {
                radii.extend(problem.entity_block(index as usize).map(|b| b.start + 2));
            }
            if !(curve && point == PointSelector::Absent) && !points.contains(&to) {
                points.push(to);
            }
        };
        for (ci, [a, b]) in &joints {
            let miss = norm(&problem.residuals_of(&problem.only(*ci), &problem.x0));
            if satisfied(miss, problem.scale()) {
                continue;
            }
            for (from, to) in [(a, b), (b, a)] {
                if is_pulled(from) {
                    reach(&mut points, *to);
                }
            }
        }
        let mut next = 0;
        while next < points.len() {
            let at = points[next];
            next += 1;
            for (_, [a, b]) in &joints {
                for (from, to) in [(a, b), (b, a)] {
                    if *from == at {
                        reach(&mut points, *to);
                    }
                }
            }
        }
        radii
    }
}

fn names(r: &Ref, entity: usize) -> bool {
    matches!(r, Ref::Entity { index, .. } if *index as usize == entity)
}
