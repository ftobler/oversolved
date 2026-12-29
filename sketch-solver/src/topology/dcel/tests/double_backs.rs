//! A published area never runs along one edge in both directions.

use super::helpers::{circle, line};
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
