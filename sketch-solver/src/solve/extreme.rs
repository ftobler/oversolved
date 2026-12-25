//! The report sketch's extreme dimension, case A and case B.
//!
//! The fixture is `bugreports/20261129_1154_extrude_2.md` (extrude 2 followed a
//! cap face tilted 0.044 deg). Its mechanism is one dimension,
//! `point_distance_x` from the inner arc's start to the outer arc's centre,
//! whose residual is `r cos(theta) - r`: a double root at `theta = 0`, where the
//! arc start sits at its extreme. The report sketch is transcribed row for row;
//! the projection of a point onto the origin is replaced by a `fixed` on the arc
//! centre, which pins the same two params without the projection machinery.
//!
//! The tilt is real geometry, not a rotated seed: only the right branch (both
//! arcs' start angles, `l2`, `eFn`, `cap2`) turns by `theta`; `l1`, `leg4` and
//! `cap1` stay horizontal/vertical, which is what makes the sketch read fully
//! constrained while the right side is tilted.
//!
//! Case A gives the inner arc its own radius (in place of the `cap2` length that
//! derived it), so the extreme is deduced from the input and the row becomes the
//! chord to it: the solve lands on the extreme with no flag. Case B leaves the
//! radius derived: the row is stationary at the extreme, so it is excluded from
//! the status pass and reported as redundant-at-an-extreme with the free
//! rotation named.

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref};
use crate::test_util::*;
use crate::{Entity, Kind};

/// The report's seed tilt: 0.044038 deg, i.e. 7.7e-4 rad.
const REPORT_TILT: f64 = 7.686e-4;

/// Where the inner arc's radius comes from.
#[derive(Clone, Copy, PartialEq)]
enum InnerRadius {
    /// The report's shape: the cap's length fixes the radius as 3 - r.
    Derived,
    /// The arc carries its own `radius` value.
    Own,
    /// The arc carries a `diameter` of 2r.
    OwnDiameter,
}

struct Unit {
    tilt: f64,
    inner_radius: f64,
    inner: InnerRadius,
    /// The axis distance's value (the dimension the author typed).
    axis_value: f64,
    /// Name the arc endpoint through a coincident point rather than directly.
    through_point: bool,
}

impl Unit {
    fn report(tilt: f64) -> Unit {
        Unit {
            tilt,
            inner_radius: 2.0,
            inner: InnerRadius::Derived,
            axis_value: 2.0,
            through_point: false,
        }
    }

    fn owned(tilt: f64) -> Unit {
        Unit {
            inner: InnerRadius::Own,
            ..Self::report(tilt)
        }
    }
}

