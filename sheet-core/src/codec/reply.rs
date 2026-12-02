//! The reply half of the SHT1 wire: the outcome, refusal and code-list
//! encoders and the reply decoder. Split from `codec.rs` so each half stays
//! under the file-size guide.

use super::*;

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_input() -> SheetFacts {
        SheetFacts {
            faces: vec![FaceFacts {
                surface: Surface::Plane {
                    origin: [0.0, 0.0, 2.0],
                    normal: [0.0, 0.0, 1.0],
                    xdir: [1.0, 0.0, 0.0],
                },
                outward_sign: 1.0,
                area: 6000.0,
                loops: vec![vec![
                    LoopEdge {
                        edge: 0,
                        reversed: false,
                    },
                    LoopEdge {
                        edge: 1,
                        reversed: false,
                    },
                ]],
            }],
            edges: vec![
                EdgeFacts {
                    curve: Curve::Line {
                        p0: [0.0, 0.0, 0.0],
                        p1: [100.0, 0.0, 0.0],
                    },
                    faces: vec![0],
                },
                EdgeFacts {
                    curve: Curve::Circle {
                        centre: [0.0, 0.0, 0.0],
                        axis: [0.0, 0.0, 1.0],
                        radius: 2.0,
                        p0: [2.0, 0.0, 0.0],
                        p1: [0.0, 2.0, 0.0],
                        sweep: std::f64::consts::FRAC_PI_2,
                    },
                    faces: vec![0],
                },
            ],
            uuids: vec![Some("u_fixed".to_string())],
            edge_uuids: vec![Some("e_0".to_string()), Some("e_1".to_string())],
            parent_uuid: vec![None],
            shape_tol: 1e-7,
            imported: false,
            seed: SheetSeed {
                fixed_face: Some("u_fixed".to_string()),
                k: 0.44,
                thickness: Some(2.0),
                default_radius: Some(2.0),
                rips: vec![RipSeed {
                    wall_faces: vec!["u_wall".to_string()],
                    gap: 0.2,
                    relief: Relief::Round { d: 4.0 },
                }],
                bend_k: vec![BendKSeed {
                    bend_id: "bend-1".to_string(),
                    k: 0.5,
                }],
                previous: PreviousIdMap {
                    panels: vec![PreviousElement {
                        id: "p1".to_string(),
                        faces: vec!["u_a".to_string()],
                    }],
                    bends: vec![PreviousElement {
                        id: "b1".to_string(),
                        faces: vec!["u_b".to_string()],
                    }],
                },
            },
        }
    }

    #[test]
    fn input_round_trips_byte_identically() {
        let facts = sample_input();
        let bytes = encode_input(&facts);
        let back = decode_input(&bytes).unwrap();
        assert_eq!(back, facts);
        assert_eq!(encode_input(&back), bytes);
    }

    #[test]
    fn a_bad_magic_or_version_is_a_codec_error() {
        let mut bytes = encode_input(&sample_input());
        bytes[0] = b'X';
        assert_eq!(decode_input(&bytes), Err(CodecError::BadMagic));
        let mut bytes = encode_input(&sample_input());
        bytes[4] = 9;
        assert_eq!(decode_input(&bytes), Err(CodecError::BadVersion(9)));
        let full = encode_input(&sample_input());
        assert_eq!(decode_input(&full[..8]), Err(CodecError::Eof));
    }

    #[test]
    fn the_code_lists_cover_every_variant() {
        let bytes = encode_codes();
        let mut r = Reader::new(&bytes);
        let refusals = r.u32().unwrap() as usize;
        assert_eq!(refusals, RefusalCode::ALL.len());
        let mut seen = Vec::new();
        for _ in 0..refusals {
            seen.push(r.u32().unwrap());
        }
        for code in RefusalCode::ALL {
            assert!(
                seen.contains(&(code.as_u16() as u32)),
                "missing refusal code {code:?}"
            );
        }
        let notes = r.u32().unwrap() as usize;
        assert_eq!(notes, NoteCode::ALL.len());
        let mut seen = Vec::new();
        for _ in 0..notes {
            seen.push(r.u32().unwrap());
        }
        for code in NoteCode::ALL {
            assert!(
                seen.contains(&(code.as_u16() as u32)),
                "missing note code {code:?}"
            );
        }
    }

    #[test]
    fn an_outcome_and_a_refusal_round_trip() {
        let mut outcome = SheetOutcome {
            model: SheetModel {
                thickness: 2.0,
                k_factor: 0.5,
                default_radius: 2.0,
                fixed_panel: 0,
                panels: vec![Panel {
                    id: Some("p1".to_string()),
                    a_faces: vec![0, 1],
                    b_faces: vec![2],
                    origin: [0.0; 3],
                    normal: [0.0, 0.0, 1.0],
                    loops: vec![vec![FlatCurve::Line {
                        a: [0.0, 0.0],
                        b: [10.0, 0.0],
                        source_edge: Some(0),
                    }]],
                    to_flat: Rigid3::IDENTITY,
                }],
                bends: Vec::new(),
                rips: vec![Rip {
                    id: "r1".to_string(),
                    wall_faces: vec![0, 1],
                    edges: vec![2],
                    gap: 0.2,
                    owner: Node::Panel(0),
                    corner: Relief::Round { d: 4.0 },
                }],
                forms: Vec::new(),
                tolerance: 2e-5,
            },
            flat: FlatPattern {
                outer: vec![FlatCurve::Arc {
                    centre: [1.0, 2.0],
                    radius: 3.0,
                    start_angle: 0.0,
                    end_angle: 1.5,
                    ccw: true,
                    source_edge: Some(3),
                }],
                holes: Vec::new(),
                bend_lines: Vec::new(),
                forms: Vec::new(),
                bend_table: Vec::new(),
                fixed_frame: Rigid3::IDENTITY,
                area: 12.5,
                bbox: [[0.0, 0.0], [10.0, 4.0]],
                min_web: 3.0,
            },
            notes: vec![SheetNote::with_faces(NoteCode::CylinderFit, vec![2])],
        };
        let roles = RoleTables {
            face_roles: vec![FaceRoleRow {
                face: 0,
                role: FaceRole::ASkin,
                panel: Some(0),
                bend: None,
            }],
            edge_roles: vec![EdgeRoleRow {
                edge: 0,
                role: EdgeRole::OutlineA,
                panel: Some(0),
                bend: None,
            }],
        };
        let bytes = encode_outcome(&outcome, &roles);
        match decode_reply(&bytes).unwrap() {
            Reply::Ok(mut back, back_roles) => {
                assert_eq!(back_roles, roles);
                assert_eq!(back.notes, outcome.notes);
                assert_eq!(back.model.thickness, 2.0);
                back.notes.clear();
                outcome.notes.clear();
                assert_eq!(*back, outcome);
            }
            Reply::Refusal(r) => panic!("decoded a refusal: {r:?}"),
        }
        let refusal = SheetRefusal::new(RefusalCode::ThicknessMismatch)
            .face(7)
            .with_numbers(2.03, 2.0)
            .hint([1.0, 2.0, 3.0]);
        let bytes = encode_refusal(&refusal);
        assert_eq!(decode_reply(&bytes).unwrap(), Reply::Refusal(refusal));
    }
}

