//! Map one flat pattern to the neutral 2D primitives the DXF writer consumes.
//!
//! One primitive per flat edge, so a pick id names exactly the folded edge the
//! flat curve came from (K5): an outline or hole curve takes its source edge's
//! UUID; a bend zone or centre line takes its bend's id (the inner face's UUID);
//! a form takes its first face UUID; a rip is marked by the first surviving wall
//! face, because a shipped rip's `Rip.edges` is empty and its gap is nominal.
//!
//! Layers are the shop's vocabulary: `OUTLINE`, `HOLES`, `BEND_UP`,
//! `BEND_DOWN`, `BEND_CENTRE`, `FORMS`, `RIPS` and `NOTES` (the bend table).

use export_2d::{Drawing, Primitive, Style, Unit, P2};

use crate::codec::flat::FlatExportInput;
use crate::model::{BendDirection, BendLineKind, FlatCurve, FlatForm, FlatLoop, Node, SheetModel};

pub const OUTLINE_LAYER: &str = "OUTLINE";
pub const HOLES_LAYER: &str = "HOLES";
pub const BEND_UP_LAYER: &str = "BEND_UP";
pub const BEND_DOWN_LAYER: &str = "BEND_DOWN";
pub const BEND_CENTRE_LAYER: &str = "BEND_CENTRE";
pub const FORMS_LAYER: &str = "FORMS";
pub const RIPS_LAYER: &str = "RIPS";
pub const NOTES_LAYER: &str = "NOTES";

const OUTLINE_STYLE: u32 = 1;
const HOLES_STYLE: u32 = 2;
const BEND_UP_STYLE: u32 = 3;
const BEND_DOWN_STYLE: u32 = 4;
const BEND_CENTRE_STYLE: u32 = 5;
const FORMS_STYLE: u32 = 6;
const RIPS_STYLE: u32 = 7;
const NOTES_STYLE: u32 = 8;

/// The layers a flat DXF holds, in table order, whether or not a primitive uses
/// them. A shop template looks for a layer even on a flat with no rips.
pub const FLAT_LAYERS: [&str; 8] = [
    OUTLINE_LAYER,
    HOLES_LAYER,
    BEND_UP_LAYER,
    BEND_DOWN_LAYER,
    BEND_CENTRE_LAYER,
    FORMS_LAYER,
    RIPS_LAYER,
    NOTES_LAYER,
];

fn style(id: u32, layer: &str, pick: Option<String>) -> Style {
    Style::new(id, layer).with_pick(pick)
}

fn uuid_at(list: &[Option<String>], index: Option<u32>) -> Option<String> {
    let index = index? as usize;
    list.get(index).cloned().flatten()
}

fn bend_pick(model: &SheetModel, face_uuids: &[Option<String>], bend: u32) -> Option<String> {
    let bend = model.bends.get(bend as usize)?;
    bend.id.clone().or_else(|| {
        bend.inner_faces
            .first()
            .and_then(|face| uuid_at(face_uuids, Some(*face)))
    })
}

fn curve_primitive(curve: &FlatCurve, style: Style) -> Primitive {
    match curve {
        FlatCurve::Line { a, b, .. } => Primitive::Line {
            a: *a,
            b: *b,
            style,
        },
        FlatCurve::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } => Primitive::Arc {
            centre: *centre,
            radius: *radius,
            start_angle: *start_angle,
            end_angle: *end_angle,
            ccw: *ccw,
            style,
        },
        FlatCurve::Spline { poles, knots, .. } => Primitive::Spline {
            poles: poles.clone(),
            knots: knots.clone(),
            style,
        },
    }
}

fn loop_primitives(
    out: &mut Vec<Primitive>,
    lp: &FlatLoop,
    id: u32,
    layer: &str,
    edge_uuids: &[Option<String>],
) {
    for curve in lp {
        let pick = uuid_at(edge_uuids, curve.source_edge());
        out.push(curve_primitive(curve, style(id, layer, pick)));
    }
}

