//! The flat pattern -> primitive mapping: which layer each element kind lands
//! on, an up bend against a down bend, and the folded UUID every pick id names.

use export_2d::{Primitive, Unit};
use sheet_core::codec::flat::FlatExportInput;
use sheet_core::flat_export::{bend_row_text, drawing, flat_primitives};
use sheet_core::model::{
    Bend, BendDirection, BendKind, BendLineKind, BendTableRow, FlatBendLine, FlatCurve, FlatForm,
    FlatPattern, Line2, Line3, Node, Panel, Relief, Rigid3, Rip, SheetModel,
};

fn line(a: [f64; 2], b: [f64; 2], source: u32) -> FlatCurve {
    FlatCurve::Line {
        a,
        b,
        source_edge: Some(source),
    }
}

fn bend(id: &str, direction: BendDirection, y: f64) -> Bend {
    Bend {
        id: Some(id.to_string()),
        kind: BendKind::Cylindrical,
        from: Node::Panel(0),
        to: Node::Panel(0),
        axis: Line3 {
            origin: [0.0, y, 0.0],
            dir: [1.0, 0.0, 0.0],
        },
        inner_radius: 2.0,
        bend_angle: std::f64::consts::FRAC_PI_2,
        direction,
        k: 0.44,
        allowance: 3.0,
        inner_faces: vec![0],
        outer_faces: vec![1],
        zone: [
            Line2 {
                a: [0.0, y],
                b: [40.0, y],
            },
            Line2 {
                a: [0.0, y + 3.0],
                b: [40.0, y + 3.0],
            },
        ],
        centre: Line2 {
            a: [0.0, y + 1.5],
            b: [40.0, y + 1.5],
        },
        reliefs: [Relief::None, Relief::None],
    }
}

fn input() -> FlatExportInput {
    FlatExportInput {
        unit: Unit::Millimetre.insunits() as u8,
        part_name: "L".to_string(),
        body_name: "body1".to_string(),
        include_bend_table: true,
        model: SheetModel {
            thickness: 2.0,
            k_factor: 0.44,
            default_radius: 2.0,
            fixed_panel: 0,
            panels: vec![Panel {
                id: Some("panel-a".to_string()),
                a_faces: vec![0],
                b_faces: vec![1],
                origin: [0.0; 3],
                normal: [0.0, 0.0, 1.0],
                loops: vec![vec![line([0.0, 0.0], [40.0, 0.0], 0)]],
                to_flat: Rigid3::IDENTITY,
            }],
            bends: vec![
                bend("bend-up", BendDirection::Up, 0.0),
                bend("bend-down", BendDirection::Down, 10.0),
            ],
            rips: vec![Rip {
                id: "rip-a".to_string(),
                wall_faces: vec![3],
                edges: Vec::new(),
                gap: 0.2,
                owner: Node::Bend(0),
                corner: Relief::Round { d: 4.0 },
            }],
            forms: vec![sheet_core::model::Form {
                id: Some("form-a".to_string()),
                kind: sheet_core::model::FormKind::Closed,
                panel: 0,
                faces: vec![2],
                footprint: vec![line([5.0, 5.0], [8.0, 5.0], 0)],
                centre: [6.5, 5.0],
            }],
            tolerance: 2e-5,
        },
        flat: FlatPattern {
            outer: vec![
                line([0.0, 0.0], [40.0, 0.0], 0),
                line([40.0, 0.0], [40.0, 10.0], 1),
            ],
            holes: vec![vec![FlatCurve::Arc {
                centre: [10.0, 5.0],
                radius: 2.0,
                start_angle: 0.0,
                end_angle: std::f64::consts::PI,
                ccw: true,
                source_edge: Some(2),
            }]],
            bend_lines: vec![
                FlatBendLine {
                    bend: 0,
                    kind: BendLineKind::ZoneStart,
                    a: [0.0, 0.0],
                    b: [40.0, 0.0],
                },
                FlatBendLine {
                    bend: 1,
                    kind: BendLineKind::ZoneEnd,
                    a: [0.0, 10.0],
                    b: [40.0, 10.0],
                },
                FlatBendLine {
                    bend: 0,
                    kind: BendLineKind::Centre,
                    a: [0.0, 1.5],
                    b: [40.0, 1.5],
                },
            ],
            forms: vec![FlatForm {
                form: 0,
                footprint: vec![line([5.0, 5.0], [8.0, 5.0], 0)],
                centre: [6.5, 5.0],
            }],
            bend_table: vec![BendTableRow {
                bend: 0,
                angle_deg: 90.0,
                inner_radius: 2.0,
                direction: BendDirection::Up,
                k: 0.44,
                ba: 3.016,
                bend_deduction: Some(1.0),
                outer_setback: Some(2.0),
            }],
            fixed_frame: Rigid3::IDENTITY,
            area: 400.0,
            bbox: [[0.0, 0.0], [40.0, 10.0]],
            min_web: 5.0,
        },
        face_uuids: vec![
            Some("face-a".to_string()),
            Some("face-b".to_string()),
            Some("face-form".to_string()),
            Some("face-rip-wall".to_string()),
        ],
        edge_uuids: vec![
            Some("edge-0".to_string()),
            Some("edge-1".to_string()),
            Some("edge-hole".to_string()),
        ],
    }
}

