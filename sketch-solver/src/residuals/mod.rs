//! Constraint residual builders.
//!
//! `Problem` precomputes the per-solve invariants (entity kinds/offsets, the
//! initial param vector `x0`, the reference vector `fixed`/`group` hold, the
//! line-circle coincident map) once, then
//! `residuals(x)` evaluates the stacked residual vector for a candidate `x`.
//! Computation is in `f64`, and so is the wire format (rev 3 and later): no conversion
//! happens on decode or encode.
//!
//! `pinned_mask` and `equality_pins` are lowered to extra residual rows here
//! (one `x[i] - target` row each), the same rows `r_fixed` produces for a
//! full-entity pin. The crate therefore treats them identically to a `fixed`
//! constraint for solve, rank, and status.

use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref, RefRole};
use crate::fit_spline::{split_params, FitSpline, ParamLayout};
use crate::tolerance::resolution;
use crate::{Entity, Input, Kind};

use self::geom::{bezier_eval, is_curve, is_spline, ref_kind, tangent_pair_kinds_admitted};
use std::collections::HashMap;

mod body;
mod coincident;
mod distance;
mod end_ties;
mod extreme;
mod geom;
mod jacobian;
mod linear;
mod misc;
pub(crate) mod rows;
mod scale;
mod tangent;

use self::body::Bodies;
pub use self::body::Membership;
use self::end_ties::EndTie;
use self::extreme::AxisExtreme;
pub use self::jacobian::dense_jacobian;
pub use self::rows::{worst_misses, RowClass};

#[cfg(test)]
mod tests;

/// A point in sketch-plane coordinates.
type P2 = [f64; 2];

/// A tangency whose contact a coincident pins: which tangent operand owns the
/// contact point and the vertex selector that names it there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct TangentContact {
    /// 0 for the first operand `tangent_operands` returns, 1 for the second.
    owner: u8,
    selector: PointSelector,
    /// The other operand's selector at the same coincident: a locus or a point
    /// it did not name is `Absent`. A spline partner needs its own end
    /// selector, which the owner's does not carry.
    other_selector: PointSelector,
}

pub struct Problem<'a> {
    entities: &'a [Entity],
    /// Initial param vector (the wire's f64 params, verbatim), the `x0` of the
    /// solve seed, the pin rows and the drag anchor.
    pub x0: Vec<f64>,
    /// The shape `fixed` and `group` hold: `Input::params_reference` when the
    /// host sent one (a drag, whose seed is deliberately deformed), `x0`
    /// otherwise (the hard solve, whose seed is the document's stored shape).
    reference: Vec<f64>,
    /// Only the constraints whose every entity reference is addressable (see
    /// `Input::entity_params_in_range`) and whose operand kinds supply the
    /// param slots their builder reads (see `operand_kinds_supply_slots`).
    /// Dropped at build time so no residual row can index off the end.
    constraints: Vec<&'a Constraint>,
    /// Original `Input::constraints` index of each surviving constraint, in
    /// residual-row order. Per-constraint verdicts ride the wire index-aligned
    /// with the input, so the walk that produces them maps back through this.
    constraint_wire_indices: Vec<usize>,
    pinned_indices: Vec<usize>,
    equality_pins: Vec<(usize, f64)>,
    /// Tangent operand pair -> the contact a coincident pins. Tangency at a
    /// shared endpoint is a direction condition at that point, not a
    /// curve-to-curve centre distance: the latter is singular when a
    /// coincident already ties the two curves' endpoints together, because
    /// two touching circles through a common point only touch there.
    tangent_contact: HashMap<(u32, u32), TangentContact>,
    /// (first, second) curve operands of a curve/curve tangent -> true when
    /// the tangency is internal. Decided once from `x0`, so the residual is
    /// one smooth branch for the whole solve.
    curve_tangent_internal: HashMap<(u32, u32), bool>,
    /// Wire index of an axis distance at an arc's extreme -> the chord row that
    /// replaces it. Only an arc carrying its own matching radius qualifies (case
    /// A); a derived one is reported after the solve instead (`at_extreme_rows`).
    axis_extreme: HashMap<usize, AxisExtreme>,
    /// Wire index of a point-on-curve row at a tangent corner -> the end to end
    /// row that replaces it (see `end_ties.rs`).
    end_ties: HashMap<usize, EndTie>,
    /// Characteristic length of the seed geometry (see `scale.rs`).
    scale: f64,
    /// The groups solved as rigid bodies (see `body.rs`).
    bodies: Bodies,
}

/// A selection of the problem's rows, in stacking order: constraints (indices
/// into `Problem::constraints`), pinned params, equality pins.
#[derive(Debug, Clone, Default)]
pub struct RowSet {
    pub constraints: Vec<usize>,
    pub pinned: Vec<usize>,
    pub equality_pins: Vec<(usize, f64)>,
}

impl RowSet {
    pub fn is_empty(&self) -> bool {
        self.constraints.is_empty() && self.pinned.is_empty() && self.equality_pins.is_empty()
    }
}