/// One report-shaped U profile, appended at entity index `base` and translated
/// by `centre`. Returns the wire index of its `point_distance_x` dimension.
///
/// Every quantity is the report's: legs 7, cap 1, outer radius 3, inner radius
/// 2 (forced by the cap in the report), cap1/cap2 normal to their legs, the arcs
/// concentric and tangent to the legs at the shared angles.
fn push_unit(
    entities: &mut Vec<Entity>,
    params: &mut Vec<f64>,
    constraints: &mut Vec<Constraint>,
    base: u32,
    centre: [f64; 2],
    unit: Unit,
) -> usize {
    let at = |p: [f64; 2]| [centre[0] + p[0], centre[1] + p[1]];
    // A point on a circle about the unit centre, at angle `angle`.
    let on =
        |radius: f64, angle: f64| -> [f64; 2] { at([radius * angle.cos(), radius * angle.sin()]) };
    // The downward tangent of a circle at angle `angle`, length `len`.
    let down = |radius: f64, angle: f64, len: f64| -> [f64; 2] {
        let p = on(radius, angle);
        [p[0] + len * angle.sin(), p[1] - len * angle.cos()]
    };
    let inner = unit.inner_radius;
    let tilt = unit.tilt;
    let l1_start = at([-7.0, 3.0]);
    let l1_end = at([0.0, 3.0]);
    let l2_start = on(3.0, tilt);
    let l2_end = down(3.0, tilt, 7.0);
    let arc_a = [centre[0], centre[1], 3.0, tilt.to_degrees(), 90.0];
    let leg4_start = at([-7.0, inner]);
    let leg4_end = at([0.0, inner]);
    let arc_b = [centre[0], centre[1], inner, tilt.to_degrees(), 90.0];
    let efn_start = on(inner, tilt);
    let efn_end = down(inner, tilt, 7.0);
    let cap1_start = at([-7.0, inner]);
    let cap1_end = at([-7.0, 3.0]);
    let cap2_start = l2_end;
    let cap2_end = efn_end;
    let probe = on(inner, tilt);

    let mut blocks: Vec<(Kind, Vec<f64>)> = vec![
        (
            Kind::Line,
            l1_start.iter().chain(l1_end.iter()).copied().collect(),
        ),
        (
            Kind::Line,
            l2_start.iter().chain(l2_end.iter()).copied().collect(),
        ),
        (Kind::Arc, arc_a.to_vec()),
        (
            Kind::Line,
            leg4_start.iter().chain(leg4_end.iter()).copied().collect(),
        ),
        (Kind::Arc, arc_b.to_vec()),
        (
            Kind::Line,
            efn_start.iter().chain(efn_end.iter()).copied().collect(),
        ),
        (
            Kind::Line,
            cap1_start.iter().chain(cap1_end.iter()).copied().collect(),
        ),
        (
            Kind::Line,
            cap2_start.iter().chain(cap2_end.iter()).copied().collect(),
        ),
    ];
    if unit.through_point {
        blocks.push((Kind::Point, probe.to_vec()));
    }
    for (kind, block) in blocks {
        entities.push(ent(kind, params.len()));
        params.extend(block);
    }
    let (l1, l2, arc_a_id, leg4, arc_b_id, efn, cap1, cap2) = (
        base,
        base + 1,
        base + 2,
        base + 3,
        base + 4,
        base + 5,
        base + 6,
        base + 7,
    );
    let probe_id = base + 8;
    let absent = PointSelector::Absent;

    let coincident = |a: Ref, b: Ref| cons(ConstraintKind::Coincident, ab(a, b));
    constraints.push(coincident(
        e_ref(l1, PointSelector::End),
        e_ref(arc_a_id, PointSelector::End),
    ));
    constraints.push(coincident(
        e_ref(arc_a_id, PointSelector::Start),
        e_ref(l2, PointSelector::Start),
    ));
    constraints.push(cons(
        ConstraintKind::Tangent,
        ab(e_ref(l1, absent), e_ref(arc_a_id, absent)),
    ));
    constraints.push(cons(
        ConstraintKind::Tangent,
        ab(e_ref(arc_a_id, absent), e_ref(l2, absent)),
    ));
    constraints.push(cons(
        ConstraintKind::Parallel,
        ab(e_ref(l1, absent), e_ref(leg4, absent)),
    ));
    constraints.push(cons(
        ConstraintKind::Concentric,
        ab(e_ref(arc_a_id, absent), e_ref(arc_b_id, absent)),
    ));
    constraints.push(cons(
        ConstraintKind::Parallel,
        ab(e_ref(l2, absent), e_ref(efn, absent)),
    ));
    constraints.push(cons(
        ConstraintKind::Tangent,
        ab(e_ref(leg4, absent), e_ref(arc_b_id, absent)),
    ));
    constraints.push(cons(
        ConstraintKind::Tangent,
        ab(e_ref(arc_b_id, absent), e_ref(efn, absent)),
    ));
    // The report's one dimension on the mechanism: the inner arc's start is 2
    // from the outer arc's centre in x, which is exactly `r * cos(theta)` with
    // `r = 2`. Its row is stationary at the intended `theta = 0`.
    let endpoint = if unit.through_point {
        e_ref(probe_id, PointSelector::Xy)
    } else {
        e_ref(arc_b_id, PointSelector::Start)
    };
    constraints.push(Constraint {
        kind_code: ConstraintKind::PointDistanceX.to_u8(),
        refs: ab(endpoint, e_ref(arc_a_id, PointSelector::Center)),
        value: Some(unit.axis_value),
        sign: Some(-1.0),
        ..Default::default()
    });
    let x_dim = constraints.len() - 1;
    let mut length = |index: u32, value: f64| {
        let mut c = c_target(ConstraintKind::Length, index, absent);
        c.value = Some(value);
        constraints.push(c);
    };
    length(efn, 7.0);
    length(leg4, 7.0);
    match unit.inner {
        InnerRadius::Derived => length(cap2, 3.0 - inner),
        InnerRadius::Own => {
            let mut radius = c_target(ConstraintKind::Radius, arc_b_id, absent);
            radius.value = Some(inner);
            constraints.push(radius);
        }
        InnerRadius::OwnDiameter => {
            let mut diameter = c_target(ConstraintKind::Diameter, arc_b_id, absent);
            diameter.value = Some(2.0 * inner);
            constraints.push(diameter);
        }
    }
    let mut radius = c_target(ConstraintKind::Radius, arc_a_id, absent);
    radius.value = Some(3.0);
    constraints.push(radius);
    constraints.push(coincident(
        e_ref(cap1, PointSelector::End),
        e_ref(l1, PointSelector::Start),
    ));
    constraints.push(coincident(
        e_ref(cap1, PointSelector::Start),
        e_ref(leg4, PointSelector::Start),
    ));
    constraints.push(cons(
        ConstraintKind::Normal,
        ab(e_ref(leg4, absent), e_ref(cap1, absent)),
    ));
    constraints.push(coincident(
        e_ref(leg4, PointSelector::End),
        e_ref(arc_b_id, PointSelector::End),
    ));
    constraints.push(coincident(
        e_ref(efn, PointSelector::End),
        e_ref(cap2, PointSelector::End),
    ));
    constraints.push(coincident(
        e_ref(efn, PointSelector::Start),
        e_ref(arc_b_id, PointSelector::Start),
    ));
    constraints.push(coincident(
        e_ref(l2, PointSelector::End),
        e_ref(cap2, PointSelector::Start),
    ));
    constraints.push(cons(
        ConstraintKind::Normal,
        ab(e_ref(cap2, absent), e_ref(efn, absent)),
    ));
    constraints.push(c_target(ConstraintKind::Horizontal, leg4, absent));
    // The report's projected origin point: it pins the outer arc's centre to
    // (0,0). A `fixed` on the centre is the same two rows without a projection.
    let mut fixed_centre = c_target(ConstraintKind::Fixed, arc_a_id, PointSelector::Center);
    fixed_centre.xy = Some((centre[0], centre[1]));
    constraints.push(fixed_centre);
    if unit.through_point {
        constraints.push(coincident(
            e_ref(probe_id, PointSelector::Xy),
            e_ref(arc_b_id, PointSelector::Start),
        ));
    }
    x_dim
}