/// A decoded reply, used by the Rust tests and by a bugreport reader. The TS
/// side has its own decoder over the same bytes.
#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    Ok(Box<SheetOutcome>, RoleTables),
    Refusal(SheetRefusal),
}

pub fn decode_reply(input: &[u8]) -> CodecResult<Reply> {
    let mut r = Reader::new(input);
    let magic = r.take(4)?;
    if magic != MAGIC {
        return Err(CodecError::BadMagic);
    }
    let version = r.u8()?;
    if version != VERSION {
        return Err(CodecError::BadVersion(version));
    }
    match r.u8()? {
        0 => Ok(Reply::Refusal(r_refusal(&mut r)?)),
        1 => {
            let model = r_model(&mut r)?;
            let flat = r_flat(&mut r)?;
            let n = r.u32()? as usize;
            let mut notes = Vec::with_capacity(r.capacity_for(n, 4));
            for _ in 0..n {
                let code = r_note_code(r.u32()?)?;
                notes.push(SheetNote {
                    code,
                    faces: r_u32_list(&mut r)?,
                    edges: r_u32_list(&mut r)?,
                });
            }
            let roles = r_roles(&mut r)?;
            Ok(Reply::Ok(
                Box::new(SheetOutcome { model, flat, notes }),
                roles,
            ))
        }
        _ => Err(CodecError::BadTag("reply")),
    }
}