impl<'a> Problem<'a> {
    /// The problem the solver runs: every group that can be one is a rigid
    /// body. `weight` is the seed anchor's weight on an entity param.
    pub fn with_bodies(input: &'a Input, weight: &dyn Fn(usize) -> f64) -> Self {
        let mut problem = Problem::new(input);
        problem.form_bodies(weight);
        problem
    }

    /// The row form: one unknown per param and every constraint, groups
    /// included, as its stated rows.
    pub fn new(input: &'a Input) -> Self {
        let x0: Vec<f64> = input.params_initial.clone();
        // A malformed (partial) reference never reaches here: the codec refuses
        // it and `Problem` is built from decoded input. A hand-built Input with
        // one falls back to the seed, the same conservative reading.
        let reference: Vec<f64> = if input.params_reference.len() == x0.len() {
            input.params_reference.clone()
        } else {
            x0.clone()
        };

        let pinned_indices: Vec<usize> = (0..x0.len()).filter(|&i| input.is_pinned(i)).collect();
        // A pin naming a param the buffer does not have is stale in exactly the
        // same way a stale entity ref is; its row would index off the end of x.
        let equality_pins: Vec<(usize, f64)> = input
            .equality_pins
            .iter()
            .map(|p| (p.param_index as usize, p.target))
            .filter(|&(i, _)| i < x0.len())
            .collect();

        // The wire carries indices the crate never issued, so a stale or
        // corrupt entity ref reaches us as a plain in-range-looking integer.
        // Constraints that name one are dropped whole: a half-evaluated
        // constraint is worse than an absent one, and the missing-role path
        // already establishes "drop, do not panic" as the contract.
        //
        // A stale ref and an operand whose KIND has no param at a slot its
        // builder reads (a Length on a Point target) are both dropped whole
        // rather than guarded ad hoc per builder: one slice-index panic kills
        // the worker. The second filter keeps residual and Jacobian row counts
        // consistent automatically, since both are computed from this list.
        let survives = |c: &Constraint| {
            c.refs.iter().all(|(_, r)| match r {
                Ref::Entity { index, .. } => input.entity_params_in_range(*index as usize),
                Ref::External { .. } => true,
            }) && c.refs.iter().all(|(_, r)| Self::ref_valid(input, r))
                && Self::operand_kinds_supply_slots(input, c)
        };
        let constraint_wire_indices: Vec<usize> = input
            .constraints
            .iter()
            .enumerate()
            .filter(|(_, c)| survives(c))
            .map(|(i, _)| i)
            .collect();
        let constraints: Vec<&Constraint> = constraint_wire_indices
            .iter()
            .map(|&i| &input.constraints[i])
            .collect();

        let scale = scale::geometry_scale(input, &x0, &constraints);
        let mut problem = Problem {
            entities: &input.entities,
            x0,
            reference,
            constraints,
            constraint_wire_indices,
            pinned_indices,
            equality_pins,
            tangent_contact: HashMap::new(),
            curve_tangent_internal: HashMap::new(),
            axis_extreme: HashMap::new(),
            end_ties: HashMap::new(),
            scale,
            bodies: Bodies::default(),
        };
        problem.build_seed_decisions();
        problem.apply_seed_adjustments(input);
        problem.end_ties = problem.build_end_ties();
        problem
    }

    /// The same problem with every row as its constraint states it.
    pub fn without_end_ties(mut self) -> Self {
        self.end_ties.clear();
        self
    }

    /// Drops every tie that joins nothing on the shape `x`. True when all stay.
    pub fn drop_loose_end_ties(&mut self, x: &[f64]) -> bool {
        let mut ties = std::mem::take(&mut self.end_ties);
        let before = ties.len();
        ties.retain(|_, tie| self.tie_holds(tie, x));
        self.end_ties = ties;
        self.end_ties.len() == before
    }

    /// The decisions that read `x0`: the tangent contacts, the internal/external
    /// branch of each curve/curve tangent, and the case A extreme rows. Rebuilt
    /// after a signed-side seed nudge so every reader sees the seed the solver
    /// actually uses.
    fn build_seed_decisions(&mut self) {
        self.tangent_contact = self.build_tangent_contacts();
        // Curve/curve tangents follow whichever tangency the drawn geometry is
        // nearest; ties go external.
        self.curve_tangent_internal.clear();
        let decided: Vec<((u32, u32), bool)> = self
            .constraints
            .iter()
            .filter(|c| c.kind() == Some(ConstraintKind::Tangent))
            .filter_map(|c| self.tangent_operands(c))
            .filter(|&(first, _, _)| self.kind_of(first) != Kind::Line)
            .map(|(first, second, _)| {
                let (external, internal) = self.curve_tangent_terms(&self.x0, first, second);
                ((first, second), internal.abs() < external.abs())
            })
            .collect();
        self.curve_tangent_internal.extend(decided);
        self.axis_extreme = self.build_axis_extremes();
    }

