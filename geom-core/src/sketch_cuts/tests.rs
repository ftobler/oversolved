use super::*;
use crate::curve_intersect::bezier_self_crossing;

fn line(x0: f64, y0: f64, x1: f64, y1: f64) -> CutCurve {
    CutCurve::Line {
        p0: [x0, y0],
        p1: [x1, y1],
    }
}

fn close(p: Vec2, q: Vec2) -> bool {
    (p[0] - q[0]).hypot(p[1] - q[1]) < 1e-9
}

#[test]
fn a_line_crossed_by_two_lines_gives_two_sorted_cuts() {
    // The cutters are listed right first, so the sort is what orders them.
    let curves = [
        line(0.0, 0.0, 10.0, 0.0),
        line(7.0, -1.0, 7.0, 1.0),
        line(3.0, -1.0, 3.0, 1.0),
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    assert!((cuts[0].param - 0.3).abs() < 1e-12);
    assert_eq!(cuts[0].by, 2);
    assert!(close(cuts[0].point, [3.0, 0.0]));
    assert!((cuts[1].param - 0.7).abs() < 1e-12);
    assert_eq!(cuts[1].by, 1);
}

#[test]
fn a_t_junction_cuts_the_line_it_ends_on() {
    // The stem ends on the bar: the bar is cut there, the stem is not (the
    // contact is the stem's own end).
    let curves = [line(0.0, 0.0, 10.0, 0.0), line(4.0, 0.0, 4.0, 5.0)];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert!((cuts[0].param - 0.4).abs() < 1e-12);
    assert_eq!(cuts[0].by, 1);
    assert!(entity_cuts(&curves, 1).is_empty());
}

#[test]
fn a_stem_ending_a_hair_short_still_cuts_through_the_merge() {
    // No crossing formula reports it (the stem stops 1e-6 above the bar), but
    // the area builder merges that end onto the bar, so it is a boundary.
    let curves = [line(0.0, 0.0, 10.0, 0.0), line(4.0, 1e-6, 4.0, 5.0)];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert!(close(cuts[0].point, [4.0, 0.0]));
}

#[test]
fn a_construction_diagonal_cuts_like_any_line() {
    // Construction is a TS-side flag: the query sees every curve it is given.
    // A rectangle's bottom edge is cut by a construction line only where it
    // crosses, and never at its own corners.
    let curves = [
        line(0.0, 0.0, 10.0, 0.0),
        line(10.0, 0.0, 10.0, 5.0),
        line(0.0, 0.0, 0.0, 5.0),
        line(0.0, -4.0, 6.0, 8.0),
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert_eq!(cuts[0].by, 3);
    assert!(close(cuts[0].point, [2.0, 0.0]));
}

#[test]
fn a_cut_at_the_lines_own_end_is_dropped() {
    // An L corner: each line meets the other only at its own end.
    let curves = [line(0.0, 0.0, 10.0, 0.0), line(10.0, 0.0, 10.0, 5.0)];
    assert!(entity_cuts(&curves, 0).is_empty());
    assert!(entity_cuts(&curves, 1).is_empty());
}

#[test]
fn two_cutters_through_one_point_give_one_cut() {
    let curves = [
        line(0.0, 0.0, 10.0, 0.0),
        line(5.0, -1.0, 5.0, 1.0),
        line(4.0, -1.0, 6.0, 1.0),
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert_eq!(cuts[0].by, 1, "the first cutter is kept");
}

#[test]
fn a_point_on_the_line_cuts_and_a_point_off_it_does_not() {
    let curves = [
        line(0.0, 0.0, 10.0, 0.0),
        CutCurve::Point { p: [6.0, 0.0] },
        CutCurve::Point { p: [2.0, 0.5] },
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert_eq!(cuts[0].by, 1);
    assert!((cuts[0].param - 0.6).abs() < 1e-12);
    assert!(entity_cuts(&curves, 1).is_empty(), "a point has no pieces");
}

#[test]
fn an_arc_is_cut_only_inside_its_sweep() {
    // The upper half of a radius 5 circle. The vertical line x = 3 crosses the
    // carrier at (3, 4) and (3, -4); only the first is on the arc.
    let curves = [
        CutCurve::Arc {
            c: [0.0, 0.0],
            r: 5.0,
            a0: 0.0,
            a1: 180.0,
        },
        line(3.0, -10.0, 3.0, 10.0),
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert!(close(cuts[0].point, [3.0, 4.0]));
    assert!((cuts[0].param - 4.0_f64.atan2(3.0)).abs() < 1e-12);
}

#[test]
fn an_arc_param_increases_from_its_start_across_the_seam() {
    // A sweep from 300 to 60 degrees crosses angle 0: the params must still
    // increase along the arc, from radians(300).
    let curves = [
        CutCurve::Arc {
            c: [0.0, 0.0],
            r: 5.0,
            a0: 300.0,
            a1: 420.0,
        },
        line(-10.0, -2.0, 10.0, -2.0),
        line(-10.0, 2.0, 10.0, 2.0),
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    assert_eq!(cuts[0].by, 1);
    assert_eq!(cuts[1].by, 2);
    let start = radians(300.0);
    let end = start + radians(120.0);
    for cut in &cuts {
        assert!(cut.param > start && cut.param < end, "{cut:?}");
    }
}

#[test]
fn a_cutter_arc_cuts_only_where_its_sweep_reaches() {
    // A horizontal line through a radius 5 circle's carrier at x = +-3; the
    // cutter arc is the right half only (from -90 to 90 degrees).
    let curves = [
        line(-10.0, 4.0, 10.0, 4.0),
        CutCurve::Arc {
            c: [0.0, 0.0],
            r: 5.0,
            a0: -90.0,
            a1: 90.0,
        },
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert!(close(cuts[0].point, [3.0, 4.0]));
}

#[test]
fn an_arc_end_inside_the_endpoint_slack_is_its_own_end() {
    // A line through the arc's exact end point: the crossing sits at the
    // arc's own end and cuts nothing off.
    let curves = [
        CutCurve::Arc {
            c: [0.0, 0.0],
            r: 5.0,
            a0: 0.0,
            a1: 90.0,
        },
        line(-10.0, 5.0, 10.0, 5.0),
    ];
    assert!(entity_cuts(&curves, 0).is_empty());
}

#[test]
fn a_circle_crossed_by_a_circle_gives_two_cuts() {
    let curves = [
        CutCurve::Circle {
            c: [0.0, 0.0],
            r: 5.0,
        },
        CutCurve::Circle {
            c: [6.0, 0.0],
            r: 5.0,
        },
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    for cut in &cuts {
        assert!((0.0..TWO_PI).contains(&cut.param));
        assert!((cut.point[0] - 3.0).abs() < 1e-9);
    }
    assert!(cuts[0].param < cuts[1].param);
}

#[test]
fn a_tangent_graze_inside_the_gap_budget_is_one_cut_and_a_miss_is_none() {
    let circle = CutCurve::Circle {
        c: [0.0, 0.0],
        r: 5.0,
    };
    // 2e-5 above the top: a miss, but inside the radius-5 gap budget (5e-5).
    let graze = [circle.clone(), line(-10.0, 5.0 + 2e-5, 10.0, 5.0 + 2e-5)];
    let cuts = entity_cuts(&graze, 0);
    assert_eq!(cuts.len(), 1, "{cuts:?}");
    assert!((cuts[0].param - std::f64::consts::FRAC_PI_2).abs() < 1e-6);
    let miss = [circle, line(-10.0, 5.1, 10.0, 5.1)];
    assert!(entity_cuts(&miss, 0).is_empty());
}

#[test]
fn a_figure_eight_bezier_is_cut_at_its_own_crossing() {
    let ctrl = [[0.0, 0.0], [4.0, 4.0], [-2.0, 4.0], [2.0, 0.0]];
    let crossing = bezier_self_crossing(&ctrl).expect("the fixture crosses itself");
    let curves = [CutCurve::Bezier {
        p0: ctrl[0],
        c1: ctrl[1],
        c2: ctrl[2],
        p3: ctrl[3],
    }];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(
        cuts.len(),
        2,
        "both branches through the double point: {cuts:?}"
    );
    assert!((cuts[0].param - crossing.t_lo).abs() < 1e-12);
    assert!((cuts[1].param - crossing.t_hi).abs() < 1e-12);
    assert!(cuts.iter().all(|c| c.by == 0));
}

#[test]
fn an_ellipse_cutter_crosses_a_line_twice() {
    let curves = [
        line(-10.0, 0.0, 10.0, 0.0),
        CutCurve::Ellipse {
            c: [0.0, 0.0],
            a: 4.0,
            b: 2.0,
            theta: 0.0,
        },
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    assert!((cuts[0].point[0] + 4.0).abs() < 1e-6);
    assert!((cuts[1].point[0] - 4.0).abs() < 1e-6);
}

#[test]
fn a_fit_spline_cutter_crosses_a_line() {
    let spline = FitSpline::new(&[[0.0, -2.0], [3.0, 2.0], [6.0, -2.0]], None, None)
        .expect("a valid fit spline");
    let curves = [line(-1.0, 0.0, 8.0, 0.0), CutCurve::FitSpline(spline)];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    assert!(cuts.iter().all(|c| c.by == 1 && c.point[1].abs() < 1e-6));
}

#[test]
fn an_ellipse_target_is_cut_and_its_seam_is_not_a_boundary() {
    // The query computes ellipse cuts (the trim plan refuses a middle trim
    // later). The line x = 4 touches the major vertex, exactly at the seam
    // angle 0, and must read as one cut there, not one at each end of the list.
    let curves = [
        CutCurve::Ellipse {
            c: [0.0, 0.0],
            a: 4.0,
            b: 2.0,
            theta: 0.0,
        },
        line(4.0, -3.0, 4.0, 3.0),
        line(0.0, -3.0, 0.0, 3.0),
    ];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 3, "{cuts:?}");
    assert_eq!(cuts.iter().filter(|c| c.by == 1).count(), 1);
}

#[test]
fn a_fit_spline_is_not_cut_at_its_own_piece_joints() {
    let spline = FitSpline::new(
        &[[0.0, 0.0], [3.0, 2.0], [6.0, 0.0], [9.0, 2.0]],
        None,
        None,
    )
    .expect("a valid fit spline");
    assert!(entity_cuts(&[CutCurve::FitSpline(spline)], 0).is_empty());
}

#[test]
fn a_fit_spline_crossing_itself_is_cut_on_both_branches() {
    // The first and the last piece cross near (2, 2): two cuts, one on each
    // branch, both with the target as the cutter.
    let spline = FitSpline::new(
        &[[0.0, 0.0], [4.0, 4.0], [4.0, 0.0], [0.0, 4.0]],
        None,
        None,
    )
    .expect("a valid fit spline");
    let curves = [CutCurve::FitSpline(spline)];
    let cuts = entity_cuts(&curves, 0);
    assert_eq!(cuts.len(), 2, "{cuts:?}");
    assert!(cuts.iter().all(|c| c.by == 0));
    let (p, q) = (cuts[0].point, cuts[1].point);
    assert!((p[0] - q[0]).hypot(p[1] - q[1]) < 1e-6, "one double point");
    assert!(cuts[0].param < cuts[1].param);
}

#[test]
fn an_out_of_range_target_has_no_cuts() {
    assert!(entity_cuts(&[line(0.0, 0.0, 1.0, 0.0)], 3).is_empty());
}

// ─── extension_hit ───

#[test]
fn a_line_extends_to_the_nearest_wall_ahead() {
    let curves = [
        line(0.0, 0.0, 5.0, 0.0),
        line(8.0, -1.0, 8.0, 1.0),
        line(12.0, -1.0, 12.0, 1.0),
    ];
    let hit = extension_hit(&curves, 0, End::End).expect("a wall ahead");
    assert_eq!(hit.by, 1, "{hit:?}");
    assert!(close(hit.point, [8.0, 0.0]));
    assert!(
        (hit.param - 1.6).abs() < 1e-12,
        "t = 8/5 in the target's own units"
    );
}

#[test]
fn a_line_extends_from_its_start_the_other_way() {
    let curves = [line(0.0, 0.0, 5.0, 0.0), line(-3.0, -1.0, -3.0, 1.0)];
    let back = extension_hit(&curves, 0, End::Start).expect("a wall behind the start");
    assert_eq!(back.by, 1);
    assert!(close(back.point, [-3.0, 0.0]));
    assert!((back.param + 0.6).abs() < 1e-12, "the unwrapped t = -3/5");
    assert!(extension_hit(&curves, 0, End::End).is_none());
}

#[test]
fn a_wall_behind_the_end_is_not_a_boundary() {
    let curves = [line(0.0, 0.0, 5.0, 0.0), line(2.0, -1.0, 2.0, 1.0)];
    assert!(extension_hit(&curves, 0, End::End).is_none());
    assert!(extension_hit(&curves, 0, End::Start).is_none());
}

#[test]
fn a_cutter_segment_the_ray_misses_is_not_a_boundary() {
    // The carrier line x = 8 is crossed by the extension, but the segment
    // itself stops above it.
    let curves = [line(0.0, 0.0, 5.0, 0.0), line(8.0, 1.0, 8.0, 3.0)];
    assert!(extension_hit(&curves, 0, End::End).is_none());
}

#[test]
fn a_ray_through_an_authored_point_stops_there() {
    let curves = [
        line(0.0, 0.0, 5.0, 0.0),
        CutCurve::Point { p: [7.0, 0.0] },
        line(9.0, -1.0, 9.0, 1.0),
    ];
    let hit = extension_hit(&curves, 0, End::End).expect("the point bounds it");
    assert_eq!(hit.by, 1);
    assert!(close(hit.point, [7.0, 0.0]));
}

#[test]
fn no_boundary_along_the_extension_is_none() {
    let curves = [
        line(0.0, 0.0, 5.0, 0.0),
        CutCurve::Circle {
            c: [3.0, 8.0],
            r: 1.0,
        },
    ];
    assert!(extension_hit(&curves, 0, End::End).is_none());
}

#[test]
fn a_near_tangent_graze_inside_the_gap_budget_is_one_extension_hit() {
    let graze = [
        line(0.0, 0.0, 5.0, 0.0),
        CutCurve::Circle {
            c: [10.0, 5.0 + 2e-5],
            r: 5.0,
        },
    ];
    let hit = extension_hit(&graze, 0, End::End).expect("the graze counts");
    assert_eq!(hit.by, 1);
    assert!((hit.point[0] - 10.0).abs() < 1e-3, "{hit:?}");
    let miss = [
        line(0.0, 0.0, 5.0, 0.0),
        CutCurve::Circle {
            c: [10.0, 5.1],
            r: 5.0,
        },
    ];
    assert!(extension_hit(&miss, 0, End::End).is_none());
}

#[test]
fn an_arc_extends_ccw_to_the_line_ahead() {
    // The upper half of a radius 5 circle. y = 4 meets the carrier at 53.13
    // degrees (on the arc) and 126.87 (beyond its end), so the end grows to
    // the second. y = -4 meets it in the gap either side of the start.
    let arc = CutCurve::Arc {
        c: [0.0, 0.0],
        r: 5.0,
        a0: 0.0,
        a1: 90.0,
    };
    let ahead = [arc.clone(), line(-10.0, 4.0, 10.0, 4.0)];
    let hit = extension_hit(&ahead, 0, End::End).expect("a boundary past the end");
    assert_eq!(hit.by, 1);
    assert!(close(hit.point, [-3.0, 4.0]), "{hit:?}");
    assert!((hit.param - 4.0_f64.atan2(-3.0)).abs() < 1e-9);
}

#[test]
fn an_arc_never_extends_past_its_own_start() {
    // A tangent at 45 degrees touches only inside the author's own sweep: the
    // gap from the end round to the start has no boundary.
    let tangent = [2.535_533_905_926_914, 4.535_533_905_926_914];
    let other = [4.535_533_905_926_914, 2.535_533_905_926_914];
    let curves = [
        CutCurve::Arc {
            c: [0.0, 0.0],
            r: 5.0,
            a0: 0.0,
            a1: 90.0,
        },
        line(tangent[0], tangent[1], other[0], other[1]),
    ];
    assert!(extension_hit(&curves, 0, End::End).is_none());
}

#[test]
fn an_arc_start_extends_cw_to_the_line_behind_it() {
    // The arc runs 90 to 180. The start (90) grows clockwise to y = 4 at 53.13
    // degrees; the end side has no boundary.
    let arc = CutCurve::Arc {
        c: [0.0, 0.0],
        r: 5.0,
        a0: 90.0,
        a1: 180.0,
    };
    let curves = [arc, line(-10.0, 4.0, 10.0, 4.0)];
    let hit = extension_hit(&curves, 0, End::Start).expect("a boundary before the start");
    assert!(close(hit.point, [3.0, 4.0]), "{hit:?}");
    assert!((hit.param - 4.0_f64.atan2(3.0)).abs() < 1e-9);
}

#[test]
fn only_a_line_and_an_arc_have_an_extension() {
    let curves = [
        CutCurve::Circle {
            c: [0.0, 0.0],
            r: 5.0,
        },
        CutCurve::Ellipse {
            c: [0.0, 0.0],
            a: 4.0,
            b: 2.0,
            theta: 0.0,
        },
        CutCurve::Point { p: [0.0, 0.0] },
        line(-10.0, 0.0, 10.0, 0.0),
    ];
    for target in 0..3 {
        assert!(extension_hit(&curves, target, End::End).is_none());
    }
    assert!(extension_hit(&curves, 9, End::End).is_none());
}