fn r_refusal(r: &mut Reader<'_>) -> CodecResult<SheetRefusal> {
    let code = r_refusal_code(r.u32()?)?;
    let faces = r_u32_list(r)?;
    let edges = r_u32_list(r)?;
    let measured = r_opt_f64(r)?;
    let expected = r_opt_f64(r)?;
    let n = r.u32()? as usize;
    let mut hints = Vec::with_capacity(r.capacity_for(n, 12));
    for _ in 0..n {
        hints.push(P3Ref { point: r_vec3(r)? });
    }
    Ok(SheetRefusal {
        code,
        faces,
        edges,
        measured,
        expected,
        hints,
    })
}

fn r_refusal_code(v: u32) -> CodecResult<RefusalCode> {
    RefusalCode::ALL
        .iter()
        .copied()
        .find(|c| c.as_u16() as u32 == v)
        .ok_or(CodecError::BadTag("refusal code"))
}

fn r_note_code(v: u32) -> CodecResult<NoteCode> {
    NoteCode::ALL
        .iter()
        .copied()
        .find(|c| c.as_u16() as u32 == v)
        .ok_or(CodecError::BadTag("note code"))
}

pub(super) fn r_model(r: &mut Reader<'_>) -> CodecResult<SheetModel> {
    let thickness = r.f64()?;
    let k_factor = r.f64()?;
    let default_radius = r.f64()?;
    let fixed_panel = r.u32()?;
    let n = r.u32()? as usize;
    let mut panels = Vec::with_capacity(r.capacity_for(n, 4));
    for _ in 0..n {
        let id = r_opt_str(r)?;
        let a_faces = r_u32_list(r)?;
        let b_faces = r_u32_list(r)?;
        let origin = r_vec3(r)?;
        let normal = r_vec3(r)?;
        let lc = r.u32()? as usize;
        let mut loops = Vec::with_capacity(r.capacity_for(lc, 4));
        for _ in 0..lc {
            loops.push(r_loop(r)?);
        }
        panels.push(Panel {
            id,
            a_faces,
            b_faces,
            origin,
            normal,
            loops,
            to_flat: r_rigid(r)?,
        });
    }
    let nb = r.u32()? as usize;
    let mut bends = Vec::with_capacity(r.capacity_for(nb, 4));
    for _ in 0..nb {
        let id = r_opt_str(r)?;
        let kind = match r.u8()? {
            0 => BendKind::Cylindrical,
            1 => BendKind::Conical,
            2 => BendKind::Sharp,
            _ => return Err(CodecError::BadTag("bend kind")),
        };
        let from = r_node(r)?;
        let to = r_node(r)?;
        let axis_origin = r_vec3(r)?;
        let axis_dir = r_vec3(r)?;
        let inner_radius = r.f64()?;
        let bend_angle = r.f64()?;
        let direction = r_dir(r)?;
        let k = r.f64()?;
        let allowance = r.f64()?;
        let inner_faces = r_u32_list(r)?;
        let outer_faces = r_u32_list(r)?;
        let zone = [
            Line2 {
                a: r_vec2(r)?,
                b: r_vec2(r)?,
            },
            Line2 {
                a: r_vec2(r)?,
                b: r_vec2(r)?,
            },
        ];
        let centre = Line2 {
            a: r_vec2(r)?,
            b: r_vec2(r)?,
        };
        let reliefs = [r_relief(r)?, r_relief(r)?];
        bends.push(Bend {
            id,
            kind,
            from,
            to,
            axis: Line3 {
                origin: axis_origin,
                dir: axis_dir,
            },
            inner_radius,
            bend_angle,
            direction,
            k,
            allowance,
            inner_faces,
            outer_faces,
            zone,
            centre,
            reliefs,
        });
    }
    let nr = r.u32()? as usize;
    let mut rips = Vec::with_capacity(r.capacity_for(nr, 4));
    for _ in 0..nr {
        rips.push(Rip {
            id: r_str(r)?,
            wall_faces: r_u32_list(r)?,
            edges: r_u32_list(r)?,
            gap: r.f64()?,
            owner: r_node(r)?,
            corner: r_relief(r)?,
        });
    }
    let nf = r.u32()? as usize;
    let mut forms = Vec::with_capacity(r.capacity_for(nf, 4));
    for _ in 0..nf {
        let id = r_opt_str(r)?;
        let kind = match r.u8()? {
            0 => FormKind::Closed,
            1 => FormKind::Lanced,
            _ => return Err(CodecError::BadTag("form kind")),
        };
        let panel = r.u32()?;
        let faces = r_u32_list(r)?;
        let footprint = r_loop(r)?;
        let centre = r_vec2(r)?;
        forms.push(Form {
            id,
            kind,
            panel,
            faces,
            footprint,
            centre,
        });
    }
    let tolerance = r.f64()?;
    Ok(SheetModel {
        thickness,
        k_factor,
        default_radius,
        fixed_panel,
        panels,
        bends,
        rips,
        forms,
        tolerance,
    })
}