    /// Bake a signed case A row's side into the seed before any iteration.
    ///
    /// The chord row has a stationary point at the antipode, so a seed that sits
    /// on the far side from the side its sign names cannot cross it. Moving the
    /// seed angle onto the named side is the static form of that decision (no
    /// solve-detect-adjust cycle). The seed is the document's geometry, so the
    /// pin rows, the moved report and the arc-branch rebase all read the same
    /// angle the solve starts from; `reference` stays the authored shape, which
    /// `fixed`/`group` hold (a fixed arc is already incompatible with a signed
    /// extreme dimension).
    fn apply_seed_adjustments(&mut self, input: &Input) {
        let adjustments = self.seed_adjustments();
        if adjustments.is_empty() {
            return;
        }
        for (index, degrees) in adjustments {
            if index < self.x0.len() {
                self.x0[index] = degrees;
            }
        }
        // The nudge can move a leg, so the characteristic length is re-read
        // from the geometry the solve actually starts from (an arc contributes
        // its centre plus radius, so the row itself cannot change it).
        self.scale = scale::geometry_scale(input, &self.x0, &self.constraints);
        self.build_seed_decisions();
    }

    /// Map each tangent operand pair to the contact a direct coincident pins.
    ///
    /// Only a coincident naming both operands counts: a joint reached through
    /// a third entity leaves the body form alone, which is not singular there
    /// because no coincidence row duplicates it. A selector only names a
    /// contact when it is a real line, arc or spline endpoint; the other
    /// operand may be an endpoint (vertex to vertex) or the curve as a locus
    /// (its ref carries no selector).
    fn build_tangent_contacts(&self) -> HashMap<(u32, u32), TangentContact> {
        let mut contacts = HashMap::new();
        let pairs: Vec<(u32, u32)> = self
            .constraints
            .iter()
            .filter(|c| c.kind() == Some(ConstraintKind::Tangent))
            .filter_map(|c| self.tangent_operands(c))
            .map(|(first, second, _)| (first, second))
            .collect();
        for (first, second) in pairs {
            if !matches!(
                (self.kind_of(first), self.kind_of(second)),
                (
                    Kind::Line | Kind::Circle | Kind::Arc | Kind::Spline | Kind::FitSpline,
                    Kind::Line | Kind::Circle | Kind::Arc | Kind::Spline | Kind::FitSpline
                )
            ) {
                continue;
            }
            let Some(contact) = Self::tangent_contact_between(
                self.entities,
                self.constraints.iter().copied(),
                first,
                second,
            ) else {
                continue;
            };
            contacts.insert((first, second), contact);
        }
        contacts
    }

