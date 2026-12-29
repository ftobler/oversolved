//! A published area never runs along one edge in both directions.

use super::helpers::{circle, ellipse, line};
use super::rect_lines;
use crate::topology::dcel::{detect_topology, InputEntity};
use crate::topology::oracle::{check_input, loop_area_centroid};

fn judged(geometry: &[(String, InputEntity)]) {
    let violations: Vec<String> = check_input(geometry).iter().map(|v| v.render()).collect();
    assert!(violations.is_empty(), "{violations:?}");
}

#[test]
fn a_line_that_ties_an_island_to_the_outline_is_no_side_of_the_area() {
    let mut geometry = rect_lines("o", 0.0, 0.0, 20.0, 20.0);
    geometry.extend(rect_lines("i", 8.0, 8.0, 12.0, 12.0));
    geometry.push(("tie".into(), line([0.0, 0.0], [8.0, 8.0])));
    judged(&geometry);
    let t = detect_topology(&geometry, &[]);
    assert_eq!(t.surfaces.len(), 2);
    let outer = t
        .surfaces
        .iter()
        .find(|s| loop_area_centroid(&s.boundary).0 > 100.0)
        .expect("the outline is an area");
    assert_eq!(outer.boundary.len(), 4, "the outline's own four sides");
    assert_eq!(outer.holes.len(), 1, "the island is its hole");
    assert!(!outer.face_entity_ids.contains(&"tie".to_string()));
}

/// A round outline whose bow is one arc, closed by a flat side, with a square in
/// the top of the bow, tied to the corner or loose.
#[test]
fn an_island_under_the_bow_of_one_arc_is_a_hole() {
    let a = crate::radians(30.0);
    let (x, y) = (10.0 * a.cos(), 10.0 * a.sin());
    let mut geometry = vec![
        (
            "bow".to_string(),
            InputEntity {
                center: Some([0.0, 0.0]),
                radius: Some(10.0),
                angle_start: Some(30.0),
                angle_end: Some(330.0),
                start: Some([x, y]),
                end: Some([x, -y]),
                ..Default::default()
            },
        ),
        ("flat".to_string(), line([x, -y], [x, y])),
    ];
    geometry.extend(rect_lines("i", -1.0, 5.0, 1.0, 7.0));
    for tied in [false, true] {
        if tied {
            geometry.push(("tie".into(), line([1.0, 5.0], [x, y])));
        }
        judged(&geometry);
        let t = detect_topology(&geometry, &[]);
        assert_eq!(t.surfaces.len(), 2, "tied {tied}");
        let holes: Vec<usize> = t.surfaces.iter().map(|s| s.holes.len()).collect();
        assert_eq!(holes.iter().sum::<usize>(), 1, "tied {tied}: {holes:?}");
    }
}

/// The two copies lie on each other, so the areas beside them must not join
/// through the seam: a circle drawn twice, with a line through it.
#[test]
fn a_circle_drawn_twice_and_cut_by_a_line_has_its_two_halves() {
    for (size, turn) in [
        (1.0, 0.0),
        (1.0, 90.0),
        (1.0, 41.0),
        (2e3, 41.0),
        (0.02, 77.0),
    ] {
        // Off the origin, so that the seam's own area is rounding, not zero.
        let c = [3.7 * size, 12.0 * size];
        let a = crate::radians(turn);
        let (dx, dy) = (9.0 * size * a.cos(), 9.0 * size * a.sin());
        let geometry = vec![
            (
                "cut".to_string(),
                line([c[0] - dx, c[1] - dy], [c[0] + dx, c[1] + dy]),
            ),
            ("one".to_string(), circle(c, 3.0 * size)),
            ("two".to_string(), circle(c, 3.0 * size)),
        ];
        let t = detect_topology(&geometry, &[]);
        let half = 4.5 * std::f64::consts::PI * size * size;
        assert_eq!(t.surfaces.len(), 2, "x{size} turned {turn}");
        for s in &t.surfaces {
            let area = loop_area_centroid(&s.boundary).0;
            assert!((area - half).abs() < 1e-9 * half, "{area} for {half}");
        }
        assert!(t.unclear_areas.is_empty());
    }
}

#[test]
fn two_nearly_coincident_ellipses_cut_by_a_line_keep_both_halves() {
    // A jittered duplicate ellipse no longer shares its twin's exact geometry,
    // but its crossings with the line still merge into the same vertices. The
    // side-by-side arcs must stay ordered at both ends so the two large halves
    // survive beside the thin lenses between the copies.
    let (a, b) = (450.0, 50.0);
    let shift = 6e-7;
    let geometry = vec![
        ("one".to_string(), ellipse([2300.0, 0.0], a, b, 90.0)),
        (
            "two".to_string(),
            ellipse([2300.0 + shift, shift], a, b, 90.0),
        ),
        (
            "cut".to_string(),
            line(
                [1764.4864953034162, -410.9139645808864],
                [2835.513504696584, 410.9139645808864],
            ),
        ),
    ];
    let t = detect_topology(&geometry, &[]);
    let half = std::f64::consts::PI * a * b / 2.0;
    let mut halves: Vec<f64> = t
        .surfaces
        .iter()
        .map(|s| loop_area_centroid(&s.boundary).0)
        .filter(|area| *area > 0.9 * half)
        .collect();
    halves.sort_by(|x, y| x.total_cmp(y));
    assert_eq!(halves.len(), 2, "both halves survive: {halves:?}");
    for area in halves {
        assert!((area - half).abs() < 1e-3 * half, "{area} vs {half}");
    }
}

#[test]
fn islands_strung_on_ties_are_holes_of_their_own() {
    let mut geometry = rect_lines("o", 0.0, 0.0, 30.0, 20.0);
    geometry.extend(rect_lines("i", 8.0, 8.0, 12.0, 12.0));
    geometry.push(("c".into(), circle([22.0, 10.0], 3.0)));
    geometry.push(("tie1".into(), line([0.0, 0.0], [8.0, 8.0])));
    geometry.push(("tie2".into(), line([12.0, 12.0], [19.0, 10.0])));
    geometry.push(("loose".into(), line([12.0, 8.0], [14.0, 5.0])));
    judged(&geometry);
    let t = detect_topology(&geometry, &[]);
    assert_eq!(t.surfaces.len(), 3);
    assert!(t.surfaces.iter().any(|s| s.holes.len() == 2));
    assert!(t.unmet_contacts.is_empty());
}