fn loop_points(lp: &FlatLoop) -> Vec<P2> {
    let mut points = Vec::new();
    for curve in lp {
        match curve {
            FlatCurve::Line { a, b, .. } => {
                points.push(*a);
                points.push(*b);
            }
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ..
            } => {
                let steps = 8.max(
                    ((end_angle - start_angle).abs() / (std::f64::consts::PI / 16.0)).ceil()
                        as usize,
                );
                for i in 0..=steps {
                    let t = *start_angle + (*end_angle - *start_angle) * i as f64 / steps as f64;
                    points.push([centre[0] + radius * t.cos(), centre[1] + radius * t.sin()]);
                }
            }
            FlatCurve::Spline { poles, .. } => {
                for pole in poles.iter().step_by(3) {
                    points.push(*pole);
                }
            }
        }
    }
    points
}

fn loop_centre(lp: &FlatLoop) -> P2 {
    let points = loop_points(lp);
    if points.is_empty() {
        return [0.0, 0.0];
    }
    let mut sum = [0.0, 0.0];
    for p in &points {
        sum[0] += p[0];
        sum[1] += p[1];
    }
    [sum[0] / points.len() as f64, sum[1] / points.len() as f64]
}

/// The owner element's name for a rip marker: its panel or bend index.
fn rip_owner_centre(model: &SheetModel, owner: Node) -> P2 {
    match owner {
        Node::Bend(index) => model
            .bends
            .get(index as usize)
            .map(|bend| {
                [
                    (bend.zone[0].a[0] + bend.zone[1].a[0]) / 2.0,
                    (bend.zone[0].a[1] + bend.zone[1].a[1]) / 2.0,
                ]
            })
            .unwrap_or([0.0, 0.0]),
        Node::Panel(index) => {
            // A panel rip has no zone line to follow. Its panel's own flat loops
            // are the nearest authored geometry, so the marker sits at their
            // centre rather than at an invented gap position.
            model
                .panels
                .get(index as usize)
                .and_then(|p| p.loops.first())
                .map(loop_centre)
                .unwrap_or([0.0, 0.0])
        }
    }
}

fn form_primitives(out: &mut Vec<Primitive>, input: &FlatExportInput, form: &FlatForm) {
    let pick = input
        .model
        .forms
        .get(form.form as usize)
        .and_then(|f| f.faces.first())
        .and_then(|face| uuid_at(&input.face_uuids, Some(*face)));
    for curve in &form.footprint {
        out.push(curve_primitive(
            curve,
            style(FORMS_STYLE, FORMS_LAYER, pick.clone()),
        ));
    }
}

fn rip_primitives(out: &mut Vec<Primitive>, input: &FlatExportInput) {
    let model = &input.model;
    for rip in &model.rips {
        let pick = rip
            .wall_faces
            .first()
            .and_then(|face| uuid_at(&input.face_uuids, Some(*face)))
            .or_else(|| (!rip.id.is_empty()).then(|| rip.id.clone()));
        if let Node::Bend(index) = rip.owner {
            if let Some(bend) = model.bends.get(index as usize) {
                for line in &bend.zone {
                    out.push(Primitive::Line {
                        a: line.a,
                        b: line.b,
                        style: style(RIPS_STYLE, RIPS_LAYER, pick.clone()),
                    });
                }
                continue;
            }
        }
        let at = rip_owner_centre(model, rip.owner);
        out.push(Primitive::Text {
            at,
            height: text_height(model),
            text: "RIP".to_string(),
            angle: 0.0,
            style: style(RIPS_STYLE, RIPS_LAYER, pick),
        });
    }
}

fn text_height(model: &SheetModel) -> f64 {
    (model.thickness * 1.5).max(2.5)
}

fn direction_word(direction: BendDirection) -> &'static str {
    match direction {
        BendDirection::Up => "UP",
        BendDirection::Down => "DOWN",
    }
}