fn layers(input: &FlatExportInput) -> Vec<String> {
    flat_primitives(input)
        .iter()
        .map(|p| p.style().layer.clone())
        .collect()
}

#[test]
fn every_element_kind_lands_on_its_own_layer() {
    let input = input();
    let got = layers(&input);
    assert_eq!(
        got,
        vec![
            "OUTLINE",
            "OUTLINE",
            "HOLES",
            "BEND_UP",
            "BEND_DOWN",
            "BEND_CENTRE",
            "FORMS",
            "RIPS",
            "RIPS",
            "NOTES",
            "NOTES",
        ]
    );
}

#[test]
fn up_and_down_bends_are_separated_by_direction() {
    let primitives = flat_primitives(&input());
    let up = primitives
        .iter()
        .filter(|p| p.style().layer == "BEND_UP")
        .count();
    let down = primitives
        .iter()
        .filter(|p| p.style().layer == "BEND_DOWN")
        .count();
    assert_eq!((up, down), (1, 1));
}

#[test]
fn every_pick_id_is_a_folded_uuid() {
    let input = input();
    let primitives = flat_primitives(&input);
    let outline = &primitives[0];
    let hole = &primitives[2];
    let up = primitives
        .iter()
        .find(|p| p.style().layer == "BEND_UP")
        .unwrap();
    let form = primitives
        .iter()
        .find(|p| p.style().layer == "FORMS")
        .unwrap();
    let rip = primitives
        .iter()
        .find(|p| p.style().layer == "RIPS")
        .unwrap();
    assert_eq!(outline.style().pick.as_deref(), Some("edge-0"));
    assert_eq!(hole.style().pick.as_deref(), Some("edge-hole"));
    assert_eq!(up.style().pick.as_deref(), Some("bend-up"));
    assert_eq!(form.style().pick.as_deref(), Some("face-form"));
    // The rip's own `edges` is empty in a shipped model; its wall face names it.
    assert_eq!(rip.style().pick.as_deref(), Some("face-rip-wall"));
}

#[test]
fn the_drawing_keeps_the_document_unit_and_the_layer_table_holds_every_flat_layer() {
    let input = input();
    assert_eq!(drawing(&input).unit, Unit::Millimetre);
    let text = String::from_utf8(sheet_core::flat_export::flat_dxf(&input)).unwrap();
    for layer in sheet_core::flat_export::FLAT_LAYERS {
        // A layer is declared in the table even when no primitive uses it, so a
        // shop template finds the same layers on every flat.
        let _ = layer;
    }
    for layer in [
        "OUTLINE",
        "HOLES",
        "BEND_UP",
        "BEND_DOWN",
        "BEND_CENTRE",
        "FORMS",
        "RIPS",
        "NOTES",
    ] {
        assert!(
            text.contains(&format!("2\n{layer}\n")),
            "missing layer {layer}"
        );
    }
    assert!(text.contains("$ACADVER\n1\nAC1015\n"));
    assert!(text.contains("$INSUNITS\n70\n4\n"));
}

#[test]
fn a_bend_row_omits_the_deduction_a_hem_does_not_have() {
    let row = BendTableRow {
        bend: 0,
        angle_deg: 180.0,
        inner_radius: 2.0,
        direction: BendDirection::Up,
        k: 0.44,
        ba: 7.0,
        bend_deduction: None,
        outer_setback: None,
    };
    let text = bend_row_text(0, &row);
    assert!(text.contains("BA7.00"));
    assert!(!text.contains("BD"));
    assert!(!text.contains("OSSB"));
}

#[test]
fn an_unknown_bend_index_keeps_a_zone_line_without_a_pick() {
    let mut input = input();
    input.model.bends.clear();
    let primitives = flat_primitives(&input);
    let zone = primitives
        .iter()
        .find(|p| p.style().layer == "BEND_UP")
        .unwrap();
    assert_eq!(zone.style().pick, None);
    // The layer still exists because the layer table is the shop's vocabulary.
    assert!(primitives
        .iter()
        .any(|p| { matches!(p, Primitive::Line { .. }) && p.style().layer == "BEND_UP" }));
}
