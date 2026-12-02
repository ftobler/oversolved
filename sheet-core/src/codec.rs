//! The SHT1 wire: `SheetFacts` plus `SheetSeed` in, one outcome or one refusal
//! out, little endian through the shared `solver-core` cursor.
//!
//! The magic and the version are checked before any body field is read, so a
//! stale TS codec (or a truncated buffer) fails loudly instead of decoding
//! plausible garbage. `tests/fixtures/codec_golden.bin` is the same file the TS
//! codec test writes and reads.

use crate::model::*;
use crate::refusal::*;
use solver_core::bytes::{Eof, Reader, Writer};

pub mod reply;
pub use reply::{decode_reply, Reply};

/// The SHD1 flat-DXF wire: the flat pattern plus the unit and the UUID lists
/// its pick ids come from.
pub mod flat;

pub const MAGIC: &[u8; 4] = b"SHT1";
pub const VERSION: u8 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodecError {
    Eof,
    BadMagic,
    BadVersion(u8),
    BadTag(&'static str),
    BadUtf8,
}

impl From<Eof> for CodecError {
    fn from(_: Eof) -> Self {
        CodecError::Eof
    }
}

impl std::fmt::Display for CodecError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CodecError::Eof => write!(f, "sheet codec: buffer ended early"),
            CodecError::BadMagic => write!(f, "sheet codec: not an SHT1 buffer"),
            CodecError::BadVersion(v) => write!(f, "sheet codec: unsupported version {v}"),
            CodecError::BadTag(what) => write!(f, "sheet codec: unknown {what} tag"),
            CodecError::BadUtf8 => write!(f, "sheet codec: invalid UTF-8 string"),
        }
    }
}

pub type CodecResult<T> = Result<T, CodecError>;

// ─── primitives ───

fn w_vec3(w: &mut Writer, v: P3) {
    w.f64(v[0]);
    w.f64(v[1]);
    w.f64(v[2]);
}

fn r_vec3(r: &mut Reader<'_>) -> CodecResult<P3> {
    Ok([r.f64()?, r.f64()?, r.f64()?])
}

fn w_vec2(w: &mut Writer, v: P2) {
    w.f64(v[0]);
    w.f64(v[1]);
}

fn r_vec2(r: &mut Reader<'_>) -> CodecResult<P2> {
    Ok([r.f64()?, r.f64()?])
}

fn w_str(w: &mut Writer, s: &str) {
    w.u32(s.len() as u32);
    for b in s.as_bytes() {
        w.u8(*b);
    }
}

fn r_str(r: &mut Reader<'_>) -> CodecResult<String> {
    let n = r.u32()? as usize;
    let bytes = r.take(n)?;
    String::from_utf8(bytes.to_vec()).map_err(|_| CodecError::BadUtf8)
}

fn w_opt_str(w: &mut Writer, s: &Option<String>) {
    match s {
        Some(v) => {
            w.u8(1);
            w_str(w, v);
        }
        None => w.u8(0),
    }
}

fn r_opt_str(r: &mut Reader<'_>) -> CodecResult<Option<String>> {
    match r.u8()? {
        0 => Ok(None),
        1 => Ok(Some(r_str(r)?)),
        _ => Err(CodecError::BadTag("option")),
    }
}

fn w_opt_f64(w: &mut Writer, v: Option<f64>) {
    match v {
        Some(x) => {
            w.u8(1);
            w.f64(x);
        }
        None => w.u8(0),
    }
}

fn r_opt_f64(r: &mut Reader<'_>) -> CodecResult<Option<f64>> {
    match r.u8()? {
        0 => Ok(None),
        1 => Ok(Some(r.f64()?)),
        _ => Err(CodecError::BadTag("option")),
    }
}

fn w_u32_list(w: &mut Writer, list: &[u32]) {
    w.u32(list.len() as u32);
    for v in list {
        w.u32(*v);
    }
}

