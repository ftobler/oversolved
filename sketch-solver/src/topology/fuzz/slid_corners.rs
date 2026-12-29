//! Tangent corners tied by two point-on-curve rows, with the ends slid apart as
//! far as those rows let them. An arm of its own: drawing it from the main
//! generator would re-roll every pinned seed.

use super::*;
use crate::topology::dcel::TopologyOut;

type Sketch = Vec<(String, InputEntity)>;

struct Case {
    /// The outline as drawn, its ends together.
    exact: Sketch,
    /// The same with the partner's end moved along its own curve by `slide`.
    slid: Sketch,
    slide: f64,
    contacts: Vec<Contact>,
}

fn contact(id: &str, kind: ContactKind, a: (&str, &str), b: (&str, &str)) -> Contact {
    let part = |(entity, point): (&str, &str)| ContactRef {
        entity: entity.to_string(),
        point: (!point.is_empty()).then(|| point.to_string()),
    };
    Contact {
        id: id.to_string(),
        kind,
        a: part(a),
        b: part(b),
    }
}

/// A tip arc, a line or an arc tangent at its start, and a line that closes the
/// outline. The closing line may cut through the arcs, which makes more areas.
fn slid_corner_case(seed: u32) -> Case {
    let mut rnd = Prng::new(seed ^ 0x51d0_c023);
    let r = 10f64.powf(-1.0 + 3.5 * rnd.next_f64());
    let c = [
        r * (4.0 * rnd.next_f64() - 2.0),
        r * (4.0 * rnd.next_f64() - 2.0),
    ];
    let a0 = 360.0 * rnd.next_f64();
    let sweep = 60.0 + 100.0 * rnd.next_f64();
    let tip = arc(c, r, a0, a0 + sweep);
    let (start, far) = (tip.start.unwrap(), tip.end.unwrap());
    let normal = [(start[0] - c[0]) / r, (start[1] - c[1]) / r];

    // The partner's curvature against the tip's, on the tip's side.
    let partner_r = r * (1.6 + 3.0 * rnd.next_f64());
    let shape = rnd.below(3);
    let bend = [0.0, -1.0 / partner_r, 1.0 / partner_r][shape];
    // An end this far along its own curve is still within the merge of the other.
    // A big sketch may miss by more and is welded too, but two arcs then meet
    // no better than any declared joint that far open, which the oracle names.
    let reach = (2.0 * MERGE / (1.0 / r - bend).abs()).sqrt();
    let slide = reach * (1.8 * rnd.next_f64() - 0.9);

    let length = r * (1.0 + 2.0 * rnd.next_f64());
    let reversed = rnd.chance(0.5);
    let degrees = |along: f64| (along / partner_r).to_degrees();
    let centre = |side: f64| [0, 1].map(|k| start[k] + side * partner_r * normal[k]);
    let along = |s: f64| [start[0] - s * normal[1], start[1] + s * normal[0]];
    // The partner with its end `s` past the corner, and the names of its ends:
    // the one at the corner and the other.
    let partner = |s: f64| match shape {
        0 if reversed => (line(along(-length), along(s)), "end", "start"),
        0 => (line(along(s), along(-length)), "start", "end"),
        1 => {
            let from = a0 + 180.0;
            let e = arc(centre(1.0), partner_r, from - degrees(s), from + 25.0);
            (e, "start", "end")
        }
        _ => {
            let e = arc(centre(-1.0), partner_r, a0 - 25.0, a0 + degrees(s));
            (e, "end", "start")
        }
    };
    let (_, own_end, other_end) = partner(0.0);
    let turn = rnd.below(3);
    let outline = |s: f64| {
        let side = partner(s).0;
        let from = if other_end == "end" {
            side.end
        } else {
            side.start
        };
        let mut entities = vec![
            ("tip".to_string(), tip.clone()),
            ("side".to_string(), side),
            ("base".to_string(), line(from.unwrap(), far)),
        ];
        entities.rotate_left(turn);
        entities
    };
    let mut contacts = vec![
        contact(
            "j1",
            ContactKind::Join,
            ("side", other_end),
            ("base", "start"),
        ),
        contact("j2", ContactKind::Join, ("base", "end"), ("tip", "end")),
        contact("on1", ContactKind::On, ("side", own_end), ("tip", "")),
        contact("on2", ContactKind::On, ("side", ""), ("tip", "start")),
    ];
    if rnd.chance(0.5) {
        let kind = ContactKind::Tangent { join: false };
        contacts.push(contact("t", kind, ("side", ""), ("tip", "")));
    }
    Case {
        exact: outline(0.0),
        slid: outline(slide),
        slide,
        contacts,
    }
}

#[test]
fn a_slid_tangent_corner_makes_the_areas_of_the_exact_one() {
    let (mut slid_past_the_merge, mut simple, mut judged) = (0, 0, 0);
    for seed in 0..200 {
        let case = slid_corner_case(seed);
        slid_past_the_merge += usize::from(case.slide.abs() > MERGE);
        let label = format!("seed {seed}, slid {:e}", case.slide);

        let exact = detect_topology(&case.exact, &[]);
        let out = detect_topology(&case.slid, &case.contacts);
        simple += usize::from(exact.surfaces.len() == 1);
        assert!(!exact.surfaces.is_empty(), "{label}: the outline is open");
        assert_eq!(out.vertices.len(), exact.vertices.len(), "{label}: corners");
        let sides = |out: &TopologyOut| {
            let mut sides: Vec<usize> = out.surfaces.iter().map(|s| s.boundary.len()).collect();
            sides.sort_unstable();
            sides
        };
        assert_eq!(sides(&out), sides(&exact), "{label}: sides");
        assert!(
            out.unmet_contacts.is_empty(),
            "{label}: {:?}",
            out.unmet_contacts
        );
        // A shallow cut can leave a lens too flat for the oracle to sample, slid
        // or not.
        if check_topology(&case.exact, &exact).is_empty() {
            judged += 1;
            let found = check_topology_with_contacts(&case.slid, &case.contacts, &out);
            assert!(found.is_empty(), "{label}: {found:?}");
        }
    }
    assert!(judged > 180, "{judged}");
    assert!(slid_past_the_merge > 180, "{slid_past_the_merge}");
    assert!(simple > 100, "most outlines are one area: {simple}");
}