fn unit_input(unit: Unit) -> (Input, usize) {
    let mut entities = Vec::new();
    let mut params = Vec::new();
    let mut constraints = Vec::new();
    let x_dim = push_unit(
        &mut entities,
        &mut params,
        &mut constraints,
        0,
        [0.0, 0.0],
        unit,
    );
    (input(entities, params, constraints), x_dim)
}

fn flagged(out: &Output, bit: u8) -> Vec<usize> {
    out.constraint_flags
        .iter()
        .enumerate()
        .filter(|&(_, &flag)| flag & bit != 0)
        .map(|(index, _)| index)
        .collect()
}

fn start_angle(entities: &[Entity], out: &Output) -> f64 {
    let offset = entities[4].param_offset;
    let mut angle = out.params_solved[offset + 3].to_radians();
    while angle > std::f64::consts::PI {
        angle -= std::f64::consts::TAU;
    }
    while angle <= -std::f64::consts::PI {
        angle += std::f64::consts::TAU;
    }
    angle
}

// ─── Case A ───

#[test]
fn a_self_declared_radius_lands_the_extreme_without_a_register() {
    for seed in [REPORT_TILT, 0.0] {
        let (inp, x_dim) = unit_input(Unit::owned(seed));
        let out = solve_sketch(&inp);
        assert_eq!(
            out.overall_status,
            Status::FullyConstrained.to_u8(),
            "seed {seed}: norm {}",
            out.diagnostics.residual_norm
        );
        assert_eq!(out.diagnostics.dof, 0, "seed {seed}");
        assert_eq!(
            out.constraint_flags[x_dim], 0,
            "seed {seed}: the swapped row kept a flag: {:?}",
            out.constraint_flags
        );
        assert!(
            flagged(&out, crate::CONSTRAINT_FLAG_AT_EXTREME).is_empty(),
            "seed {seed}: an at-extreme row was reported"
        );
        let angle = start_angle(&inp.entities, &out);
        assert!(
            angle.abs() <= 1e-9,
            "seed {seed}: the chord row did not land on the extreme: {angle:e} rad"
        );
        assert!(
            out.diagnostics.angular_miss <= crate::tolerance::OCC_ANGULAR,
            "seed {seed}: the angular contract was missed: {:e}",
            out.diagnostics.angular_miss
        );
    }
}