fn r_u32_list(r: &mut Reader<'_>) -> CodecResult<Vec<u32>> {
    let n = r.u32()? as usize;
    let mut out = Vec::with_capacity(r.capacity_for(n, 4));
    for _ in 0..n {
        out.push(r.u32()?);
    }
    Ok(out)
}

fn w_str_list(w: &mut Writer, list: &[String]) {
    w.u32(list.len() as u32);
    for v in list {
        w_str(w, v);
    }
}

fn r_str_list(r: &mut Reader<'_>) -> CodecResult<Vec<String>> {
    let n = r.u32()? as usize;
    let mut out = Vec::with_capacity(r.capacity_for(n, 4));
    for _ in 0..n {
        out.push(r_str(r)?);
    }
    Ok(out)
}

// ─── facts ───

fn w_surface(w: &mut Writer, s: &Surface) {
    match s {
        Surface::Plane {
            origin,
            normal,
            xdir,
        } => {
            w.u8(0);
            w_vec3(w, *origin);
            w_vec3(w, *normal);
            w_vec3(w, *xdir);
        }
        Surface::Cylinder {
            origin,
            axis,
            radius,
            fitted,
        } => {
            w.u8(1);
            w_vec3(w, *origin);
            w_vec3(w, *axis);
            w.f64(*radius);
            w.u8(u8::from(*fitted));
        }
        Surface::Cone {
            origin,
            axis,
            radius,
            semi_angle,
        } => {
            w.u8(2);
            w_vec3(w, *origin);
            w_vec3(w, *axis);
            w.f64(*radius);
            w.f64(*semi_angle);
        }
        Surface::Sphere { origin, radius } => {
            w.u8(3);
            w_vec3(w, *origin);
            w.f64(*radius);
        }
        Surface::Torus {
            origin,
            axis,
            radius,
            minor_radius,
        } => {
            w.u8(4);
            w_vec3(w, *origin);
            w_vec3(w, *axis);
            w.f64(*radius);
            w.f64(*minor_radius);
        }
        Surface::Other { geom_type } => {
            w.u8(5);
            w.u32(*geom_type);
        }
    }
}

fn r_surface(r: &mut Reader<'_>) -> CodecResult<Surface> {
    Ok(match r.u8()? {
        0 => Surface::Plane {
            origin: r_vec3(r)?,
            normal: r_vec3(r)?,
            xdir: r_vec3(r)?,
        },
        1 => Surface::Cylinder {
            origin: r_vec3(r)?,
            axis: r_vec3(r)?,
            radius: r.f64()?,
            fitted: r.u8()? != 0,
        },
        2 => Surface::Cone {
            origin: r_vec3(r)?,
            axis: r_vec3(r)?,
            radius: r.f64()?,
            semi_angle: r.f64()?,
        },
        3 => Surface::Sphere {
            origin: r_vec3(r)?,
            radius: r.f64()?,
        },
        4 => Surface::Torus {
            origin: r_vec3(r)?,
            axis: r_vec3(r)?,
            radius: r.f64()?,
            minor_radius: r.f64()?,
        },
        5 => Surface::Other {
            geom_type: r.u32()?,
        },
        _ => return Err(CodecError::BadTag("surface")),
    })
}

fn w_curve(w: &mut Writer, c: &Curve) {
    match c {
        Curve::Line { p0, p1 } => {
            w.u8(0);
            w_vec3(w, *p0);
            w_vec3(w, *p1);
        }
        Curve::Circle {
            centre,
            axis,
            radius,
            p0,
            p1,
            sweep,
        } => {
            w.u8(1);
            w_vec3(w, *centre);
            w_vec3(w, *axis);
            w.f64(*radius);
            w_vec3(w, *p0);
            w_vec3(w, *p1);
            w.f64(*sweep);
        }
        Curve::Sampled { points, closed } => {
            w.u8(2);
            w.u32(points.len() as u32);
            for p in points {
                w_vec3(w, *p);
            }
            w.u8(u8::from(*closed));
        }
    }
}

