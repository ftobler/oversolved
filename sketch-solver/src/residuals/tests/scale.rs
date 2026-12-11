use super::*;
use crate::tolerance::verdict_tol;

/// The face-plane noise of the bug report: the document origin projected into a
/// plane whose frame carries a few ulp of its own 20 mm coordinates.
const NOISE_X: f64 = -1.7763568394002505e-15;
const NOISE_Y: f64 = -8.304468224196171e-16;

fn coincident_to(x: f64, y: f64) -> Input {
    input(
        vec![point(0)],
        vec![0.0, 0.0],
        vec![cons(
            ConstraintKind::Coincident,
            ab(e_ref(0, PointSelector::Xy), Ref::External { x, y }),
        )],
    )
}

#[test]
fn a_collapsed_sketch_uses_the_modelled_floor() {
    // One point at the origin, tied to the projected origin's noise pair: the
    // bounding box is that noise, which is not a sketch length. The scale must
    // read the app's smallest modelled sketch, not 2e-15.
    let collapsed_inp = coincident_to(NOISE_X, NOISE_Y);
    let collapsed = Problem::new(&collapsed_inp);
    assert_eq!(collapsed.scale(), 0.01);
    // The width that floor buys: the report's own 1.96e-15 residual is inside
    // it, which is the whole fix. Before the floor the width was 1.96e-22.
    assert!(verdict_tol(collapsed.scale()) >= 1.96e-15);
    assert_eq!(verdict_tol(collapsed.scale()), 1e-9);

    // A real sketch keeps its own size: a 10-wide line measures 10.
    let wide = input(vec![line(0)], vec![0.0, 0.0, 10.0, 0.0], vec![]);
    assert_eq!(Problem::new(&wide).scale(), 10.0);

    // An empty or exactly collapsed sketch still takes the historical 1.0
    // fallback; the floor is for a nonzero box under the modelled size.
    let empty = input(vec![point(0)], vec![0.0, 0.0], vec![]);
    assert_eq!(Problem::new(&empty).scale(), 1.0);
}