/// A minimal arc whose start is measured from its own fixed centre: enough to
/// pin the side the extreme row selects.
fn single_arc(seed_deg: f64, sign: Option<f64>, endpoint_is_b: bool) -> Input {
    let arc = ent(Kind::Arc, 0);
    let mut radius = c_target(ConstraintKind::Radius, 0, PointSelector::Absent);
    radius.value = Some(2.0);
    let mut centre = c_target(ConstraintKind::Fixed, 0, PointSelector::Center);
    centre.xy = Some((0.0, 0.0));
    let (a, b) = if endpoint_is_b {
        (
            e_ref(0, PointSelector::Center),
            e_ref(0, PointSelector::Start),
        )
    } else {
        (
            e_ref(0, PointSelector::Start),
            e_ref(0, PointSelector::Center),
        )
    };
    let mut dimension = Constraint {
        kind_code: ConstraintKind::PointDistanceX.to_u8(),
        refs: ab(a, b),
        value: Some(2.0),
        ..Default::default()
    };
    dimension.sign = sign;
    input(
        vec![arc],
        vec![0.0, 0.0, 2.0, seed_deg, 90.0],
        vec![radius, centre, dimension],
    )
}

fn solved_start_angle(inp: &Input) -> f64 {
    let out = solve_sketch(inp);
    // The minimal fixture leaves the arc's END angle free (one DOF); the start
    // angle is the one the extreme row holds, so that is what this reads.
    assert_ne!(
        out.overall_status,
        Status::Overconstrained.to_u8(),
        "norm {}",
        out.diagnostics.residual_norm
    );
    assert_eq!(out.diagnostics.dof, 1);
    let mut angle = out.params_solved[3].to_radians();
    while angle > std::f64::consts::PI {
        angle -= std::f64::consts::TAU;
    }
    while angle <= -std::f64::consts::PI {
        angle += std::f64::consts::TAU;
    }
    angle
}

#[test]
fn an_unsigned_extreme_takes_the_side_the_seed_sits_on() {
    let angle = solved_start_angle(&single_arc(179.5, None, false));
    assert!(
        (angle - std::f64::consts::PI).abs() <= 1e-9,
        "the seed's side was not kept: {angle:e} rad"
    );
}