/// One bend-table row as a shop-readable line. A 180 deg hem has no BD or OSSB,
/// so the row ends after BA instead of printing a zero.
pub fn bend_row_text(index: usize, row: &crate::model::BendTableRow) -> String {
    let mut text = format!(
        "BEND {} {} {:.1} R{:.2} K{:.3} BA{:.2}",
        index + 1,
        direction_word(row.direction),
        row.angle_deg,
        row.inner_radius,
        row.k,
        row.ba
    );
    if let Some(bd) = row.bend_deduction {
        text.push_str(&format!(" BD{bd:.2}"));
    }
    if let Some(ossb) = row.outer_setback {
        text.push_str(&format!(" OSSB{ossb:.2}"));
    }
    text
}

fn note_primitives(out: &mut Vec<Primitive>, input: &FlatExportInput) {
    let height = text_height(&input.model);
    let step = height * 1.6;
    let mut y = input.flat.bbox[1][1] + step;
    let x = input.flat.bbox[0][0];
    out.push(Primitive::Text {
        at: [x, y],
        height,
        text: format!("{} {} flat", input.part_name, input.body_name),
        angle: 0.0,
        style: style(NOTES_STYLE, NOTES_LAYER, None),
    });
    for (index, row) in input.flat.bend_table.iter().enumerate() {
        y += step;
        let pick = bend_pick(&input.model, &input.face_uuids, row.bend);
        out.push(Primitive::Text {
            at: [x, y],
            height,
            text: bend_row_text(index, row),
            angle: 0.0,
            style: style(NOTES_STYLE, NOTES_LAYER, pick),
        });
    }
}

/// Every primitive of one flat pattern, in draw order: outline, holes, bends,
/// forms, rips and (opt-in) the note block.
pub fn flat_primitives(input: &FlatExportInput) -> Vec<Primitive> {
    let mut out = Vec::new();
    loop_primitives(
        &mut out,
        &input.flat.outer,
        OUTLINE_STYLE,
        OUTLINE_LAYER,
        &input.edge_uuids,
    );
    for hole in &input.flat.holes {
        loop_primitives(&mut out, hole, HOLES_STYLE, HOLES_LAYER, &input.edge_uuids);
    }
    for line in &input.flat.bend_lines {
        let pick = bend_pick(&input.model, &input.face_uuids, line.bend);
        let (id, layer) = match line.kind {
            BendLineKind::ZoneStart | BendLineKind::ZoneEnd => {
                match input
                    .model
                    .bends
                    .get(line.bend as usize)
                    .map(|b| b.direction)
                {
                    Some(BendDirection::Down) => (BEND_DOWN_STYLE, BEND_DOWN_LAYER),
                    _ => (BEND_UP_STYLE, BEND_UP_LAYER),
                }
            }
            BendLineKind::Centre => (BEND_CENTRE_STYLE, BEND_CENTRE_LAYER),
        };
        out.push(Primitive::Line {
            a: line.a,
            b: line.b,
            style: style(id, layer, pick),
        });
    }
    for form in &input.flat.forms {
        form_primitives(&mut out, input, form);
    }
    rip_primitives(&mut out, input);
    if input.include_bend_table {
        note_primitives(&mut out, input);
    }
    out
}

/// The complete drawing, unit included. The writer never scales; the geometry
/// is already in the document's unit.
pub fn drawing(input: &FlatExportInput) -> Drawing {
    let unit = if input.unit == Unit::Inch.insunits() as u8 {
        Unit::Inch
    } else {
        Unit::Millimetre
    };
    Drawing::with_layers(unit, flat_primitives(input), FLAT_LAYERS)
}

/// The DXF text of one flat export. The wasm entry returns these bytes as they
/// are; a caller downloads them with a `.dxf` name.
pub fn flat_dxf(input: &FlatExportInput) -> Vec<u8> {
    export_2d::dxf::write_dxf(&drawing(input)).into_bytes()
}