fn r_curve(r: &mut Reader<'_>) -> CodecResult<Curve> {
    Ok(match r.u8()? {
        0 => Curve::Line {
            p0: r_vec3(r)?,
            p1: r_vec3(r)?,
        },
        1 => Curve::Circle {
            centre: r_vec3(r)?,
            axis: r_vec3(r)?,
            radius: r.f64()?,
            p0: r_vec3(r)?,
            p1: r_vec3(r)?,
            sweep: r.f64()?,
        },
        2 => {
            let n = r.u32()? as usize;
            let mut points = Vec::with_capacity(r.capacity_for(n, 24));
            for _ in 0..n {
                points.push(r_vec3(r)?);
            }
            Curve::Sampled {
                points,
                closed: r.u8()? != 0,
            }
        }
        _ => return Err(CodecError::BadTag("curve")),
    })
}

fn w_flat_curve(w: &mut Writer, c: &FlatCurve) {
    match c {
        FlatCurve::Line { a, b, source_edge } => {
            w.u8(0);
            w_opt_u32(w, *source_edge);
            w_vec2(w, *a);
            w_vec2(w, *b);
        }
        FlatCurve::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            source_edge,
        } => {
            w.u8(1);
            w_opt_u32(w, *source_edge);
            w_vec2(w, *centre);
            w.f64(*radius);
            w.f64(*start_angle);
            w.f64(*end_angle);
            w.u8(u8::from(*ccw));
        }
        FlatCurve::Spline {
            poles,
            knots,
            source_edge,
        } => {
            w.u8(2);
            w_opt_u32(w, *source_edge);
            w.u32(poles.len() as u32);
            for p in poles {
                w_vec2(w, *p);
            }
            w.u32(knots.len() as u32);
            for k in knots {
                w.f64(*k);
            }
        }
    }
}

fn r_flat_curve(r: &mut Reader<'_>) -> CodecResult<FlatCurve> {
    Ok(match r.u8()? {
        0 => FlatCurve::Line {
            source_edge: r_opt_u32(r)?,
            a: r_vec2(r)?,
            b: r_vec2(r)?,
        },
        1 => FlatCurve::Arc {
            source_edge: r_opt_u32(r)?,
            centre: r_vec2(r)?,
            radius: r.f64()?,
            start_angle: r.f64()?,
            end_angle: r.f64()?,
            ccw: r.u8()? != 0,
        },
        2 => {
            let n = r.u32()? as usize;
            let mut poles = Vec::with_capacity(r.capacity_for(n, 16));
            for _ in 0..n {
                poles.push(r_vec2(r)?);
            }
            let m = r.u32()? as usize;
            let mut knots = Vec::with_capacity(r.capacity_for(m, 8));
            for _ in 0..m {
                knots.push(r.f64()?);
            }
            FlatCurve::Spline {
                poles,
                knots,
                source_edge: r_opt_u32(r)?,
            }
        }
        _ => return Err(CodecError::BadTag("flat curve")),
    })
}

fn w_opt_u32(w: &mut Writer, v: Option<u32>) {
    match v {
        Some(x) => {
            w.u8(1);
            w.u32(x);
        }
        None => w.u8(0),
    }
}

fn r_opt_u32(r: &mut Reader<'_>) -> CodecResult<Option<u32>> {
    match r.u8()? {
        0 => Ok(None),
        1 => Ok(Some(r.u32()?)),
        _ => Err(CodecError::BadTag("option")),
    }
}

fn w_loop(w: &mut Writer, c: &FlatLoop) {
    w.u32(c.len() as u32);
    for curve in c {
        w_flat_curve(w, curve);
    }
}

