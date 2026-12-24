//! Every enclosed region is an area, without exception (bug report
//! 20261223_2013_star_pattern, user decision 2026-12-23). The builder used to
//! withhold a traced face no single drawn loop seemed to hold, a guess that
//! turned on drawing direction and on line lengths: the star's pentagon stayed
//! empty because each of its sides also closes a shorter spike triangle.

use super::helpers::*;
use super::{rect_lines, total_area};
use crate::topology::dcel::{detect_topology, InputEntity, TopologyOut};
use crate::topology::oracle::{check_input, loop_area_centroid};
use geom_core::Vec2;

type Sketch = Vec<(String, InputEntity)>;

const PENTAGON_AREA: f64 = 152.17;
const SPIKE_AREA: f64 = 51.86;
const STAR_AREA: f64 = 411.45;

/// Build and judge: the independent oracle must agree with every case here.
fn areas_of(geom: &Sketch) -> TopologyOut {
    let violations: Vec<String> = check_input(geom).iter().map(|v| v.render()).collect();
    assert!(violations.is_empty(), "{violations:?}");
    detect_topology(geom, &[])
}

fn sorted_areas(t: &TopologyOut) -> Vec<f64> {
    let mut areas: Vec<f64> = t
        .surfaces
        .iter()
        .map(|s| loop_area_centroid(&s.boundary).0)
        .collect();
    areas.sort_by(f64::total_cmp);
    areas
}

/// The corners of a regular pentagon on radius `r`, the first one straight up.
fn pentagon(r: f64) -> [Vec2; 5] {
    std::array::from_fn(|k| {
        let a = std::f64::consts::TAU * k as f64 / 5.0;
        [-r * a.sin(), r * a.cos()]
    })
}

/// The closed star outline and its inner pentagon, in the report's own solved
/// coordinates and drawing order: the sides of the inner pentagon, then the ten
/// lines that join it to the outer corners.
fn star() -> Sketch {
    let outer: [Vec2; 5] = [
        [0.0, 17.5],
        [-16.643489, 5.407797],
        [-10.286242, -14.157797],
        [10.286242, -14.157797],
        [16.643489, 5.407797],
    ];
    let inner: [Vec2; 5] = [
        [0.0, -8.0],
        [7.608452, -2.472136],
        [4.702282, 6.472136],
        [-4.702282, 6.472136],
        [-7.608452, -2.472136],
    ];
    let mut geom: Sketch = (0..5)
        .map(|i| (format!("pent{i}"), line(inner[i], inner[(i + 1) % 5])))
        .collect();
    let spikes = [
        (outer[1], inner[3]),
        (inner[3], outer[0]),
        (outer[0], inner[2]),
        (inner[2], outer[4]),
        (outer[4], inner[1]),
        (inner[1], outer[3]),
        (outer[3], inner[0]),
        (inner[0], outer[2]),
        (outer[2], inner[4]),
        (inner[4], outer[1]),
    ];
    geom.extend(
        spikes
            .iter()
            .enumerate()
            .map(|(i, &(a, b))| (format!("spike{i}"), line(a, b))),
    );
    geom
}

/// The report's sketch as drawn: the star plus its construction scaffold, the
/// outer pentagon and the two circles the pentagons are inscribed in.
fn star_with_construction() -> Sketch {
    let outer = pentagon(17.5);
    let mut geom: Sketch = (0..5)
        .map(|i| {
            (
                format!("outer{i}"),
                as_construction(line(outer[i], outer[(i + 1) % 5])),
            )
        })
        .collect();
    geom.push(("rim".into(), as_construction(circle([0.0, 0.0], 17.5))));
    let mut lines = star();
    let spikes = lines.split_off(5);
    geom.extend(lines);
    geom.push(("core".into(), as_construction(circle([0.0, 0.0], 8.0))));
    geom.extend(spikes);
    geom
}