pub(super) fn r_flat(r: &mut Reader<'_>) -> CodecResult<FlatPattern> {
    let outer = r_loop(r)?;
    let nh = r.u32()? as usize;
    let mut holes = Vec::with_capacity(r.capacity_for(nh, 4));
    for _ in 0..nh {
        holes.push(r_loop(r)?);
    }
    let nl = r.u32()? as usize;
    let mut bend_lines = Vec::with_capacity(r.capacity_for(nl, 4));
    for _ in 0..nl {
        let bend = r.u32()?;
        let kind = match r.u8()? {
            0 => BendLineKind::ZoneStart,
            1 => BendLineKind::ZoneEnd,
            2 => BendLineKind::Centre,
            _ => return Err(CodecError::BadTag("bend line")),
        };
        bend_lines.push(FlatBendLine {
            bend,
            kind,
            a: r_vec2(r)?,
            b: r_vec2(r)?,
        });
    }
    let nf = r.u32()? as usize;
    let mut forms = Vec::with_capacity(r.capacity_for(nf, 4));
    for _ in 0..nf {
        forms.push(FlatForm {
            form: r.u32()?,
            footprint: r_loop(r)?,
            centre: r_vec2(r)?,
        });
    }
    let nt = r.u32()? as usize;
    let mut bend_table = Vec::with_capacity(r.capacity_for(nt, 4));
    for _ in 0..nt {
        bend_table.push(BendTableRow {
            bend: r.u32()?,
            angle_deg: r.f64()?,
            inner_radius: r.f64()?,
            direction: r_dir(r)?,
            k: r.f64()?,
            ba: r.f64()?,
            bend_deduction: r_opt_f64(r)?,
            outer_setback: r_opt_f64(r)?,
        });
    }
    Ok(FlatPattern {
        outer,
        holes,
        bend_lines,
        forms,
        bend_table,
        fixed_frame: r_rigid(r)?,
        area: r.f64()?,
        bbox: [r_vec2(r)?, r_vec2(r)?],
        min_web: r.f64()?,
    })
}

fn r_roles(r: &mut Reader<'_>) -> CodecResult<RoleTables> {
    let n = r.u32()? as usize;
    let mut face_roles = Vec::with_capacity(r.capacity_for(n, 4));
    for _ in 0..n {
        let face = r.u32()?;
        let role = match r.u8()? {
            0 => FaceRole::ASkin,
            1 => FaceRole::BSkin,
            2 => FaceRole::Side,
            3 => FaceRole::HoleWall,
            4 => FaceRole::Form,
            _ => return Err(CodecError::BadTag("face role")),
        };
        face_roles.push(FaceRoleRow {
            face,
            role,
            panel: r_opt_u32(r)?,
            bend: r_opt_u32(r)?,
        });
    }
    let m = r.u32()? as usize;
    let mut edge_roles = Vec::with_capacity(r.capacity_for(m, 4));
    for _ in 0..m {
        let edge = r.u32()?;
        let role = match r.u8()? {
            0 => EdgeRole::OutlineA,
            1 => EdgeRole::OutlineB,
            2 => EdgeRole::Tangent,
            3 => EdgeRole::Thickness,
            4 => EdgeRole::HoleA,
            5 => EdgeRole::HoleB,
            _ => return Err(CodecError::BadTag("edge role")),
        };
        edge_roles.push(EdgeRoleRow {
            edge,
            role,
            panel: r_opt_u32(r)?,
            bend: r_opt_u32(r)?,
        });
    }
    Ok(RoleTables {
        face_roles,
        edge_roles,
    })
}