fn r_loop(r: &mut Reader<'_>) -> CodecResult<FlatLoop> {
    let n = r.u32()? as usize;
    let mut out = Vec::with_capacity(r.capacity_for(n, 4));
    for _ in 0..n {
        out.push(r_flat_curve(r)?);
    }
    Ok(out)
}

fn w_rigid(w: &mut Writer, m: &Rigid3) {
    for v in m.rot {
        w.f64(v);
    }
    w_vec3(w, m.trans);
}

fn r_rigid(r: &mut Reader<'_>) -> CodecResult<Rigid3> {
    let mut rot = [0.0; 9];
    for v in &mut rot {
        *v = r.f64()?;
    }
    Ok(Rigid3 {
        rot,
        trans: r_vec3(r)?,
    })
}

fn w_node(w: &mut Writer, n: &Node) {
    match n {
        Node::Panel(i) => {
            w.u8(0);
            w.u32(*i);
        }
        Node::Bend(i) => {
            w.u8(1);
            w.u32(*i);
        }
    }
}

fn r_node(r: &mut Reader<'_>) -> CodecResult<Node> {
    Ok(match r.u8()? {
        0 => Node::Panel(r.u32()?),
        1 => Node::Bend(r.u32()?),
        _ => return Err(CodecError::BadTag("node")),
    })
}

fn w_relief(w: &mut Writer, relief: &Relief) {
    match relief {
        Relief::None => w.u8(0),
        Relief::Round { d } => {
            w.u8(1);
            w.f64(*d);
        }
        Relief::Square { w: width } => {
            w.u8(2);
            w.f64(*width);
        }
    }
}

fn r_relief(r: &mut Reader<'_>) -> CodecResult<Relief> {
    Ok(match r.u8()? {
        0 => Relief::None,
        1 => Relief::Round { d: r.f64()? },
        2 => Relief::Square { w: r.f64()? },
        _ => return Err(CodecError::BadTag("relief")),
    })
}

fn w_dir(w: &mut Writer, d: BendDirection) {
    w.u8(match d {
        BendDirection::Up => 0,
        BendDirection::Down => 1,
    });
}

fn r_dir(r: &mut Reader<'_>) -> CodecResult<BendDirection> {
    Ok(match r.u8()? {
        0 => BendDirection::Up,
        1 => BendDirection::Down,
        _ => return Err(CodecError::BadTag("direction")),
    })
}

// ─── input: facts and seed ───

pub fn encode_input(facts: &SheetFacts) -> Vec<u8> {
    let mut w = Writer::default();
    for b in MAGIC {
        w.u8(*b);
    }
    w.u8(VERSION);
    w.u32(facts.faces.len() as u32);
    for face in &facts.faces {
        w_surface(&mut w, &face.surface);
        w.f64(face.outward_sign);
        w.f64(face.area);
        w.u32(face.loops.len() as u32);
        for lp in &face.loops {
            w.u32(lp.len() as u32);
            for e in lp {
                w.u32(e.edge);
                w.u8(u8::from(e.reversed));
            }
        }
    }
    w.u32(facts.edges.len() as u32);
    for edge in &facts.edges {
        w_curve(&mut w, &edge.curve);
        w_u32_list(&mut w, &edge.faces);
    }
    w.u32(facts.uuids.len() as u32);
    for s in &facts.uuids {
        w_opt_str(&mut w, s);
    }
    w.u32(facts.edge_uuids.len() as u32);
    for s in &facts.edge_uuids {
        w_opt_str(&mut w, s);
    }
    w.u32(facts.parent_uuid.len() as u32);
    for s in &facts.parent_uuid {
        w_opt_str(&mut w, s);
    }
    w.f64(facts.shape_tol);
    w.u8(u8::from(facts.imported));
    w_seed(&mut w, &facts.seed);
    w.into_bytes()
}

