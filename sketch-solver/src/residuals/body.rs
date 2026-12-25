//! A Group solved as one rigid body.
//!
//! The wire states a group as one row set per member, held to the anchor. As
//! equations that is four rows and four unknowns per line for a set that can
//! only move three ways, and every dense step of the solve is cubic in it: a
//! DXF import of 2500 lines never finished. Here the whole-entity members of a
//! group stop having unknowns of their own. The body has two shifts and, when
//! the wire names a carrier for it, a turn; each member param is computed from
//! them and from the reference shape.
//!
//! The candidate vector grows instead of changing: the entity params keep their
//! offsets and the body unknowns follow behind them. Every residual builder
//! reads entity params exactly as before, and only the chain rule
//! ([`Problem::chain`]) knows that some of those params have no column.
//!
//! The first group that names an entity whole owns it. Whatever else a group
//! names (a lone point, an entity another group already owns) keeps its rows,
//! measured against the body instead of against the anchor and carrier.

use super::misc::{anchor_is_first_pair, group_coord_count, is_angle_param, wrap180, GroupCarrier};
use super::rows::{param_class, RowClass};
use super::{Problem, P2};
use crate::constraints::{Constraint, ConstraintKind, Ref, RefRole};
use crate::tolerance::contract_positional;
use crate::DEG2RAD;
use solver_core::lm::Swing;
use solver_core::sparse::SparseRow;
use std::collections::HashSet;

/// What the body motion does to one member param.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Role {
    /// The x or y of a point at this reference offset from the body centre.
    X(P2),
    Y(P2),
    /// A degree-valued slot, which gains the turn.
    Angle,
    /// A length the body holds.
    Held,
}

/// How a wire group constraint takes part in its body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Membership {
    /// The body computes the member's params: no row is left to solve.
    Absorbed(usize),
    /// The member keeps its own unknowns and is held by rows to the body.
    Held(usize),
}

impl Membership {
    pub fn body(self) -> usize {
        match self {
            Membership::Absorbed(body) | Membership::Held(body) => body,
        }
    }
}

/// One group's rigid body.
pub(super) struct Body {
    /// Offset of the first unknown in the extended candidate vector: shift x,
    /// shift y, then the turn when there is one.
    slot: usize,
    turns: bool,
    /// The weighted centroid of the members' reference points. Turning about
    /// it is what makes the summed member moves separate into a shift part and
    /// a turn part, so one price per unknown says what the member rows said.
    centre: P2,
    /// World length per radian of the turn unknown: how far a turn carries the
    /// members, or the farthest held point when that is more.
    lever: f64,
    /// The seed anchor's price of one unit of shift: the sum of the member
    /// weights it stands for.
    price: f64,
    /// The seed anchor's price of one radian of turn. Zero when the members do
    /// not move on a turn: the frame of such a group is a held point, which
    /// keeps params and an anchor of its own.
    turn_price: f64,
    /// The share of the turn's price that comes from points, whose anchor
    /// measures chords; the rest comes from degree slots.
    chords: f64,
    /// Every member param the body computes.
    params: Vec<usize>,
    /// The members held to the body by rows.
    held: Vec<Ref>,
}

impl Body {
    fn unknowns(&self) -> usize {
        if self.turns {
            3
        } else {
            2
        }
    }
}

/// Where a body stands at one candidate.
#[derive(Clone, Copy)]
struct Pose {
    shift: P2,
    turn: f64,
    cos: f64,
    sin: f64,
    /// `cos - 1`, formed without cancellation: a body at rest must return its
    /// reference coordinates to the bit.
    cos_less_one: f64,
}

impl Pose {
    fn of(body: &Body, x: &[f64]) -> Pose {
        let turn = if body.turns {
            x[body.slot + 2] / body.lever
        } else {
            0.0
        };
        let (sin, cos) = turn.sin_cos();
        let half = (0.5 * turn).sin();
        Pose {
            shift: [x[body.slot], x[body.slot + 1]],
            turn,
            cos,
            sin,
            cos_less_one: -2.0 * half * half,
        }
    }