#[test]
fn a_signed_extreme_wins_over_the_seed() {
    // Endpoint in the B slot with sign -1: `d = b - a` is -value, so the named
    // side is 180 deg. The seed near 0 is the chord's stationary antipode, so
    // the seed angle is moved onto the named side before the solve.
    let angle = solved_start_angle(&single_arc(0.5, Some(-1.0), true));
    assert!(
        (angle - std::f64::consts::PI).abs() <= 1e-9,
        "the sign did not win over the seed: {angle:e} rad"
    );
}

#[test]
fn a_radius_that_does_not_match_the_value_keeps_the_original_row() {
    // r = 2.5 with value 2: the authored equation is `r cos(theta) = 2`, whose
    // root is acos(0.8) on the seed's branch. No swap and no flag.
    let mut unit = Unit::report(30.0_f64.to_radians());
    unit.inner_radius = 2.5;
    unit.inner = InnerRadius::Own;
    unit.axis_value = 2.0;
    let (inp, x_dim) = unit_input(unit);
    let out = solve_sketch(&inp);
    assert_eq!(out.overall_status, Status::FullyConstrained.to_u8());
    assert_eq!(out.diagnostics.dof, 0);
    assert!(
        flagged(&out, crate::CONSTRAINT_FLAG_AT_EXTREME).is_empty(),
        "a genuine tilt was flagged: {:?}",
        out.constraint_flags
    );
    assert_eq!(
        out.constraint_flags[x_dim] & crate::CONSTRAINT_FLAG_AT_EXTREME,
        0
    );
    let angle = start_angle(&inp.entities, &out);
    let expected = 0.8_f64.acos();
    assert!(
        (angle - expected).abs() <= 1e-9,
        "the tilt is not acos(0.8): {angle:e} vs {expected:e}"
    );
}

#[test]
fn the_centre_resolves_through_a_concentric_and_the_endpoint_through_a_coincident() {
    // The report's centre is the OUTER arc's; the concentric ties it to the
    // measured inner arc. The endpoint is named through a coincident point, and
    // a diameter of 4 counts as the radius 2.
    let mut unit = Unit::owned(REPORT_TILT);
    unit.inner = InnerRadius::OwnDiameter;
    unit.through_point = true;
    let (inp, x_dim) = unit_input(unit);
    let out = solve_sketch(&inp);
    assert_eq!(
        out.overall_status,
        Status::FullyConstrained.to_u8(),
        "norm {}",
        out.diagnostics.residual_norm
    );
    assert_eq!(out.diagnostics.dof, 0);
    assert_eq!(out.constraint_flags[x_dim], 0);
    assert!(
        flagged(&out, crate::CONSTRAINT_FLAG_AT_EXTREME).is_empty(),
        "the chained endpoint did not resolve: {:?}",
        out.constraint_flags
    );
    let angle = start_angle(&inp.entities, &out);
    assert!(
        angle.abs() <= 1e-9,
        "the extreme was not reached: {angle:e}"
    );
}

// ─── Case B ───