fn flipped(e: &InputEntity) -> InputEntity {
    InputEntity {
        start: e.end,
        end: e.start,
        ..e.clone()
    }
}

#[test]
fn the_star_fills_its_inner_pentagon() {
    let t = areas_of(&star_with_construction());
    assert_eq!(t.surfaces.len(), 6, "five spikes and the pentagon");
    let areas = sorted_areas(&t);
    for spike in &areas[..5] {
        assert!((spike - SPIKE_AREA).abs() < 0.01, "a spike is {spike}");
    }
    assert!(
        (areas[5] - PENTAGON_AREA).abs() < 0.01,
        "the pentagon is {}",
        areas[5]
    );
    assert!((total_area(&t) - STAR_AREA).abs() < 0.01);
}

#[test]
fn construction_does_not_change_the_areas() {
    // The report suspected construction geometry because making the inner circle
    // a normal one filled the pentagon. Construction must have no say at all:
    // not in which areas exist, nor in their sides, ids or order.
    let with = areas_of(&star_with_construction());
    let without = areas_of(&star());
    let shape = |t: &TopologyOut| -> Vec<_> {
        t.surfaces
            .iter()
            .map(|s| {
                let sides: Vec<_> = s
                    .boundary
                    .iter()
                    .map(|b| (b.id.clone(), b.geom.clone()))
                    .collect();
                (sides, s.face_entity_ids.clone(), s.holes.len())
            })
            .collect()
    };
    assert_eq!(shape(&with), shape(&without));
}

#[test]
fn drawing_direction_does_not_change_the_areas() {
    let base = star();
    for i in 0..base.len() {
        let mut geom = base.clone();
        geom[i].1 = flipped(&base[i].1);
        let t = areas_of(&geom);
        assert_eq!(t.surfaces.len(), 6, "with {} flipped", base[i].0);
        assert!((total_area(&t) - STAR_AREA).abs() < 0.01);
    }
}

#[test]
fn a_five_line_star_fills_its_middle() {
    // The pentagram: no line ends on the pentagon, every corner is a crossing.
    let tips = pentagon(10.0);
    let geom: Sketch = (0..5)
        .map(|i| {
            let k = i * 2;
            (format!("p{i}"), line(tips[k % 5], tips[(k + 2) % 5]))
        })
        .collect();
    assert_eq!(areas_of(&geom).surfaces.len(), 6);
}

#[test]
fn a_grid_of_lines_fills_every_cell() {
    for n in [3usize, 4, 5] {
        let end = 2.0 * n as f64;
        let geom: Sketch = (0..n)
            .flat_map(|i| {
                let at = 2.0 * i as f64;
                [
                    (format!("h{i}"), line([-1.0, at], [end, at])),
                    (format!("v{i}"), line([at, -1.0], [at, end])),
                ]
            })
            .collect();
        let t = areas_of(&geom);
        let cells = (n - 1) * (n - 1);
        assert_eq!(t.surfaces.len(), cells, "{n} x {n} lines");
        assert!((total_area(&t) - 4.0 * cells as f64).abs() < 1e-9);
    }
}

#[test]
fn corner_touching_squares_fill_the_middle_either_way_round() {
    // Four unit squares touching only at corners enclose a fifth. Whether it
    // was an area used to depend on the direction one of them was drawn in.
    let mut geom = rect_lines("a", 1.0, 0.0, 2.0, 1.0);
    geom.extend(rect_lines("b", 0.0, 1.0, 1.0, 2.0));
    geom.extend(rect_lines("c", 2.0, 1.0, 3.0, 2.0));
    geom.extend(rect_lines("d", 1.0, 2.0, 2.0, 3.0));
    let mut other_way = geom.clone();
    for (_, e) in &mut other_way[..4] {
        *e = flipped(e);
    }
    for sketch in [geom, other_way] {
        let t = areas_of(&sketch);
        assert_eq!(t.surfaces.len(), 5);
        assert!((total_area(&t) - 5.0).abs() < 1e-9);
    }
}
