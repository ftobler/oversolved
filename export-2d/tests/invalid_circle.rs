//! A Circle with a non-finite, zero or negative radius is never emitted by any
//! of the three writers, the same guard Arc and EllipseArc already carry.

use export_2d::dxf::write_dxf;
use export_2d::pdf::{write_pdf, Page};
use export_2d::style::{StyleDef, StyleTable};
use export_2d::svg::{write_svg, Group, Mode};
use export_2d::{Drawing, Primitive, Style, Unit};

fn styles() -> StyleTable {
    StyleTable::new([StyleDef::new(1, 0.25, "VISIBLE")])
}

fn invalid_circles() -> Vec<Primitive> {
    [f64::NAN, f64::NEG_INFINITY, -2.0, 0.0]
        .into_iter()
        .map(|radius| Primitive::Circle {
            centre: [10.0, 20.0],
            radius,
            style: Style::new(1, "VISIBLE"),
        })
        .collect()
}

#[test]
fn svg_pdf_and_dxf_emit_no_invalid_circle() {
    let primitives = invalid_circles();

    let svg = write_svg(
        [100.0, 50.0],
        &[Group {
            key: "g",
            primitives: &primitives,
        }],
        &styles(),
        Mode::Export,
    );
    assert!(!svg.contains("<circle"), "{svg}");
    assert!(!svg.contains("<path"), "{svg}");

    let pdf = write_pdf(
        &[Page {
            label: "s1".to_string(),
            size_mm: [100.0, 50.0],
            primitives: primitives.clone(),
        }],
        &styles(),
        "",
    );
    let text = String::from_utf8(pdf.bytes).expect("PDF is ASCII");
    assert!(!text.contains(" m\n"), "{text}");
    assert!(!text.contains(" c\n"), "{text}");
    assert!(!text.contains(" f\n"), "{text}");

    let dxf = write_dxf(&Drawing::new(Unit::Millimetre, primitives).with_styles(styles()));
    assert!(!dxf.contains("CIRCLE"), "{dxf}");
    assert!(!dxf.contains("SOLID"), "{dxf}");
}

#[test]
fn each_writer_still_emits_a_valid_circle() {
    let valid = vec![Primitive::Circle {
        centre: [10.0, 20.0],
        radius: 4.0,
        style: Style::new(1, "VISIBLE"),
    }];

    let svg = write_svg(
        [100.0, 50.0],
        &[Group {
            key: "g",
            primitives: &valid,
        }],
        &styles(),
        Mode::Export,
    );
    assert!(svg.contains("<circle"), "{svg}");

    let pdf = write_pdf(
        &[Page {
            label: "s1".to_string(),
            size_mm: [100.0, 50.0],
            primitives: valid.clone(),
        }],
        &styles(),
        "",
    );
    let text = String::from_utf8(pdf.bytes).expect("PDF is ASCII");
    assert!(text.contains(" m\n"), "{text}");
    assert!(text.contains("\nS\n"), "{text}");

    let dxf = write_dxf(&Drawing::new(Unit::Millimetre, valid).with_styles(styles()));
    assert!(dxf.contains("CIRCLE"), "{dxf}");
}
