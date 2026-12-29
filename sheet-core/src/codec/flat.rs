//! The SHD1 wire: one flat pattern ready to export, plus the unit, the names
//! and the canonical UUID lists its pick ids are mapped through.
//!
//! It is its own magic and version, like every Rust boundary: the recognizer's
//! SHT1 reply may change without moving the export wire, and a stale TS codec
//! fails loudly instead of decoding a plausible pattern. The model and flat
//! bodies reuse the SHT1 field layout through the parent codec's writers.

use super::{
    r_opt_str, r_str, w_flat, w_model, w_opt_str, w_str, CodecError, CodecResult, Reader, Writer,
};
#[cfg(test)]
use crate::model::{FlatCurve, Rigid3};
use crate::model::{FlatPattern, SheetModel};

pub const MAGIC: &[u8; 4] = b"SHD1";
pub const VERSION: u8 = 1;

/// One flat export request. `unit` is the DXF `$INSUNITS` code (4 mm, 1 inch);
/// the geometry is already stated in that unit.
#[derive(Clone, Debug, PartialEq)]
pub struct FlatExportInput {
    pub unit: u8,
    pub part_name: String,
    pub body_name: String,
    pub include_bend_table: bool,
    pub model: SheetModel,
    pub flat: FlatPattern,
    pub face_uuids: Vec<Option<String>>,
    pub edge_uuids: Vec<Option<String>>,
}

pub fn encode_flat_input(input: &FlatExportInput) -> Vec<u8> {
    let mut w = Writer::default();
    for b in MAGIC {
        w.u8(*b);
    }
    w.u8(VERSION);
    w.u8(input.unit);
    w_str(&mut w, &input.part_name);
    w_str(&mut w, &input.body_name);
    w.u8(u8::from(input.include_bend_table));
    w_model(&mut w, &input.model);
    w_flat(&mut w, &input.flat);
    w.u32(input.face_uuids.len() as u32);
    for uuid in &input.face_uuids {
        w_opt_str(&mut w, uuid);
    }
    w.u32(input.edge_uuids.len() as u32);
    for uuid in &input.edge_uuids {
        w_opt_str(&mut w, uuid);
    }
    w.into_bytes()
}

pub fn decode_flat_input(input: &[u8]) -> CodecResult<FlatExportInput> {
    let mut r = Reader::new(input);
    let magic = r.take(4)?;
    if magic != MAGIC {
        return Err(CodecError::BadMagic);
    }
    let version = r.u8()?;
    if version != VERSION {
        return Err(CodecError::BadVersion(version));
    }
    let unit = r.u8()?;
    let part_name = r_str(&mut r)?;
    let body_name = r_str(&mut r)?;
    let include_bend_table = r.u8()? != 0;
    let model = super::reply::r_model(&mut r)?;
    let flat = super::reply::r_flat(&mut r)?;
    let face_count = r.u32()? as usize;
    let mut face_uuids = Vec::with_capacity(r.capacity_for(face_count, 1));
    for _ in 0..face_count {
        face_uuids.push(r_opt_str(&mut r)?);
    }
    let edge_count = r.u32()? as usize;
    let mut edge_uuids = Vec::with_capacity(r.capacity_for(edge_count, 1));
    for _ in 0..edge_count {
        edge_uuids.push(r_opt_str(&mut r)?);
    }
    Ok(FlatExportInput {
        unit,
        part_name,
        body_name,
        include_bend_table,
        model,
        flat,
        face_uuids,
        edge_uuids,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> FlatExportInput {
        FlatExportInput {
            unit: 4,
            part_name: "L".to_string(),
            body_name: "body1".to_string(),
            include_bend_table: true,
            model: SheetModel {
                thickness: 2.0,
                k_factor: crate::model::DEFAULT_K_FACTOR,
                default_radius: 2.0,
                fixed_panel: 0,
                panels: Vec::new(),
                bends: Vec::new(),
                rips: Vec::new(),
                forms: Vec::new(),
                tolerance: 2e-5,
            },
            flat: FlatPattern {
                outer: vec![FlatCurve::Line {
                    a: [0.0, 0.0],
                    b: [10.0, 0.0],
                    source_edge: Some(0),
                }],
                holes: vec![vec![
                    FlatCurve::Arc {
                        centre: [5.0, 0.5],
                        radius: 0.25,
                        start_angle: 0.0,
                        end_angle: 1.0,
                        ccw: true,
                        source_edge: Some(1),
                    },
                    FlatCurve::Spline {
                        poles: vec![[5.0, 0.5], [6.0, 0.6], [7.0, 0.4], [8.0, 0.5]],
                        knots: vec![0.0, 3.0],
                        source_edge: Some(2),
                    },
                ]],
                bend_lines: Vec::new(),
                forms: Vec::new(),
                bend_table: Vec::new(),
                fixed_frame: Rigid3::IDENTITY,
                area: 10.0,
                bbox: [[0.0, 0.0], [10.0, 1.0]],
                min_web: 1.0,
            },
            face_uuids: vec![Some("face-a".to_string())],
            edge_uuids: vec![Some("edge-a".to_string())],
        }
    }

    #[test]
    fn the_flat_export_input_round_trips_byte_identically() {
        let input = sample();
        let bytes = encode_flat_input(&input);
        assert_eq!(bytes[..4], *MAGIC);
        let back = decode_flat_input(&bytes).unwrap();
        assert_eq!(back, input);
        assert_eq!(encode_flat_input(&back), bytes);
    }

    #[test]
    fn a_bad_magic_version_or_truncation_is_a_codec_error() {
        let mut bytes = encode_flat_input(&sample());
        bytes[0] = b'X';
        assert_eq!(decode_flat_input(&bytes), Err(CodecError::BadMagic));
        let mut bytes = encode_flat_input(&sample());
        bytes[4] = 9;
        assert_eq!(decode_flat_input(&bytes), Err(CodecError::BadVersion(9)));
        let full = encode_flat_input(&sample());
        assert_eq!(decode_flat_input(&full[..9]), Err(CodecError::Eof));
    }
}