fn assert_report_verdict(tilt: f64) {
    let (inp, x_dim) = unit_input(Unit::report(tilt));
    let out = solve_sketch(&inp);
    assert_eq!(
        out.overall_status,
        Status::Underconstrained.to_u8(),
        "tilt {tilt}: norm {}",
        out.diagnostics.residual_norm
    );
    assert_eq!(out.diagnostics.dof, 1, "tilt {tilt}");
    assert_eq!(
        out.constraint_flags[x_dim],
        crate::CONSTRAINT_FLAG_REDUNDANT | crate::CONSTRAINT_FLAG_AT_EXTREME,
        "tilt {tilt}: flags {:?}",
        out.constraint_flags
    );
    assert_eq!(
        flagged(&out, crate::CONSTRAINT_FLAG_AT_EXTREME),
        vec![x_dim]
    );
    // The blame lands on the x distance at an extreme, not on the later length
    // or radius rows the authoring-order rank walk used to name: none of the
    // strong dimensions is a non-driver.
    for (index, c) in inp.constraints.iter().enumerate() {
        if matches!(
            c.kind(),
            Some(ConstraintKind::Length | ConstraintKind::Radius)
        ) {
            assert_eq!(
                out.constraint_flags[index] & crate::CONSTRAINT_FLAG_REDUNDANT,
                0,
                "tilt {tilt}: the strong dimension {:?} was blamed",
                c.kind()
            );
        }
    }
    // The moving branch is the right side; the three left/top entities stay
    // fully constrained.
    let status = |index: usize| out.entity_status[index];
    for free in [1usize, 2, 4, 5, 7] {
        assert_eq!(
            status(free),
            Status::Underconstrained.to_u8(),
            "tilt {tilt}: entity {free} should be free: {:?}",
            out.entity_status
        );
    }
    for fixed in [0usize, 3, 6] {
        assert_eq!(
            status(fixed),
            Status::FullyConstrained.to_u8(),
            "tilt {tilt}: entity {fixed} should be held: {:?}",
            out.entity_status
        );
    }
}

#[test]
fn the_report_fixture_names_its_extreme_row_and_leaves_the_rotation_free() {
    assert_report_verdict(REPORT_TILT);
    // The same verdict seeded exactly at the root: the tilt is not what makes
    // the row stationary, the geometry is.
    assert_report_verdict(0.0);
}

#[test]
fn a_value_below_the_solved_radius_is_not_an_extreme() {
    // 1.9 with a derived radius of 2 is a genuine tilt (acos(0.95)), which is
    // well-posed: no flag, no free rotation.
    let mut unit = Unit::report(18.0_f64.to_radians());
    unit.axis_value = 1.9;
    let (inp, _) = unit_input(unit);
    let out = solve_sketch(&inp);
    assert_eq!(
        out.overall_status,
        Status::FullyConstrained.to_u8(),
        "norm {}",
        out.diagnostics.residual_norm
    );
    assert_eq!(out.diagnostics.dof, 0);
    assert!(
        flagged(&out, crate::CONSTRAINT_FLAG_AT_EXTREME).is_empty(),
        "a genuine tilt was flagged: {:?}",
        out.constraint_flags
    );
    let angle = start_angle(&inp.entities, &out);
    let expected = 0.95_f64.acos();
    assert!(
        (angle - expected).abs() <= 1e-9,
        "the tilt is not acos(0.95): {angle:e} vs {expected:e}"
    );
}

#[test]
fn two_units_flag_both_extreme_rows() {
    let mut entities = Vec::new();
    let mut params = Vec::new();
    let mut constraints = Vec::new();
    let first = push_unit(
        &mut entities,
        &mut params,
        &mut constraints,
        0,
        [0.0, 0.0],
        Unit::report(REPORT_TILT),
    );
    let second = push_unit(
        &mut entities,
        &mut params,
        &mut constraints,
        8,
        [100.0, 0.0],
        Unit::report(REPORT_TILT),
    );
    let out = solve_sketch(&input(entities, params, constraints));
    assert_eq!(
        out.overall_status,
        Status::Underconstrained.to_u8(),
        "norm {}",
        out.diagnostics.residual_norm
    );
    assert_eq!(out.diagnostics.dof, 2);
    assert_eq!(
        flagged(&out, crate::CONSTRAINT_FLAG_AT_EXTREME),
        vec![first, second]
    );
    assert_eq!(
        out.constraint_flags[first],
        crate::CONSTRAINT_FLAG_REDUNDANT | crate::CONSTRAINT_FLAG_AT_EXTREME
    );
    assert_eq!(
        out.constraint_flags[second],
        crate::CONSTRAINT_FLAG_REDUNDANT | crate::CONSTRAINT_FLAG_AT_EXTREME
    );
}