    /// The contact a direct coincident pins between two curve operands, if any.
    ///
    /// Static because the survivors gate runs before `Problem` exists and must
    /// judge a spline tangent by the same contact shape the residual reads. The
    /// gate sees the raw input constraints and the builder the surviving ones;
    /// a coincident naming a dropped row pins nothing either way.
    /// A spline side must be its `Start` or `End`, or its locus against a line
    /// endpoint (`spline_contact_ok` judges which shape a pair accepts); a
    /// circle contributes its locus, an arc an endpoint or its locus.
    fn tangent_contact_between<'c>(
        entities: &[Entity],
        constraints: impl IntoIterator<Item = &'c Constraint>,
        first: u32,
        second: u32,
    ) -> Option<TangentContact> {
        let first_kind = entities.get(first as usize)?.kind;
        let second_kind = entities.get(second as usize)?.kind;
        constraints.into_iter().find_map(|c| {
            if c.kind() != Some(ConstraintKind::Coincident) {
                return None;
            }
            let (a, b) = (c.ref_for(RefRole::A)?, c.ref_for(RefRole::B)?);
            let (
                Ref::Entity {
                    index: a_idx,
                    point: a_pt,
                },
                Ref::Entity {
                    index: b_idx,
                    point: b_pt,
                },
            ) = (a, b)
            else {
                return None;
            };
            let (p_first, p_second) = if (a_idx, b_idx) == (first, second) {
                (a_pt, b_pt)
            } else if (a_idx, b_idx) == (second, first) {
                (b_pt, a_pt)
            } else {
                return None;
            };
            let first_ep = Self::endpoint_selector(first_kind, p_first);
            let second_ep = Self::endpoint_selector(second_kind, p_second);
            // A contact needs a real endpoint on one side and either another
            // endpoint or a locus on the other. A present non-endpoint (a
            // circle centre, a handle, a fit point) is not a contact: reading it
            // as one made the radial degenerate and the tangent row vanish.
            match (first_ep, second_ep) {
                (Some(selector), Some(other_selector)) => Some(TangentContact {
                    owner: 0,
                    selector,
                    other_selector,
                }),
                (Some(selector), None) if !p_second.is_present() => Some(TangentContact {
                    owner: 0,
                    selector,
                    other_selector: PointSelector::Absent,
                }),
                (None, Some(selector)) if !p_first.is_present() => Some(TangentContact {
                    owner: 1,
                    selector,
                    other_selector: PointSelector::Absent,
                }),
                _ => None,
            }
        })
    }

    /// True when a contact places a spline tangent row. A pair with two
    /// splines needs both ends; a circle or arc partner may be a locus or an
    /// endpoint, and the contact must name the spline's end, because the curve
    /// branch reads the spline's END tangent. A line partner also takes a line
    /// endpoint on the spline locus: the line branch projects that point onto
    /// the spline, which is interior tangency.
    fn spline_contact_ok(first: Kind, second: Kind, contact: &TangentContact) -> bool {
        let sel_first = if contact.owner == 0 {
            contact.selector
        } else {
            contact.other_selector
        };
        let sel_second = if contact.owner == 0 {
            contact.other_selector
        } else {
            contact.selector
        };
        let end = |sel| matches!(sel, PointSelector::Start | PointSelector::End);
        if (first == Kind::Line && is_spline(second)) || (second == Kind::Line && is_spline(first))
        {
            // Every contact shape between a line and a spline places the row:
            // two ends, a spline end on the line body, or a line end on the
            // spline locus. `tangent_contact_between` already refused a
            // spline fit point or handle, and every contact names an end.
            return true;
        }
        let first_ok = !is_spline(first) || end(sel_first);
        let second_ok = !is_spline(second) || end(sel_second);
        let names_spline_end =
            (is_spline(first) && end(sel_first)) || (is_spline(second) && end(sel_second));
        first_ok && second_ok && names_spline_end
    }

    /// The selector when it names a real endpoint of a line, an arc or a
    /// spline; a centre, a locus ref (absent) or a kind with no endpoint is not
    /// one.
    fn endpoint_selector(kind: Kind, selector: PointSelector) -> Option<PointSelector> {
        (matches!(
            kind,
            Kind::Line | Kind::Arc | Kind::Spline | Kind::FitSpline
        ) && matches!(selector, PointSelector::Start | PointSelector::End))
        .then_some(selector)
    }

    /// True when a reference names a slot the entity actually has.
    ///
    /// A fixed-size kind's selectors are validated upstream (the TS vertex-key
    /// predicate) and its param block is large enough for every selector its
    /// builders read, so nothing extra is needed. A `fit_spline` is different:
    /// the fit-point count is authored, `Fit(k)` is positional, and the handles
    /// are optional. A constraint naming `fit9` on a five-point spline, or
    /// `c1` on one without a start handle, is dropped whole here, the same way
    /// a stale entity index is. That is what keeps `point()` free of panics.
    fn ref_valid(input: &Input, r: &Ref) -> bool {
        let Ref::Entity { index, point } = r else {
            return true;
        };
        let Some(entity) = input.entities.get(*index as usize) else {
            return false;
        };
        if entity.kind != Kind::FitSpline {
            return true;
        }
        let Ok(layout) = ParamLayout::from_wire(entity.param_count, entity.flags) else {
            return false;
        };
        match *point {
            PointSelector::Absent | PointSelector::Start | PointSelector::End => true,
            PointSelector::Fit(k) => {
                let k = k as usize;
                k >= 1 && k + 1 < layout.points
            }
            PointSelector::C1 => layout.handle_start,
            PointSelector::C2 => layout.handle_end,
            _ => false,
        }
    }

    /// Kind-aware counterpart to the range filter above. A well-formed
    /// constraint can still name an operand whose kind has no param at a slot
    /// its builder indexes (a Length targeting a Point, say); `decode_input`
    /// accepts such payloads verbatim from postMessage, and one slice-index
    /// panic kills the whole worker. The constraint is dropped whole, exactly
    /// like a stale reference, so residual and Jacobian row counts (analytic
    /// and finite-difference alike) stay consistent automatically: both are
    /// computed from this filtered list only. Slot requirements are
    /// transcribed from each `r_*` builder; eligible kinds keep their exact
    /// previous behavior.
    fn operand_kinds_supply_slots(input: &Input, c: &Constraint) -> bool {
        let Some(kind) = c.kind() else { return true };
        // Absent optional roles default to eligible: their builders already
        // contribute no rows for them. An external ref resolves through
        // `point()` or contributes nothing, so `ref_kind` reports it as `None`
        // and it never satisfies an entity-kind check.
        let kind_ok = |role: RefRole, pred: fn(Kind) -> bool| {
            c.ref_for(role)
                .is_none_or(|r| ref_kind(input, &r).is_some_and(pred))
        };
        let is_line = |k: Kind| k == Kind::Line;
        match kind {
            ConstraintKind::Horizontal | ConstraintKind::Vertical => {
                // The a/b form compares points resolved through `point()` for
                // every kind; only the bare-entity form reads endpoints
                // straight out of the param block.
                if c.ref_for(RefRole::A).is_some() && c.ref_for(RefRole::B).is_some() {
                    true
                } else {
                    kind_ok(RefRole::Target, is_line)
                }
            }
            // The length, angle and line-distance builders read slots 0..4 as a
            // line's endpoints. An arc (5 params) or spline (8) has enough slots
            // but the wrong meaning for them, so the kind must be checked, not
            // just the count.
            ConstraintKind::Length => kind_ok(RefRole::Target, is_line),
            ConstraintKind::Radius | ConstraintKind::Diameter => kind_ok(RefRole::Target, is_curve),
            // A named point of a line is not the line: the builder reads the
            // whole entity and would measure to the line that owns the point.
            ConstraintKind::LineDistance => {
                kind_ok(RefRole::A, is_line)
                    && !matches!(
                        c.ref_for(RefRole::A),
                        Some(Ref::Entity { point, .. }) if point.is_present()
                    )
            }
            ConstraintKind::Angle => kind_ok(RefRole::A, is_line) && kind_ok(RefRole::B, is_line),
            ConstraintKind::Midpoint => kind_ok(RefRole::Line, is_line),
            ConstraintKind::Tangent => {
                // Reproduce the builder's operand pairing: explicit line/arc
                // roles win, otherwise the A/B pair ordered line-kind-first.
                let pair = match (c.ref_for(RefRole::Line), c.ref_for(RefRole::Arc)) {
                    (Some(lr), Some(ar)) => Some((lr, ar)),
                    _ => match (c.ref_for(RefRole::A), c.ref_for(RefRole::B)) {
                        (Some(a), Some(b)) if ref_kind(input, &a) != Some(Kind::Line) => {
                            Some((b, a))
                        }
                        (Some(a), Some(b)) => Some((a, b)),
                        _ => None,
                    },
                };
                match pair {
                    // A leading line takes the line paths, which gate the
                    // second operand's kind themselves and never index past
                    // it. A spline there has no free form: the row needs an
                    // end named on the tangent or a coincident contact (an
                    // end, or a line endpoint on the spline locus), otherwise
                    // nothing says where the line meets the curve.
                    Some((lr, ar)) if ref_kind(input, &lr) == Some(Kind::Line) => {
                        let Some(kb) = ref_kind(input, &ar).filter(|&k| is_spline(k)) else {
                            return true;
                        };
                        let (Ref::Entity { index: a, .. }, Ref::Entity { index: b, point }) =
                            (&lr, &ar)
                        else {
                            return false;
                        };
                        matches!(point, PointSelector::Start | PointSelector::End)
                            || Self::tangent_contact_between(
                                &input.entities,
                                input.constraints.iter(),
                                *a,
                                *b,
                            )
                            .is_some_and(|contact| {
                                Self::spline_contact_ok(Kind::Line, kb, &contact)
                            })
                    }
                    // Otherwise both operands feed the centers/radii curve
                    // branch, which reads each radius at slot 2. An ellipse or
                    // spline has that slot but it is not a radius.
                    Some((lr, ar)) => {
                        let (ka, kb) = (ref_kind(input, &lr), ref_kind(input, &ar));
                        let (Some(ka), Some(kb)) = (ka, kb) else {
                            return false;
                        };
                        // An explicit swapped line/arc role pair lands here with
                        // the real line in the arc slot; the curve branch would
                        // read its first params as a centre and radius.
                        if ka == Kind::Line || kb == Kind::Line {
                            return false;
                        }
                        if !tangent_pair_kinds_admitted(ka, kb) {
                            return false;
                        }
                        // A spline has no free tangent form: it needs the
                        // coincident that pins its end. Without one the row
                        // would be a curve-to-curve closest-point solve that
                        // no authored profile asks for, so the constraint is
                        // dropped (the host names the shared-endpoint rule).
                        if !is_spline(ka) && !is_spline(kb) {
                            return true;
                        }
                        let (Ref::Entity { index: a, .. }, Ref::Entity { index: b, .. }) =
                            (&lr, &ar)
                        else {
                            return false;
                        };
                        Self::tangent_contact_between(
                            &input.entities,
                            input.constraints.iter(),
                            *a,
                            *b,
                        )
                        .is_some_and(|contact| Self::spline_contact_ok(ka, kb, &contact))
                    }
                    None => true,
                }
            }
            ConstraintKind::Normal => {
                let (Some(a), Some(b)) = (c.ref_for(RefRole::A), c.ref_for(RefRole::B)) else {
                    return true;
                };
                let (ka, kb) = (ref_kind(input, &a), ref_kind(input, &b));
                if ka == Some(Kind::Line) && kb == Some(Kind::Line) {
                    return true;
                }
                // Mixed form: exactly one operand must be the line, read as
                // endpoints, and the other a curve with a contact normal. Two
                // curves would read one of them as a line's endpoints. A fit
                // spline qualifies through `fit_spline_normal`; omitting it
                // dropped the constraint before the solve even though
                // `r_normal` has an arm for it.
                let curve = if ka == Some(Kind::Line) {
                    kb
                } else if kb == Some(Kind::Line) {
                    ka
                } else {
                    return false;
                };
                matches!(
                    curve,
                    Some(Kind::Circle | Kind::Arc | Kind::Ellipse | Kind::Spline | Kind::FitSpline)
                )
            }
            // Concentric equates the first two params of both operands, which
            // are a centre only for these kinds; on a line or spline they are
            // its start point.
            ConstraintKind::Concentric => {
                let has_center = |k: Kind| matches!(k, Kind::Circle | Kind::Arc | Kind::Ellipse);
                kind_ok(RefRole::A, has_center) && kind_ok(RefRole::B, has_center)
            }
            // Parallel, equal-length and radius-difference gate their own
            // kinds in their builders; coincident and the point-distance
            // family resolve all operands through `point()` and are safe for
            // every kind.
            _ => true,
        }
    }

    /// Put every solved arc's angles back on the branch the user authored.
    ///
    /// The arc's sweep is not a parameter: the document reads it as "CCW from
    /// angle_start to angle_end", so two spellings differing by a whole turn
    /// describe the same curve but not the same arc. A cold solve may land a
    /// solved angle a turn away from the authored one (the residual is
    /// periodic in it, so nothing in the system objects), and a consumer that
    /// reads the raw pair then sees a different branch. Adding whole turns
    /// moves no point, so this can always be applied: each angle takes the
    /// representative within half a turn of what the user wrote. A solve that
    /// genuinely moved the endpoint is untouched in its sweep: the shift is
    /// the same curve, only spelled on the authored branch.
    pub fn rebase_arc_branches(&self, x: &mut [f64]) {
        for entity in self.entities {
            if entity.kind != Kind::Arc {
                continue;
            }
            let off = entity.param_offset;
            if off + entity.param_count > x.len().min(self.x0.len()) {
                continue;
            }
            for slot in [off + 3, off + 4] {
                let (authored, solved) = (self.x0[slot], x[slot]);
                if !authored.is_finite() || !solved.is_finite() {
                    continue;
                }
                x[slot] = solved + ((authored - solved) / 360.0).round() * 360.0;
            }
        }
    }

    fn kind_of(&self, index: u32) -> Kind {
        self.entities[index as usize].kind
    }

    fn offset_of(&self, index: u32) -> usize {
        self.entities[index as usize].param_offset
    }

    /// The entity's own param count (variable for `fit_spline`).
    fn param_count_of(&self, index: u32) -> usize {
        self.entities[index as usize].param_count
    }

    /// The fit-spline layout of an entity, or `None` for any other kind.
    fn fit_layout(&self, index: u32) -> Option<ParamLayout> {
        let entity = self.entities.get(index as usize)?;
        if entity.kind != Kind::FitSpline {
            return None;
        }
        ParamLayout::from_wire(entity.param_count, entity.flags).ok()
    }

    /// Rebuild the interpolated curve from the current iterate. The solver
    /// floors a coincident chord span at the resolution so a degenerate input
    /// stays finite; authoring and the area builder refuse it instead.
    fn fit_spline(&self, x: &[f64], index: u32) -> Option<FitSpline> {
        let layout = self.fit_layout(index)?;
        let (points, handle_start, handle_end) = split_params(self.params(x, index), layout);
        FitSpline::with_min_span(&points, handle_start, handle_end, resolution(self.scale)).ok()
    }

    /// The flat param slice of one entity.
    fn params<'x>(&self, x: &'x [f64], index: u32) -> &'x [f64] {
        let off = self.offset_of(index);
        let size = self.param_count_of(index);
        &x[off..off + size]
    }

    /// Resolve a reference to a 2D point.
    fn point(&self, x: &[f64], r: Ref) -> P2 {
        match r {
            Ref::External { x: ex, y: ey } => [ex, ey],
            Ref::Entity { index, point } => {
                let ep = self.params(x, index);
                match self.kind_of(index) {
                    Kind::Line => {
                        if point == PointSelector::End {
                            [ep[2], ep[3]]
                        } else {
                            [ep[0], ep[1]]
                        }
                    }
                    Kind::Circle => [ep[0], ep[1]],
                    Kind::Arc => {
                        if point == PointSelector::Center {
                            [ep[0], ep[1]]
                        } else {
                            let (cx, cy, rad) = (ep[0], ep[1], ep[2]);
                            let a_deg = if point == PointSelector::End {
                                ep[4]
                            } else {
                                ep[3]
                            };
                            let a = a_deg.to_radians();
                            [cx + rad * a.cos(), cy + rad * a.sin()]
                        }
                    }
                    Kind::Point => [ep[0], ep[1]],
                    // Ellipse: center by default; the 4 axis endpoints resolve
                    // from (a, b, theta) so a point_distance to the center pins
                    // the major/minor radius. ep = [cx, cy, a, b, theta_deg].
                    Kind::Ellipse => {
                        let (cx, cy, a, b) = (ep[0], ep[1], ep[2], ep[3]);
                        let theta = ep[4].to_radians();
                        let (ct, st) = (theta.cos(), theta.sin());
                        match point {
                            PointSelector::Major => [cx + a * ct, cy + a * st],
                            PointSelector::MajorNeg => [cx - a * ct, cy - a * st],
                            PointSelector::Minor => [cx - b * st, cy + b * ct],
                            PointSelector::MinorNeg => [cx + b * st, cy - b * ct],
                            _ => [cx, cy],
                        }
                    }
                    // Spline: start is P1, end is P4, C1/C2 the off-curve control
                    // points P2/P3; any other selector resolves to the curve
                    // midpoint B(0.5). ep = [x1,y1, x2,y2, x3,y3, x4,y4].
                    Kind::Spline => match point {
                        PointSelector::Start => [ep[0], ep[1]],
                        PointSelector::End => [ep[6], ep[7]],
                        PointSelector::C1 => [ep[2], ep[3]],
                        PointSelector::C2 => [ep[4], ep[5]],
                        _ => bezier_eval(ep, 0.5),
                    },
                    // Fit spline: the fit points are params 0..2N, then the
                    // optional handles. `Fit(k)` is an interior point; the
                    // filter in `ref_valid` guarantees k is in range and that a
                    // handle selector has a handle.
                    Kind::FitSpline => {
                        let layout = self.fit_layout(index).unwrap_or(ParamLayout {
                            points: 0,
                            handle_start: false,
                            handle_end: false,
                        });
                        let (points, handle_start, handle_end) =
                            split_params(self.params(x, index), layout);
                        match point {
                            PointSelector::Start => points[0],
                            PointSelector::End => points[layout.points - 1],
                            PointSelector::Fit(k) => points[(k as usize).min(layout.points - 1)],
                            PointSelector::C1 => handle_start.unwrap_or(points[0]),
                            PointSelector::C2 => handle_end.unwrap_or(points[layout.points - 1]),
                            _ => self
                                .fit_spline(x, index)
                                .map(|fit| {
                                    fit.eval(
                                        0.5 * (fit.knots()[0] + fit.knots()[fit.point_count() - 1]),
                                    )
                                })
                                .unwrap_or(points[0]),
                        }
                    }
                }
            }
        }
    }

    /// Unit radius direction at a contact point. Both circles and arcs measure
    /// the radial from the centre to the ACTUAL contact: an arc's start/end
    /// angle params describe its own endpoints, not wherever a pinned line foot
    /// happens to sit, so keying the direction off them ignored the contact.
    fn radius_dir(&self, x: &[f64], arc_index: u32, arc_point: PointSelector, contact: P2) -> P2 {
        let ep = self.params(x, arc_index);
        let rv = [contact[0] - ep[0], contact[1] - ep[1]];
        let rn = (rv[0] * rv[0] + rv[1] * rv[1]).sqrt();
        if rn > 1e-10 {
            return [rv[0] / rn, rv[1] / rn];
        }
        // Degenerate fallback: the contact collapsed onto the centre. An arc
        // can still name a parametric radial from its endpoint angles; a
        // circle has no such params and degrades to a zero-direction row.
        if self.kind_of(arc_index) == Kind::Arc {
            let a_deg = if arc_point == PointSelector::End {
                ep[4]
            } else {
                ep[3]
            };
            let a = a_deg.to_radians();
            return [a.cos(), a.sin()];
        }
        [0.0, 0.0]
    }

    /// Evaluate the full stacked residual vector for `x`: every constraint's
    /// rows in order, then the pinned-mask rows, then the equality-pin rows.
    pub fn residuals(&self, x: &[f64]) -> Vec<f64> {
        self.residuals_of(&self.every_row(), x)
    }

    /// `residuals` restricted to one selection of rows.
    pub fn residuals_of(&self, select: &RowSet, x: &[f64]) -> Vec<f64> {
        let mut r: Vec<f64> = Vec::new();
        for &ci in &select.constraints {
            let wire = self.constraint_wire_indices[ci];
            self.residual_one_at(wire, self.constraints[ci], x, &mut r);
        }
        for &i in &select.pinned {
            r.push(x[i] - self.x0[i]);
        }
        for &(i, target) in &select.equality_pins {
            r.push(x[i] - target);
        }
        r
    }

    /// Every row of the problem as a selection.
    pub fn every_row(&self) -> RowSet {
        RowSet {
            constraints: (0..self.constraints.len()).collect(),
            pinned: self.pinned_indices.clone(),
            equality_pins: self.equality_pins.clone(),
        }
    }

    /// Residual rows of a single constraint, looked up by identity in the
    /// surviving set. A caller holding a constraint from elsewhere (a fixture)
    /// has no wire index: no extreme row applies to it, which is the conservative
    /// reading.
    pub fn residual_one(&self, c: &Constraint, x: &[f64], r: &mut Vec<f64>) {
        // Only these kinds read their wire index. The finite-difference rows
        // come through here once per perturbed param, so the scan is not free.
        let wire = match c.kind() {
            Some(
                ConstraintKind::PointDistanceX
                | ConstraintKind::PointDistanceY
                | ConstraintKind::Group,
            ) => self.wire_of(c),
            Some(ConstraintKind::Coincident) if self.has_end_ties() => self.wire_of(c),
            _ => None,
        };
        self.residual_one_at(wire.unwrap_or(usize::MAX), c, x, r);
    }

    /// The wire index of a surviving constraint, by identity.
    fn wire_of(&self, c: &Constraint) -> Option<usize> {
        self.constraints
            .iter()
            .position(|kept| std::ptr::eq(*kept, c))
            .map(|ci| self.constraint_wire_indices[ci])
    }

    /// `residual_one` with the wire index the row layout already knows, so the
    /// case A row swap does not need a scan per evaluation.
    fn residual_one_at(&self, wire: usize, c: &Constraint, x: &[f64], r: &mut Vec<f64>) {
        let Some(kind) = c.kind() else { return };
        if let Some(tie) = self.end_ties.get(&wire) {
            return self.r_end_tie(tie, x, r);
        }
        match kind {
            ConstraintKind::Horizontal => self.r_axis_aligned(c, x, r, true),
            ConstraintKind::Vertical => self.r_axis_aligned(c, x, r, false),
            ConstraintKind::Length => self.r_length(c, x, r),
            ConstraintKind::Radius => self.r_radius(c, x, r),
            ConstraintKind::Diameter => self.r_diameter(c, x, r),
            ConstraintKind::LineDistance => self.r_line_distance(c, x, r),
            ConstraintKind::Coincident => self.r_coincident(c, x, r),
            ConstraintKind::Normal => self.r_normal(c, x, r),
            ConstraintKind::Parallel => self.r_parallel(c, x, r),
            ConstraintKind::Angle => self.r_angle(c, x, r),
            ConstraintKind::Tangent => self.r_tangent(c, x, r),
            ConstraintKind::EqualLength => self.r_equal_length(c, x, r),
            ConstraintKind::PointDistance => self.r_point_distance(c, x, r),
            ConstraintKind::PointDistanceX => self.r_point_distance_axis_at(wire, c, x, r, 0),
            ConstraintKind::PointDistanceY => self.r_point_distance_axis_at(wire, c, x, r, 1),
            ConstraintKind::Midpoint => self.r_midpoint(c, x, r),
            ConstraintKind::Concentric => self.r_concentric(c, x, r),
            ConstraintKind::Fixed => self.r_fixed(c, x, r),
            ConstraintKind::RadiusDifference => self.r_radius_difference(c, x, r),
            ConstraintKind::Group => match self.membership(wire) {
                None => self.r_group(c, x, r),
                Some(Membership::Absorbed(_)) => {}
                Some(Membership::Held(body)) => self.r_held(c, body, x, r),
            },
        }
    }

    /// One constraint's rows as a selection.
    pub fn only(&self, ci: usize) -> RowSet {
        RowSet {
            constraints: vec![ci],
            ..RowSet::default()
        }
    }

    pub fn entities(&self) -> &[Entity] {
        self.entities
    }

    /// The param block of an entity, or `None` for a stale one whose block does
    /// not fit the buffer.
    pub fn entity_block(&self, index: usize) -> Option<std::ops::Range<usize>> {
        let entity = self.entities.get(index)?;
        let end = entity.param_offset.checked_add(entity.param_count)?;
        (end <= self.x0.len()).then_some(entity.param_offset..end)
    }

    /// The geometry of the last hard solve, which a drag's seed starts from.
    pub fn reference(&self) -> &[f64] {
        &self.reference
    }

    /// The constraints that survived filtering, in residual-row order.
    pub fn constraints(&self) -> &[&'a Constraint] {
        &self.constraints
    }

    /// Wire index (`Input::constraints` position) of each surviving constraint,
    /// in residual-row order. Parallel to `constraints`.
    pub fn constraint_wire_indices(&self) -> &[usize] {
        &self.constraint_wire_indices
    }

    /// True when the ref denotes a single point: an external reference, an
    /// entity with an explicit point selector, or a Point-kind entity.
    fn ref_is_point(&self, r: &Ref) -> bool {
        match r {
            Ref::External { .. } => true,
            Ref::Entity { point, index } => {
                point.is_present() || self.kind_of(*index) == Kind::Point
            }
        }
    }

    /// The indices of both operands when each is a whole line, no point named.
    /// Only such a pair has two directions to hold parallel, so the residual,
    /// the Jacobian and the row classes all ask here.
    fn whole_line_pair(&self, a: &Ref, b: &Ref) -> Option<(u32, u32)> {
        let whole_line = |r: &Ref| match r {
            Ref::Entity { index, point }
                if !point.is_present() && self.kind_of(*index) == Kind::Line =>
            {
                Some(*index)
            }
            _ => None,
        };
        Some((whole_line(a)?, whole_line(b)?))
    }
}