    /// How far the body carries a point at reference offset `v` from its centre.
    fn travel(self, v: P2) -> P2 {
        [
            self.shift[0] + self.cos_less_one * v[0] - self.sin * v[1],
            self.shift[1] + self.sin * v[0] + self.cos_less_one * v[1],
        ]
    }

    /// The derivative of `travel` with respect to the turn in radians.
    fn turn_rate(self, v: P2) -> P2 {
        [
            -self.sin * v[0] - self.cos * v[1],
            self.cos * v[0] - self.sin * v[1],
        ]
    }
}

/// The bodies of a problem and who owns which param. Empty in the row form.
#[derive(Default)]
pub(super) struct Bodies {
    list: Vec<Body>,
    /// Wire index of a group constraint -> its part in a body. A group without
    /// a body (only points, or no usable frame) has no entry.
    wires: std::collections::HashMap<usize, Membership>,
    /// Param index -> owning body and what the body does to it.
    owned: Vec<Option<(usize, Role)>>,
}

impl Problem<'_> {
    /// Replace every group that can be one with its body. `weight` is the seed
    /// anchor's weight on one entity param; a body sums it over its members, so
    /// a group and a free entity keep trading moves the way their rows did.
    pub(super) fn form_bodies(&mut self, weight: &dyn Fn(usize) -> f64) {
        self.bodies.owned = vec![None; self.x0.len()];
        let mut first = 0;
        while first < self.constraints.len() {
            let end = self.group_run_end(first);
            if end > first {
                self.form_body(first..end, weight);
            }
            first = end.max(first + 1);
        }
    }

    /// One past the last row of the document group whose rows start at `first`:
    /// the host lowers a group to consecutive rows that share one anchor and
    /// one carrier. `first` itself when no group starts there.
    fn group_run_end(&self, first: usize) -> usize {
        let frame = |ci: usize| {
            let c = self.constraints.get(ci)?;
            (c.kind() == Some(ConstraintKind::Group)).then(|| {
                (
                    c.ref_for(RefRole::A),
                    c.ref_for(RefRole::B),
                    c.ref_for(RefRole::Arc),
                )
            })
        };
        let Some(own) = frame(first) else {
            return first;
        };
        let mut end = first + 1;
        while frame(end) == Some(own) {
            end += 1;
        }
        end
    }

    /// Turn one run of group rows into a body, or leave the rows alone.
    fn form_body(&mut self, run: std::ops::Range<usize>, weight: &dyn Fn(usize) -> f64) {
        let Some(turns) = self.run_frame(run.clone()) else {
            return;
        };
        let body = self.bodies.list.len();
        let mut params: Vec<usize> = Vec::new();
        let mut members: HashSet<u32> = HashSet::new();
        for ci in run.clone() {
            let Some(Ref::Entity { index, point }) = self.constraints[ci].ref_for(RefRole::Target)
            else {
                continue;
            };
            let block = self.offset_of(index)..self.offset_of(index) + self.param_count_of(index);
            if point.is_present()
                || members.contains(&index)
                || block.clone().any(|i| self.bodies.owned[i].is_some())
            {
                continue;
            }
            members.insert(index);
            params.extend(block);
        }
        if params.is_empty() {
            return;
        }

        // Points first: they fix the centre the offsets are measured from.
        let mut points: Vec<(usize, f64)> = Vec::new();
        let mut angles: Vec<(usize, f64)> = Vec::new();
        for &index in &members {
            let (kind, size) = (self.kind_of(index), self.param_count_of(index));
            let off = self.offset_of(index);
            let coords = group_coord_count(kind, size);
            points.extend(
                (off..off + coords)
                    .step_by(2)
                    .map(|i| (i, 0.5 * (weight(i) + weight(i + 1)))),
            );
            angles.extend(
                (coords..size)
                    .filter(|&i| is_angle_param(kind, i))
                    .map(|i| (off + i, weight(off + i))),
            );
        }
        // A hash set has no order; the sums below must not depend on that.
        points.sort_unstable_by_key(|&(i, _)| i);
        angles.sort_unstable_by_key(|&(i, _)| i);
        let price: f64 = points.iter().map(|&(_, w)| w).sum();
        let mut centre = [0.0; 2];
        for &(i, w) in &points {
            centre[0] += w * self.reference[i] / price;
            centre[1] += w * self.reference[i + 1] / price;
        }

        let deg = 1.0 / DEG2RAD;
        let angle_price: f64 = angles.iter().map(|&(_, w)| w * deg * deg).sum();
        let mut chord_price = 0.0;
        for &i in &params {
            self.bodies.owned[i] = Some((body, Role::Held));
        }
        for &(i, _) in &angles {
            self.bodies.owned[i] = Some((body, Role::Angle));
        }
        for &(i, w) in &points {
            let v = [
                self.reference[i] - centre[0],
                self.reference[i + 1] - centre[1],
            ];
            chord_price += w * (v[0] * v[0] + v[1] * v[1]);
            self.bodies.owned[i] = Some((body, Role::X(v)));
            self.bodies.owned[i + 1] = Some((body, Role::Y(v)));
        }
        // Members that all sit on the centre and carry no angle do not move
        // when the body turns. The centre is a rounded mean, so they read a
        // distance of a rounding from it, which is no lever.
        let turn_price = angle_price + chord_price;
        let radius = (turn_price / price).sqrt();
        let (turn_price, chords) = if radius > contract_positional() {
            (turn_price, chord_price / turn_price)
        } else {
            (0.0, 0.0)
        };
        let held: Vec<Ref> = run
            .clone()
            .filter_map(|ci| self.constraints[ci].ref_for(RefRole::Target))
            .filter(|r| match r {
                Ref::Entity { index, point } => point.is_present() || !members.contains(index),
                Ref::External { .. } => false,
            })
            .collect();
        let reach = self
            .member_points(&held, &self.reference)
            .iter()
            .map(|p| (p[0] - centre[0]).hypot(p[1] - centre[1]))
            .fold(radius, f64::max);
        self.bodies.list.push(Body {
            slot: self.extended_len(),
            turns,
            centre,
            lever: if reach > contract_positional() {
                reach
            } else {
                1.0
            },
            price,
            turn_price,
            chords,
            params,
            held,
        });
        for ci in run {
            let absorbed = match self.constraints[ci].ref_for(RefRole::Target) {
                Some(Ref::Entity { index, point }) => {
                    !point.is_present() && members.contains(&index)
                }
                _ => false,
            };
            let role = if absorbed {
                Membership::Absorbed(body)
            } else {
                Membership::Held(body)
            };
            self.bodies
                .wires
                .insert(self.constraint_wire_indices[ci], role);
        }
    }

    /// The points of the group members `held` at `x`: the named one, or every
    /// coordinate pair of an entity held whole.
    fn member_points(&self, held: &[Ref], x: &[f64]) -> Vec<P2> {
        let mut out = Vec::new();
        for &member in held {
            let Ref::Entity { index, point } = member else {
                continue;
            };
            if point.is_present() {
                out.push(self.point(x, member));
                continue;
            }
            let off = self.offset_of(index);
            let coords = group_coord_count(self.kind_of(index), self.param_count_of(index));
            out.extend((off..off + coords).step_by(2).map(|i| [x[i], x[i + 1]]));
        }
        out
    }

    /// Whether the body of this run turns, or `None` when the run has no body:
    /// its anchor or carrier is not held by the run itself (the rows would then
    /// tie the members to a point the body does not own), or the reference
    /// carrier pair is too short to show a direction.
    fn run_frame(&self, run: std::ops::Range<usize>) -> Option<bool> {
        let first = self.constraints[run.start];
        let holds = |r: Ref| {
            let Ref::Entity { index: at, point } = r else {
                return false;
            };
            run.clone()
                .any(|ci| match self.constraints[ci].ref_for(RefRole::Target) {
                    Some(Ref::Entity {
                        index,
                        point: named,
                    }) => index == at && (!named.is_present() || named == point),
                    _ => false,
                })
        };
        let anchor = first.ref_for(RefRole::A).filter(|&r| holds(r))?;
        let Some(carrier_ref) = first
            .ref_for(RefRole::B)
            .or_else(|| first.ref_for(RefRole::Arc))
        else {
            return Some(false);
        };
        let carrier = GroupCarrier::of(self, first);
        match carrier {
            // A carrier role the rows cannot read keeps the translation shape.
            None => Some(false),
            Some(_) if !holds(carrier_ref) => None,
            Some(GroupCarrier::Angle { .. }) => Some(true),
            Some(GroupCarrier::Point { at }) => {
                let a = self.point(&self.reference, anchor);
                let p = self.point(&self.reference, at);
                ((p[0] - a[0]).hypot(p[1] - a[1]) > contract_positional()).then_some(true)
            }
        }
    }

    /// Length of the extended candidate vector: entity params, then bodies.
    pub fn extended_len(&self) -> usize {
        self.bodies
            .list
            .last()
            .map_or(self.x0.len(), |b| b.slot + b.unknowns())
    }

    pub fn body_count(&self) -> usize {
        self.bodies.list.len()
    }

    /// The unknowns of one body in the extended vector.
    pub fn body_unknowns(&self, body: usize) -> std::ops::Range<usize> {
        let b = &self.bodies.list[body];
        b.slot..b.slot + b.unknowns()
    }

    /// The body that computes param `i`, when one does.
    pub fn owner_of_param(&self, i: usize) -> Option<usize> {
        self.bodies
            .owned
            .get(i)
            .copied()
            .flatten()
            .map(|(body, _)| body)
    }

    /// The part a wire group constraint plays in a body, `None` in the row form.
    pub fn membership(&self, wire: usize) -> Option<Membership> {
        self.bodies.wires.get(&wire).copied()
    }

    /// Each unknown of a body with the seed anchor's price of one unit of it.
    pub fn body_prices(&self, body: usize) -> Vec<(usize, f64)> {
        let b = &self.bodies.list[body];
        let turn = b.turn_price / (b.lever * b.lever);
        self.body_unknowns(body)
            .map(|i| (i, if i == b.slot + 2 { turn } else { b.price }))
            .collect()
    }

    /// The turn unknown of a body and how the seed anchor prices it.
    pub fn body_swing(&self, body: usize) -> Option<(usize, Swing)> {
        let b = &self.bodies.list[body];
        let swing = Swing {
            lever: b.lever,
            chords: b.chords,
        };
        b.turns.then_some((b.slot + 2, swing))
    }

    /// The extended seed: the entity params, with every body at the pose that
    /// fits its members' seed best. The members' own seeds only differ from the
    /// reference on a drag frame (and after a signed extreme nudge); the fit is
    /// the minimiser of the same weighted sum the member rows were anchored by,
    /// so pulling the body toward it pulls toward the drawn members.
    pub fn extended_seed(&self, weight: &dyn Fn(usize) -> f64) -> Vec<f64> {
        let mut x = self.x0.clone();
        x.resize(self.extended_len(), 0.0);
        for (index, body) in self.bodies.list.iter().enumerate() {
            let at_rest = body.params.iter().all(|&i| self.x0[i] == self.reference[i]);
            // Only a body without a turn of its own reads one off the held points.
            let held_at_rest = body.turn_price > 0.0
                || self.member_points(&body.held, &self.x0)
                    == self.member_points(&body.held, &self.reference);
            if !(at_rest && held_at_rest) {
                let (shift, turn) = self.fit_pose(body, weight);
                x[body.slot] = shift[0];
                x[body.slot + 1] = shift[1];
                if body.turns {
                    x[body.slot + 2] = turn * body.lever;
                }
            }
            self.place_body(index, &mut x);
        }
        x
    }

    /// The weighted least-squares pose of a body over its members' seed.
    fn fit_pose(&self, body: &Body, weight: &dyn Fn(usize) -> f64) -> (P2, f64) {
        let mut shift = [0.0; 2];
        let points = || {
            body.params.iter().filter_map(|&i| match self.role(i) {
                Role::X(v) => Some((i, v, 0.5 * (weight(i) + weight(i + 1)))),
                _ => None,
            })
        };
        for (i, _, w) in points() {
            shift[0] += w * (self.x0[i] - self.reference[i]) / body.price;
            shift[1] += w * (self.x0[i + 1] - self.reference[i + 1]) / body.price;
        }
        if !body.turns {
            return (shift, 0.0);
        }
        let (mut dot, mut cross) = (0.0, 0.0);
        let mut turn_with = |v: P2, seen: P2, w: f64| {
            let u = [
                seen[0] - body.centre[0] - shift[0],
                seen[1] - body.centre[1] - shift[1],
            ];
            dot += w * (v[0] * u[0] + v[1] * u[1]);
            cross += w * (v[0] * u[1] - v[1] * u[0]);
        };
        if body.turn_price > 0.0 {
            for (i, v, w) in points() {
                turn_with(v, [self.x0[i], self.x0[i + 1]], w);
            }
        } else {
            // The members show no turn, so the drawn held points name it.
            let drawn = self.member_points(&body.held, &self.reference);
            let seen = self.member_points(&body.held, &self.x0);
            for (p, s) in drawn.into_iter().zip(seen) {
                turn_with([p[0] - body.centre[0], p[1] - body.centre[1]], s, 1.0);
            }
        }
        let (arm, towards) = (dot.hypot(cross), cross.atan2(dot));
        // The degree slots pull linearly while the points pull like a pendulum,
        // so the two are balanced by a short Newton iteration. A turn of the
        // points names the branch each angle is read on.
        let deg = 1.0 / DEG2RAD;
        let angles: Vec<(f64, f64)> = body
            .params
            .iter()
            .filter(|&&i| self.role(i) == Role::Angle)
            .map(|&i| {
                let off = wrap180(self.x0[i] - self.reference[i] - towards * deg) * DEG2RAD;
                (weight(i) * deg * deg, towards + off)
            })
            .collect();
        let mut turn = towards;
        for _ in 0..8 {
            let mut slope = arm * (turn - towards).sin();
            let mut curve = arm * (turn - towards).cos().max(0.0);
            for &(k, want) in &angles {
                slope += k * (turn - want);
                curve += k;
            }
            if curve <= 0.0 {
                break;
            }
            turn -= slope / curve;
        }
        (shift, turn)
    }

    fn role(&self, i: usize) -> Role {
        self.bodies.owned[i].map_or(Role::Held, |(_, role)| role)
    }

    /// Write the member params a body's unknowns imply into `x`.
    pub fn place_body(&self, body: usize, x: &mut [f64]) {
        let b = &self.bodies.list[body];
        let pose = Pose::of(b, x);
        for &i in &b.params {
            x[i] = self.reference[i] + self.param_travel(self.role(i), pose);
        }
    }

    fn param_travel(&self, role: Role, pose: Pose) -> f64 {
        match role {
            Role::X(v) => pose.travel(v)[0],
            Role::Y(v) => pose.travel(v)[1],
            Role::Angle => pose.turn / DEG2RAD,
            Role::Held => 0.0,
        }
    }

    /// `d(param)/d(body unknown)` as extended columns, for one role.
    fn role_columns(&self, body: &Body, role: Role, pose: Pose) -> Vec<(usize, f64)> {
        let mut out = Vec::with_capacity(2);
        match role {
            Role::X(_) => out.push((body.slot, 1.0)),
            Role::Y(_) => out.push((body.slot + 1, 1.0)),
            Role::Angle | Role::Held => {}
        }
        if body.turns {
            let rate = match role {
                Role::X(v) => pose.turn_rate(v)[0],
                Role::Y(v) => pose.turn_rate(v)[1],
                Role::Angle => 1.0 / DEG2RAD,
                Role::Held => 0.0,
            };
            if rate != 0.0 {
                out.push((body.slot + 2, rate / body.lever));
            }
        }
        out
    }

    /// How param `i` moves with the unknowns at `x`: its body's columns when a
    /// body computes it, its own column otherwise.
    pub fn param_columns(&self, x: &[f64], i: usize) -> Vec<(usize, f64)> {
        match self.bodies.owned.get(i).copied().flatten() {
            Some((body, role)) => {
                let body = &self.bodies.list[body];
                self.role_columns(body, role, Pose::of(body, x))
            }
            None => vec![(i, 1.0)],
        }
    }

    /// A row over entity params as a row over the unknowns: the chain rule
    /// through every body for which `through` says so.
    pub fn chain(&self, x: &[f64], row: &SparseRow, through: &dyn Fn(usize) -> bool) -> SparseRow {
        let touches = |i| self.owner_of_param(i).is_some_and(through);
        if !row.iter().any(|&(i, _)| touches(i)) {
            return row.clone();
        }
        let mut out: SparseRow = Vec::new();
        for &(i, v) in row {
            if touches(i) {
                out.extend(
                    self.param_columns(x, i)
                        .into_iter()
                        .map(|(col, d)| (col, v * d)),
                );
            } else {
                out.push((i, v));
            }
        }
        out.sort_unstable_by_key(|&(col, _)| col);
        out.dedup_by(|next, kept| {
            let same = next.0 == kept.0;
            if same {
                kept.1 += next.1;
            }
            same
        });
        out
    }

    /// The rows of a held member: where it is, less where the body puts its
    /// reference. A point gives its coordinate pair, a whole entity one row per
    /// param. Nothing is left out for the anchor or the carrier: the body has
    /// unknowns of its own, so those two are ordinary held points here.
    pub(super) fn r_held(&self, c: &Constraint, body: usize, x: &[f64], r: &mut Vec<f64>) {
        let Some(member) = c.ref_for(RefRole::Target) else {
            return;
        };
        let Ref::Entity { index, point } = member else {
            return;
        };
        let body = &self.bodies.list[body];
        let pose = Pose::of(body, x);
        if point.is_present() {
            let (now, held) = (self.point(x, member), self.point(&self.reference, member));
            let travel = pose.travel([held[0] - body.centre[0], held[1] - body.centre[1]]);
            r.push(now[0] - held[0] - travel[0]);
            r.push(now[1] - held[1] - travel[1]);
            return;
        }
        for (i, role) in self.held_roles(index, body) {
            let off = x[i] - self.reference[i] - self.param_travel(role, pose);
            r.push(if role == Role::Angle {
                wrap180(off)
            } else {
                off
            });
        }
    }

    /// The analytic rows of `r_held`, over entity params and body unknowns.
    pub(super) fn jac_held(
        &self,
        c: &Constraint,
        body: usize,
        x: &[f64],
        rows: &mut Vec<SparseRow>,
    ) {
        let Some(member) = c.ref_for(RefRole::Target) else {
            return;
        };
        let Ref::Entity { index, point } = member else {
            return;
        };
        let body = &self.bodies.list[body];
        let pose = Pose::of(body, x);
        let less_body = |own: SparseRow, role: Role| {
            let mut row = own;
            row.extend(
                self.role_columns(body, role, pose)
                    .into_iter()
                    .map(|(col, d)| (col, -d)),
            );
            row
        };
        if point.is_present() {
            let held = self.point(&self.reference, member);
            let v = [held[0] - body.centre[0], held[1] - body.centre[1]];
            let own = self.point_jac(x, member);
            let axis = |pick: fn(&(usize, f64, f64)) -> f64| -> SparseRow {
                let mut row: SparseRow = own.iter().map(|e| (e.0, pick(e))).collect();
                row.retain(|&(_, d)| d != 0.0);
                row.sort_unstable_by_key(|&(col, _)| col);
                row
            };
            rows.push(less_body(axis(|e| e.1), Role::X(v)));
            rows.push(less_body(axis(|e| e.2), Role::Y(v)));
            return;
        }
        for (i, role) in self.held_roles(index, body) {
            rows.push(less_body(vec![(i, 1.0)], role));
        }
    }

    /// The row classes of `r_held`, in its order.
    pub(super) fn class_held(&self, c: &Constraint) -> Vec<RowClass> {
        match c.ref_for(RefRole::Target) {
            Some(Ref::Entity { index, point }) if !point.is_present() => {
                let kind = self.kind_of(index);
                (0..self.param_count_of(index))
                    .map(|i| param_class(kind, i))
                    .collect()
            }
            Some(Ref::Entity { .. }) => vec![RowClass::Positional; 2],
            _ => Vec::new(),
        }
    }

    /// What `body` would do to each param of a whole member it does not own.
    fn held_roles(&self, index: u32, body: &Body) -> Vec<(usize, Role)> {
        let (kind, off) = (self.kind_of(index), self.offset_of(index));
        let size = self.param_count_of(index);
        let coords = group_coord_count(kind, size);
        (0..size)
            .map(|i| {
                let role = if i < coords {
                    let pair = off + i - i % 2;
                    let v = [
                        self.reference[pair] - body.centre[0],
                        self.reference[pair + 1] - body.centre[1],
                    ];
                    if i % 2 == 0 {
                        Role::X(v)
                    } else {
                        Role::Y(v)
                    }
                } else if is_angle_param(kind, i) {
                    Role::Angle
                } else {
                    Role::Held
                };
                (off + i, role)
            })
            .collect()
    }

    /// The entities a wire group constraint measures its frame from.
    pub fn frame_entities(&self, ci: usize) -> impl Iterator<Item = u32> + '_ {
        [RefRole::A, RefRole::B, RefRole::Arc]
            .into_iter()
            .filter_map(move |role| match self.constraints[ci].ref_for(role) {
                Some(Ref::Entity { index, .. }) => Some(index),
                _ => None,
            })
    }

    /// The entity a wire group constraint holds.
    pub fn group_target(&self, ci: usize) -> Option<u32> {
        match self.constraints[ci].ref_for(RefRole::Target) {
            Some(Ref::Entity { index, .. }) => Some(index),
            _ => None,
        }
    }

    /// The equations a group constraint stands for, whether or not a body
    /// solves them: the span an earlier constraint may already cover.
    pub fn stated_group_rows(&self, ci: usize, x: &[f64]) -> Vec<SparseRow> {
        let mut rows = Vec::new();
        self.jac_group(self.constraints[ci], x, &mut rows);
        rows
    }

    /// What an absorbed member would have to give to follow the forces on it:
    /// per stated group row, the residual that balances `load` (a gradient over
    /// entity params) on the member's own params. A rigid body never shows a
    /// strained row, so this is how a conflict inside a group is still read as
    /// one between the group and the other constraint.
    pub fn group_strain(&self, ci: usize, x: &[f64], load: &dyn Fn(usize) -> f64) -> f64 {
        let c = self.constraints[ci];
        let Some(Ref::Entity { index, .. }) = c.ref_for(RefRole::Target) else {
            return 0.0;
        };
        let block = self.offset_of(index)..self.offset_of(index) + self.param_count_of(index);
        if block.clone().all(|i| load(i) == 0.0) {
            return 0.0;
        }
        // The anchor pair is every row's shared origin; on the anchor's own
        // carrier row only the carrier end is the member's to give.
        let shared = match c.ref_for(RefRole::A) {
            Some(Ref::Entity { index: at, point })
                if at == index && anchor_is_first_pair(point) =>
            {
                block.start..block.start + 2
            }
            _ => 0..0,
        };
        let mut worst = 0.0_f64;
        for row in self.stated_group_rows(ci, x) {
            let norm = row.iter().map(|&(_, v)| v * v).sum::<f64>().sqrt();
            let own = || {
                row.iter()
                    .filter(|&&(i, _)| block.contains(&i) && !shared.contains(&i))
            };
            let weight: f64 = own().map(|&(_, v)| v * v).sum();
            if norm > 0.0 && weight > 0.0 {
                let pull: f64 = own().map(|&(i, v)| v * load(i)).sum();
                worst = worst.max((pull / weight).abs() / norm);
            }
        }
        worst
    }
}