fn w_seed(w: &mut Writer, seed: &SheetSeed) {
    w_opt_str(w, &seed.fixed_face);
    w.f64(seed.k);
    w_opt_f64(w, seed.thickness);
    w_opt_f64(w, seed.default_radius);
    w.u32(seed.rips.len() as u32);
    for rip in &seed.rips {
        w_str_list(w, &rip.wall_faces);
        w.f64(rip.gap);
        w_relief(w, &rip.relief);
    }
    w.u32(seed.bend_k.len() as u32);
    for bk in &seed.bend_k {
        w_str(w, &bk.bend_id);
        w.f64(bk.k);
    }
    w_previous(w, &seed.previous);
}

fn r_seed(r: &mut Reader<'_>) -> CodecResult<SheetSeed> {
    let fixed_face = r_opt_str(r)?;
    let k = r.f64()?;
    let thickness = r_opt_f64(r)?;
    let default_radius = r_opt_f64(r)?;
    let n = r.u32()? as usize;
    let mut rips = Vec::with_capacity(r.capacity_for(n, 8));
    for _ in 0..n {
        rips.push(RipSeed {
            wall_faces: r_str_list(r)?,
            gap: r.f64()?,
            relief: r_relief(r)?,
        });
    }
    let m = r.u32()? as usize;
    let mut bend_k = Vec::with_capacity(r.capacity_for(m, 8));
    for _ in 0..m {
        bend_k.push(BendKSeed {
            bend_id: r_str(r)?,
            k: r.f64()?,
        });
    }
    Ok(SheetSeed {
        fixed_face,
        k,
        thickness,
        default_radius,
        rips,
        bend_k,
        previous: r_previous(r)?,
    })
}

fn w_previous(w: &mut Writer, p: &PreviousIdMap) {
    for list in [&p.panels, &p.bends] {
        w.u32(list.len() as u32);
        for e in list {
            w_str(w, &e.id);
            w_str_list(w, &e.faces);
        }
    }
}

fn r_previous(r: &mut Reader<'_>) -> CodecResult<PreviousIdMap> {
    Ok(PreviousIdMap {
        panels: r_previous_list(r)?,
        bends: r_previous_list(r)?,
    })
}

fn r_previous_list(r: &mut Reader<'_>) -> CodecResult<Vec<PreviousElement>> {
    let n = r.u32()? as usize;
    let mut out = Vec::with_capacity(r.capacity_for(n, 8));
    for _ in 0..n {
        out.push(PreviousElement {
            id: r_str(r)?,
            faces: r_str_list(r)?,
        });
    }
    Ok(out)
}

pub fn decode_input(input: &[u8]) -> CodecResult<SheetFacts> {
    let mut r = Reader::new(input);
    let magic = r.take(4)?;
    if magic != MAGIC {
        return Err(CodecError::BadMagic);
    }
    let version = r.u8()?;
    if version != VERSION {
        return Err(CodecError::BadVersion(version));
    }
    let face_count = r.u32()? as usize;
    let mut faces = Vec::with_capacity(r.capacity_for(face_count, 4));
    for _ in 0..face_count {
        let surface = r_surface(&mut r)?;
        let outward_sign = r.f64()?;
        let area = r.f64()?;
        let loop_count = r.u32()? as usize;
        let mut loops = Vec::with_capacity(r.capacity_for(loop_count, 4));
        for _ in 0..loop_count {
            let n = r.u32()? as usize;
            let mut lp = Vec::with_capacity(r.capacity_for(n, 5));
            for _ in 0..n {
                lp.push(LoopEdge {
                    edge: r.u32()?,
                    reversed: r.u8()? != 0,
                });
            }
            loops.push(lp);
        }
        faces.push(FaceFacts {
            surface,
            outward_sign,
            area,
            loops,
        });
    }
    let edge_count = r.u32()? as usize;
    let mut edges = Vec::with_capacity(r.capacity_for(edge_count, 4));
    for _ in 0..edge_count {
        edges.push(EdgeFacts {
            curve: r_curve(&mut r)?,
            faces: r_u32_list(&mut r)?,
        });
    }
    let uuid_count = r.u32()? as usize;
    let mut uuids = Vec::with_capacity(r.capacity_for(uuid_count, 1));
    for _ in 0..uuid_count {
        uuids.push(r_opt_str(&mut r)?);
    }
    let edge_uuid_count = r.u32()? as usize;
    let mut edge_uuids = Vec::with_capacity(r.capacity_for(edge_uuid_count, 1));
    for _ in 0..edge_uuid_count {
        edge_uuids.push(r_opt_str(&mut r)?);
    }
    let parent_count = r.u32()? as usize;
    let mut parent_uuid = Vec::with_capacity(r.capacity_for(parent_count, 1));
    for _ in 0..parent_count {
        parent_uuid.push(r_opt_str(&mut r)?);
    }
    let shape_tol = r.f64()?;
    let imported = r.u8()? != 0;
    let seed = r_seed(&mut r)?;
    Ok(SheetFacts {
        faces,
        edges,
        uuids,
        edge_uuids,
        parent_uuid,
        shape_tol,
        imported,
        seed,
    })
}

