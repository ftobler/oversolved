//! DXF golden files: the writer's exact output over the primitive kinds the
//! sheet flat export emits. Regenerate deliberately with
//! `EXPORT2D_WRITE=1 cargo test -p export-2d --test dxf_golden`, then read the
//! diff; a golden is a reviewed artifact, never a test helper's side effect.

use std::path::Path;

use export_2d::dxf::write_dxf;
use export_2d::{Drawing, Primitive, Style, Unit};

fn line(a: [f64; 2], b: [f64; 2], layer: &str, pick: Option<&str>) -> Primitive {
    Primitive::Line {
        a,
        b,
        style: Style::new(1, layer).with_pick(pick.map(str::to_string)),
    }
}

fn square() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::LwPolyline {
            points: vec![[0.0, 0.0], [50.0, 0.0], [50.0, 30.0], [0.0, 30.0]],
            closed: true,
            style: Style::new(1, "OUTLINE").with_pick(Some("edge-outline".to_string())),
        }],
    )
}

fn arc() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::Arc {
            centre: [10.0, 10.0],
            radius: 5.0,
            start_angle: 0.0,
            end_angle: std::f64::consts::FRAC_PI_2,
            ccw: true,
            style: Style::new(2, "OUTLINE").with_pick(Some("edge-arc".to_string())),
        }],
    )
}

fn circle() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::Circle {
            centre: [0.0, 0.0],
            radius: 3.0,
            style: Style::new(3, "HOLES").with_pick(Some("edge-hole".to_string())),
        }],
    )
}

fn spline() -> Drawing {
    // A three-point fit: the Bezier-chain poles and the chord knots exactly as
    // `geom-core::fit_spline` reports them.
    let points = [[0.0, 0.0], [10.0, 8.0], [20.0, 0.0]];
    let fit = geom_core::fit_spline::FitSpline::new(&points, None, None).expect("spline");
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::Spline {
            poles: fit.poles(),
            knots: fit.knots().to_vec(),
            style: Style::new(4, "OUTLINE").with_pick(Some("edge-spline".to_string())),
        }],
    )
}

fn layers() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![
            line([0.0, 0.0], [100.0, 0.0], "OUTLINE", Some("edge-a")),
            line([0.0, -4.0], [100.0, -4.0], "BEND_UP", None),
            Primitive::Text {
                at: [0.0, -8.0],
                height: 2.5,
                text: "BEND 1 UP 90 R2.00".to_string(),
                angle: 0.0,
                style: Style::new(5, "NOTES"),
            },
        ],
    )
}

fn inch() -> Drawing {
    Drawing::new(
        Unit::Inch,
        vec![line([0.0, 0.0], [1.0, 0.5], "OUTLINE", None)],
    )
}

fn cases() -> Vec<(&'static str, Drawing)> {
    vec![
        ("square.dxf", square()),
        ("arc.dxf", arc()),
        ("circle.dxf", circle()),
        ("spline.dxf", spline()),
        ("layers.dxf", layers()),
        ("inch.dxf", inch()),
    ]
}

#[test]
fn dxf_goldens_match_the_writer() {
    let write = std::env::var("EXPORT2D_WRITE").is_ok();
    for (name, drawing) in cases() {
        let path = Path::new("tests/fixtures").join(name);
        let text = write_dxf(&drawing);
        if write {
            std::fs::write(&path, &text).expect("write golden");
            continue;
        }
        let golden = std::fs::read_to_string(&path).unwrap_or_else(|_| {
            panic!(
                "missing golden {name}; regenerate with EXPORT2D_WRITE=1 cargo test -p export-2d"
            )
        });
        assert_eq!(text, golden, "{name} drifted from the writer");
    }
}

#[test]
fn the_header_names_r2000_and_the_unit() {
    let text = write_dxf(&inch());
    assert!(text.contains("$ACADVER\n1\nAC1015\n"));
    assert!(text.contains("$INSUNITS\n70\n1\n"));
    let mm = write_dxf(&square());
    assert!(mm.contains("$INSUNITS\n70\n4\n"));
}

#[test]
fn a_spline_is_clamped_cubic_with_the_fit_chord_knots() {
    let text = write_dxf(&spline());
    // Three fit points, so seven poles and a knot vector of 4 + 3 + 4.
    assert!(text.contains("71\n3\n"));
    assert!(text.contains("72\n11\n"));
    assert!(text.contains("73\n7\n"));
    assert_eq!(text.matches("40\n").count(), 11);
}
