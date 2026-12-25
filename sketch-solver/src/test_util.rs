//! Shared test utilities used across solver test modules.

use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref, RefRole};
use crate::{Entity, Input, Kind, Options};

pub fn ent(kind: Kind, off: usize) -> Entity {
    Entity::new(kind, off)
}

pub fn line(off: usize) -> Entity {
    ent(Kind::Line, off)
}

pub fn point(off: usize) -> Entity {
    ent(Kind::Point, off)
}

pub fn ellipse(off: usize) -> Entity {
    ent(Kind::Ellipse, off)
}

pub fn spline(off: usize) -> Entity {
    ent(Kind::Spline, off)
}

pub fn target(index: u32, point: PointSelector) -> (RefRole, Ref) {
    (RefRole::Target, Ref::Entity { index, point })
}

pub fn ab(a: Ref, b: Ref) -> Vec<(RefRole, Ref)> {
    vec![(RefRole::A, a), (RefRole::B, b)]
}

pub fn e_ref(index: u32, point: PointSelector) -> Ref {
    Ref::Entity { index, point }
}

pub fn cons(kind: ConstraintKind, refs: Vec<(RefRole, Ref)>) -> Constraint {
    Constraint {
        kind_code: kind.to_u8(),
        refs,
        ..Default::default()
    }
}

pub fn cons_v(kind: ConstraintKind, refs: Vec<(RefRole, Ref)>, value: f64) -> Constraint {
    Constraint {
        kind_code: kind.to_u8(),
        refs,
        value: Some(value),
        ..Default::default()
    }
}

/// A dimension constraint carrying both a value and an orientation `sign`
/// (`+1.0` / `-1.0`), for the directional dimensions (distance_x/y,
/// line_distance, angle).
pub fn cons_vs(
    kind: ConstraintKind,
    refs: Vec<(RefRole, Ref)>,
    value: f64,
    sign: f64,
) -> Constraint {
    Constraint {
        kind_code: kind.to_u8(),
        refs,
        value: Some(value),
        sign: Some(sign),
        ..Default::default()
    }
}

pub fn c_target(kind: ConstraintKind, index: u32, point: PointSelector) -> Constraint {
    Constraint {
        kind_code: kind.to_u8(),
        refs: vec![(RefRole::Target, Ref::Entity { index, point })],
        ..Default::default()
    }
}

/// The first point of an entity, where a whole-entity anchor measures from.
fn first_point(kind: Kind) -> PointSelector {
    match kind {
        Kind::Line | Kind::Spline | Kind::FitSpline => PointSelector::Start,
        Kind::Circle | Kind::Arc | Kind::Ellipse => PointSelector::Center,
        Kind::Point => PointSelector::Xy,
    }
}

/// The own coordinate pairs of a whole entity with the selector naming each.
/// Derived points (an arc end) are no pair, as in the host's lowering.
fn own_pairs(e: &Entity) -> Vec<PointSelector> {
    match e.kind {
        Kind::Line => vec![PointSelector::Start, PointSelector::End],
        Kind::Spline => vec![
            PointSelector::Start,
            PointSelector::C1,
            PointSelector::C2,
            PointSelector::End,
        ],
        Kind::FitSpline => {
            let handles = usize::from(e.flags & 1 != 0) + usize::from(e.flags & 2 != 0);
            let n = e.param_count / 2 - handles;
            let mut out = vec![PointSelector::Start];
            out.extend((1..n - 1).map(|k| PointSelector::Fit(k as _)));
            out.push(PointSelector::End);
            if e.flags & 1 != 0 {
                out.push(PointSelector::C1);
            }
            if e.flags & 2 != 0 {
                out.push(PointSelector::C2);
            }
            out
        }
        kind => vec![first_point(kind)],
    }
}

/// Lower one document group to its wire rows the way the host does
/// (`lowerGroupConstraint` in `lowerSketch.ts`): the first member is the
/// anchor, the member point farthest from it carries the turn, and a set whose
/// points all sit on the anchor falls back to an arc's or ellipse's angle.
/// Only own coordinate pairs are supported as point members.
pub fn lower_group(
    entities: &[Entity],
    params: &[f64],
    members: &[(u32, PointSelector)],
) -> Vec<Constraint> {
    let xy = |index: u32, point: PointSelector| {
        let e = &entities[index as usize];
        let pair = own_pairs(e)
            .iter()
            .position(|&p| p == point)
            .expect("an own coordinate pair");
        [
            params[e.param_offset + 2 * pair],
            params[e.param_offset + 2 * pair + 1],
        ]
    };
    let (anchor, anchor_point) = match members[0] {
        (i, PointSelector::Absent) => (i, first_point(entities[i as usize].kind)),
        named => named,
    };
    let a = xy(anchor, anchor_point);
    let mut best: Option<(f64, Ref)> = None;
    for &(index, point) in members {
        let pairs = match point {
            PointSelector::Absent => own_pairs(&entities[index as usize]),
            named => vec![named],
        };
        for point in pairs {
            let p = xy(index, point);
            let d = (p[0] - a[0]).hypot(p[1] - a[1]);
            if best.is_none_or(|(far, _)| d > far) {
                best = Some((d, e_ref(index, point)));
            }
        }
    }
    let carrier = match best {
        Some((d, at)) if d > 1e-5 => Some((RefRole::B, at)),
        _ => members
            .iter()
            .find(|&&(index, point)| {
                let e = &entities[index as usize];
                point == PointSelector::Absent
                    && (e.kind == Kind::Arc
                        || (e.kind == Kind::Ellipse
                            && (params[e.param_offset + 2] - params[e.param_offset + 3]).abs()
                                > 1e-5))
            })
            .map(|&(index, _)| (RefRole::Arc, e_ref(index, PointSelector::Absent))),
    };
    members
        .iter()
        .map(|&(index, point)| {
            let mut refs = vec![
                target(index, point),
                (RefRole::A, e_ref(anchor, anchor_point)),
            ];
            refs.extend(carrier);
            cons(ConstraintKind::Group, refs)
        })
        .collect()
}

pub fn input(entities: Vec<Entity>, params: Vec<f64>, constraints: Vec<Constraint>) -> Input {
    Input {
        entities,
        params_initial: params,
        params_reference: Vec::new(),
        pinned_mask: Vec::new(),
        equality_pins: Vec::new(),
        constraints,
        seed_quantum: 0.0,
        options: Options::default(),
    }
}