// ─── output ───

pub fn encode_outcome(outcome: &SheetOutcome, roles: &RoleTables) -> Vec<u8> {
    let mut w = Writer::default();
    for b in MAGIC {
        w.u8(*b);
    }
    w.u8(VERSION);
    w.u8(1);
    w_model(&mut w, &outcome.model);
    w_flat(&mut w, &outcome.flat);
    w.u32(outcome.notes.len() as u32);
    for note in &outcome.notes {
        w.u32(note.code.as_u16() as u32);
        w_u32_list(&mut w, &note.faces);
        w_u32_list(&mut w, &note.edges);
    }
    w_roles(&mut w, roles);
    w.into_bytes()
}

pub fn encode_refusal(refusal: &SheetRefusal) -> Vec<u8> {
    let mut w = Writer::default();
    for b in MAGIC {
        w.u8(*b);
    }
    w.u8(VERSION);
    w.u8(0);
    w.u32(refusal.code.as_u16() as u32);
    w_u32_list(&mut w, &refusal.faces);
    w_u32_list(&mut w, &refusal.edges);
    w_opt_f64(&mut w, refusal.measured);
    w_opt_f64(&mut w, refusal.expected);
    w.u32(refusal.hints.len() as u32);
    for hint in &refusal.hints {
        w_vec3(&mut w, hint.point);
    }
    w.into_bytes()
}

fn w_model(w: &mut Writer, m: &SheetModel) {
    w.f64(m.thickness);
    w.f64(m.k_factor);
    w.f64(m.default_radius);
    w.u32(m.fixed_panel);
    w.u32(m.panels.len() as u32);
    for p in &m.panels {
        w_opt_str(w, &p.id);
        w_u32_list(w, &p.a_faces);
        w_u32_list(w, &p.b_faces);
        w_vec3(w, p.origin);
        w_vec3(w, p.normal);
        w.u32(p.loops.len() as u32);
        for lp in &p.loops {
            w_loop(w, lp);
        }
        w_rigid(w, &p.to_flat);
    }
    w.u32(m.bends.len() as u32);
    for b in &m.bends {
        w_opt_str(w, &b.id);
        w.u8(match b.kind {
            BendKind::Cylindrical => 0,
            BendKind::Conical => 1,
            BendKind::Sharp => 2,
        });
        w_node(w, &b.from);
        w_node(w, &b.to);
        w_vec3(w, b.axis.origin);
        w_vec3(w, b.axis.dir);
        w.f64(b.inner_radius);
        w.f64(b.bend_angle);
        w_dir(w, b.direction);
        w.f64(b.k);
        w.f64(b.allowance);
        w_u32_list(w, &b.inner_faces);
        w_u32_list(w, &b.outer_faces);
        for line in &b.zone {
            w_vec2(w, line.a);
            w_vec2(w, line.b);
        }
        w_vec2(w, b.centre.a);
        w_vec2(w, b.centre.b);
        w_relief(w, &b.reliefs[0]);
        w_relief(w, &b.reliefs[1]);
    }
    w.u32(m.rips.len() as u32);
    for rip in &m.rips {
        w_str(w, &rip.id);
        w_u32_list(w, &rip.wall_faces);
        w_u32_list(w, &rip.edges);
        w.f64(rip.gap);
        w_node(w, &rip.owner);
        w_relief(w, &rip.corner);
    }
    w.u32(m.forms.len() as u32);
    for form in &m.forms {
        w_opt_str(w, &form.id);
        w.u8(match form.kind {
            FormKind::Closed => 0,
            FormKind::Lanced => 1,
        });
        w.u32(form.panel);
        w_u32_list(w, &form.faces);
        w_loop(w, &form.footprint);
        w_vec2(w, form.centre);
    }
    w.f64(m.tolerance);
}

fn w_flat(w: &mut Writer, f: &FlatPattern) {
    w_loop(w, &f.outer);
    w.u32(f.holes.len() as u32);
    for lp in &f.holes {
        w_loop(w, lp);
    }
    w.u32(f.bend_lines.len() as u32);
    for line in &f.bend_lines {
        w.u32(line.bend);
        w.u8(match line.kind {
            BendLineKind::ZoneStart => 0,
            BendLineKind::ZoneEnd => 1,
            BendLineKind::Centre => 2,
        });
        w_vec2(w, line.a);
        w_vec2(w, line.b);
    }
    w.u32(f.forms.len() as u32);
    for form in &f.forms {
        w.u32(form.form);
        w_loop(w, &form.footprint);
        w_vec2(w, form.centre);
    }
    w.u32(f.bend_table.len() as u32);
    for row in &f.bend_table {
        w.u32(row.bend);
        w.f64(row.angle_deg);
        w.f64(row.inner_radius);
        w_dir(w, row.direction);
        w.f64(row.k);
        w.f64(row.ba);
        w_opt_f64(w, row.bend_deduction);
        w_opt_f64(w, row.outer_setback);
    }
    w_rigid(w, &f.fixed_frame);
    w.f64(f.area);
    w_vec2(w, f.bbox[0]);
    w_vec2(w, f.bbox[1]);
    w.f64(f.min_web);
}

fn w_roles(w: &mut Writer, roles: &RoleTables) {
    w.u32(roles.face_roles.len() as u32);
    for row in &roles.face_roles {
        w.u32(row.face);
        w.u8(match row.role {
            FaceRole::ASkin => 0,
            FaceRole::BSkin => 1,
            FaceRole::Side => 2,
            FaceRole::HoleWall => 3,
            FaceRole::Form => 4,
        });
        w_opt_u32(w, row.panel);
        w_opt_u32(w, row.bend);
    }
    w.u32(roles.edge_roles.len() as u32);
    for row in &roles.edge_roles {
        w.u32(row.edge);
        w.u8(match row.role {
            EdgeRole::OutlineA => 0,
            EdgeRole::OutlineB => 1,
            EdgeRole::Tangent => 2,
            EdgeRole::Thickness => 3,
            EdgeRole::HoleA => 4,
            EdgeRole::HoleB => 5,
        });
        w_opt_u32(w, row.panel);
        w_opt_u32(w, row.bend);
    }
}

/// The code lists `sheetMessages.ts` is held exhaustive against: refusal count
/// and codes, then note count and codes.
pub fn encode_codes() -> Vec<u8> {
    let mut w = Writer::default();
    w.u32(RefusalCode::ALL.len() as u32);
    for code in RefusalCode::ALL {
        w.u32(code.as_u16() as u32);
    }
    w.u32(NoteCode::ALL.len() as u32);
    for code in NoteCode::ALL {
        w.u32(code.as_u16() as u32);
    }
    w.into_bytes()
}
