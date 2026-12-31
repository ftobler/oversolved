//! The `DVP1` decoder.
//!
//! Every read is checked, every count is bounded by what the buffer could still
//! hold, and every reference is validated after the rows are read. A truncated
//! or corrupt buffer is a named [`DecodeError`] at any prefix length, never a
//! panic and never a partially trusted projection.

use std::fmt;

use super::bytes::{Eof, Reader};
use super::types::{
    Body, Curve2d, DepthExtent, EdgeGeom, EdgeRow, FaceRow, Frame, KnurlPattern, Projection,
    Region, RegionCurve, RegionLoop, Segment, SurfaceFacts, ThreadMark, ThreadRow, Vec3, VertexRow,
    DVP_MAGIC, DVP_VERSION,
};

/// Why a `DVP1` buffer was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    /// Magic is not `DVP1`.
    BadMagic([u8; 4]),
    /// The layout version is not one this decoder knows.
    UnknownVersion(u8),
    /// A read ran off the end of the buffer.
    Truncated { at: usize, need: usize },
    /// A string table entry is not UTF-8.
    BadUtf8 { at: usize },
    /// The unit scale is not a positive finite number.
    BadUnit,
    /// An edge kind byte is outside 0..=3.
    BadEdgeKind(u8),
    /// A surface code byte is outside 0..=5.
    BadSurfaceCode(u8),
    /// A segment class sets a bit this layout does not define.
    BadSegmentClass(u8),
    /// A segment curve kind byte is outside 0..=3.
    BadCurveKind(u8),
    /// A mark kind byte names a mark this layout does not define.
    BadMarkKind(u8),
    /// A knurl pattern byte is outside 0..=3.
    BadKnurlPattern(u8),
    /// A source kind byte is not 0 or 1.
    BadSourceKind(u8),
    /// A curve's parameter block does not match its kind.
    BadCurveLength {
        segment: usize,
        curve: u8,
        params: usize,
    },
    /// A body reference is outside the body table.
    BadBodyRef { row: usize, body: u32 },
    /// A string reference is outside the string table.
    BadStringRef { row: usize, index: u32 },
    /// An edge or face source is outside its row table.
    BadRowRef { row: usize, index: u32 },
    /// The depth extent is not a finite near >= far pair.
    BadDepthExtent,
    /// Bytes remain after the last field.
    Trailing { bytes: usize },
}

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DecodeError::BadMagic(magic) => {
                write!(f, "DVP1: bad magic {magic:?}")
            }
            DecodeError::UnknownVersion(v) => write!(f, "DVP1: unknown version {v}"),
            DecodeError::Truncated { at, need } => {
                write!(f, "DVP1: truncated at byte {at} (need {need} more)")
            }
            DecodeError::BadUtf8 { at } => write!(f, "DVP1: invalid UTF-8 in string at byte {at}"),
            DecodeError::BadUnit => write!(f, "DVP1: unit_to_mm is not a positive finite number"),
            DecodeError::BadEdgeKind(k) => write!(f, "DVP1: unknown edge kind {k}"),
            DecodeError::BadSurfaceCode(c) => write!(f, "DVP1: unknown surface code {c}"),
            DecodeError::BadSegmentClass(c) => {
                write!(f, "DVP1: segment class {c:#x} sets undefined bits")
            }
            DecodeError::BadCurveKind(k) => write!(f, "DVP1: unknown segment curve kind {k}"),
            DecodeError::BadMarkKind(k) => write!(f, "DVP1: unknown mark kind {k}"),
            DecodeError::BadKnurlPattern(k) => write!(f, "DVP1: unknown knurl pattern {k}"),
            DecodeError::BadSourceKind(k) => write!(f, "DVP1: unknown segment source kind {k}"),
            DecodeError::BadCurveLength {
                segment,
                curve,
                params,
            } => {
                write!(
                    f,
                    "DVP1: segment {segment} curve {curve} has {params} parameters"
                )
            }
            DecodeError::BadBodyRef { row, body } => {
                write!(
                    f,
                    "DVP1: row {row} names body {body} outside the body table"
                )
            }
            DecodeError::BadStringRef { row, index } => {
                write!(
                    f,
                    "DVP1: row {row} names string {index} outside the string table"
                )
            }
            DecodeError::BadRowRef { row, index } => {
                write!(
                    f,
                    "DVP1: segment {row} names source row {index} outside its table"
                )
            }
            DecodeError::BadDepthExtent => {
                write!(f, "DVP1: depth extent is not a finite near >= far pair")
            }
            DecodeError::Trailing { bytes } => {
                write!(f, "DVP1: {bytes} trailing bytes after the projection")
            }
        }
    }
}

impl std::error::Error for DecodeError {}

impl From<Eof> for DecodeError {
    fn from(e: Eof) -> Self {
        DecodeError::Truncated {
            at: e.at,
            need: e.need,
        }
    }
}

fn read3(r: &mut Reader<'_>) -> Result<Vec3, DecodeError> {
    Ok([r.f64()?, r.f64()?, r.f64()?])
}

fn read_edge_geom(r: &mut Reader<'_>) -> Result<EdgeGeom, DecodeError> {
    match r.u8()? {
        0 => Ok(EdgeGeom::Line {
            start: read3(r)?,
            end: read3(r)?,
        }),
        1 => Ok(EdgeGeom::Circle {
            center: read3(r)?,
            radius: r.f64()?,
            axis: read3(r)?,
            x_axis: read3(r)?,
            angle_start: r.f64()?,
            angle_end: r.f64()?,
        }),
        2 => Ok(EdgeGeom::Ellipse {
            center: read3(r)?,
            a: r.f64()?,
            b: r.f64()?,
            axis: read3(r)?,
            x_axis: read3(r)?,
            angle_start: r.f64()?,
            angle_end: r.f64()?,
        }),
        3 => {
            let count = r.u32()? as usize;
            let mut points = Vec::with_capacity(r.capacity_for(count, 24));
            for _ in 0..count {
                points.push(read3(r)?);
            }
            Ok(EdgeGeom::Spline { points })
        }
        kind => Err(DecodeError::BadEdgeKind(kind)),
    }
}

fn read_surface_facts(r: &mut Reader<'_>) -> Result<SurfaceFacts, DecodeError> {
    match r.u8()? {
        0 => Ok(SurfaceFacts::Flat {
            centroid: read3(r)?,
            normal: read3(r)?,
        }),
        1 => Ok(SurfaceFacts::Cylinder {
            origin: read3(r)?,
            axis: read3(r)?,
            radius: r.f64()?,
        }),
        2 => Ok(SurfaceFacts::Cone {
            origin: read3(r)?,
            axis: read3(r)?,
            radius: r.f64()?,
            semi_angle: r.f64()?,
        }),
        3 => Ok(SurfaceFacts::Sphere {
            origin: read3(r)?,
            axis: read3(r)?,
            radius: r.f64()?,
        }),
        4 => Ok(SurfaceFacts::Torus {
            origin: read3(r)?,
            axis: read3(r)?,
            radius: r.f64()?,
            minor_radius: r.f64()?,
        }),
        5 => Ok(SurfaceFacts::Freeform {
            centroid: read3(r)?,
            normal: read3(r)?,
        }),
        code => Err(DecodeError::BadSurfaceCode(code)),
    }
}

fn read_curve(r: &mut Reader<'_>, segment: usize, kind: u8) -> Result<Curve2d, DecodeError> {
    let count = r.u32()? as usize;
    let mut params = Vec::with_capacity(r.capacity_for(count, 8));
    for _ in 0..count {
        params.push(r.f64()?);
    }
    let bad = DecodeError::BadCurveLength {
        segment,
        curve: kind,
        params: params.len(),
    };
    match kind {
        0 => {
            if params.len() != 4 {
                return Err(bad);
            }
            Ok(Curve2d::Line {
                p0: [params[0], params[1]],
                p1: [params[2], params[3]],
            })
        }
        1 => {
            if params.len() != 5 {
                return Err(bad);
            }
            Ok(Curve2d::Arc {
                center: [params[0], params[1]],
                radius: params[2],
                angle_start: params[3],
                angle_end: params[4],
            })
        }
        2 => {
            if params.len() != 7 {
                return Err(bad);
            }
            Ok(Curve2d::Ellipse {
                center: [params[0], params[1]],
                a: params[2],
                b: params[3],
                rotation: params[4],
                t0: params[5],
                t1: params[6],
            })
        }
        3 => {
            // (n, x0, y0, ..., x(n-1), y(n-1)): one count plus two coordinates
            // per point, so the block is `2n + 1` slots. The count arrives as an
            // f64 and must be a finite non-negative integer before it is cast;
            // checked arithmetic keeps a huge count an ordinary refusal.
            let count = params.first().copied().unwrap_or(f64::NAN);
            if !count.is_finite() || count < 0.0 || count.fract() != 0.0 {
                return Err(bad);
            }
            let n = count as usize;
            let expected = n.checked_mul(2).and_then(|v| v.checked_add(1));
            if expected != Some(params.len()) {
                return Err(bad);
            }
            let mut points = Vec::with_capacity(n);
            for i in 0..n {
                points.push([params[1 + i * 2], params[2 + i * 2]]);
            }
            Ok(Curve2d::Polyline { points })
        }
        other => Err(DecodeError::BadCurveKind(other)),
    }
}

/// Decode one `DVP1` buffer.
pub fn decode(bytes: &[u8]) -> Result<Projection, DecodeError> {
    let mut r = Reader::new(bytes);
    let magic = r.take(4)?;
    let magic: [u8; 4] = [magic[0], magic[1], magic[2], magic[3]];
    if magic != DVP_MAGIC {
        return Err(DecodeError::BadMagic(magic));
    }
    let version = r.u8()?;
    // Version 1 is the section-less layout; version 2 appends the region table
    // and version 3 the thread table before `hlr_ms`; version 5 names each
    // thread; version 6 allows break segments and region curves of no face;
    // version 7 adds the depth extent along the view normal; version 8 writes
    // the wall radius, external flag and tagged mark on each thread row. All decode,
    // so an older cached projection keeps drawing.
    if !(1..=DVP_VERSION).contains(&version) {
        return Err(DecodeError::UnknownVersion(version));
    }
    r.take(3)?; // reserved
    let unit_to_mm = r.f64()?;
    if !unit_to_mm.is_finite() || unit_to_mm <= 0.0 {
        return Err(DecodeError::BadUnit);
    }
    let frame = Frame {
        origin: read3(&mut r)?,
        dir: read3(&mut r)?,
        x_dir: read3(&mut r)?,
    };

    let string_count = r.u32()? as usize;
    let mut strings = Vec::with_capacity(r.capacity_for(string_count, 4));
    for _ in 0..string_count {
        let len = r.u32()? as usize;
        let at = r.pos();
        let raw = r.take(len)?;
        strings.push(
            std::str::from_utf8(raw)
                .map_err(|_| DecodeError::BadUtf8 { at })?
                .to_owned(),
        );
    }

    let body_count = r.u32()? as usize;
    let mut bodies = Vec::with_capacity(r.capacity_for(body_count, 8));
    for _ in 0..body_count {
        let id = r.u32()?;
        let instance = r.u32()?;
        bodies.push(Body {
            id,
            instance_path: if instance == u32::MAX {
                None
            } else {
                Some(instance)
            },
        });
    }

    let edge_count = r.u32()? as usize;
    let mut edges = Vec::with_capacity(r.capacity_for(edge_count, 13));
    for _ in 0..edge_count {
        let body = r.u32()?;
        let query = r.u32()?;
        let geom = read_edge_geom(&mut r)?;
        edges.push(EdgeRow { body, query, geom });
    }

    let vertex_count = r.u32()? as usize;
    let mut vertices = Vec::with_capacity(r.capacity_for(vertex_count, 20));
    for _ in 0..vertex_count {
        vertices.push(VertexRow {
            body: r.u32()?,
            query: r.u32()?,
            point: read3(&mut r)?,
        });
    }

    let face_count = r.u32()? as usize;
    let mut faces = Vec::with_capacity(r.capacity_for(face_count, 10));
    for _ in 0..face_count {
        let body = r.u32()?;
        let query = r.u32()?;
        faces.push(FaceRow {
            body,
            query,
            facts: read_surface_facts(&mut r)?,
        });
    }

    let segment_count = r.u32()? as usize;
    let mut segments = Vec::with_capacity(r.capacity_for(segment_count, 11));
    for index in 0..segment_count {
        let class = r.u8()?;
        if class & !0x3F != 0 {
            return Err(DecodeError::BadSegmentClass(class));
        }
        let source_kind = r.u8()?;
        if source_kind > 2 {
            return Err(DecodeError::BadSourceKind(source_kind));
        }
        let source = r.u32()?;
        let curve_kind = r.u8()?;
        let curve = read_curve(&mut r, index, curve_kind)?;
        segments.push(Segment {
            class,
            source_kind,
            source,
            curve,
        });
    }

    let region_count = if version >= 2 { r.u32()? as usize } else { 0 };
    let mut regions = Vec::with_capacity(r.capacity_for(region_count, 8));
    let mut curve_index = 0;
    for _ in 0..region_count {
        let body = r.u32()?;
        let loop_count = r.u32()? as usize;
        let mut loops = Vec::with_capacity(r.capacity_for(loop_count, 5));
        for _ in 0..loop_count {
            let outer = r.u8()? != 0;
            let curve_count = r.u32()? as usize;
            let mut curves = Vec::with_capacity(r.capacity_for(curve_count, 5));
            for _ in 0..curve_count {
                let curve_kind = r.u8()?;
                let curve = read_curve(&mut r, curve_index, curve_kind)?;
                curve_index += 1;
                let face = r.u32()?;
                curves.push(RegionCurve {
                    curve,
                    face: (face != u32::MAX).then_some(face),
                });
            }
            loops.push(RegionLoop { outer, curves });
        }
        regions.push(Region { body, loops });
    }

    let thread_count = if version >= 3 { r.u32()? as usize } else { 0 };
    let mut threads = Vec::with_capacity(r.capacity_for(thread_count, 76));
    // One optional string-table index per row: the name of a v8 thread mark, or
    // the designation of an older buffer. Resolved after all rows are read.
    let mut thread_refs: Vec<Option<u32>> = Vec::with_capacity(thread_count);
    for _ in 0..thread_count {
        let face = r.u32()?;
        let center = read3(&mut r)?;
        let axis = read3(&mut r)?;
        let length = r.f64()?;
        if version >= 8 {
            let wall = r.f64()?;
            let minor = r.f64()?;
            let major = r.f64()?;
            let external = r.u8()? != 0;
            let mark_kind = r.u8()?;
            let mark = match mark_kind {
                0 => {
                    let nominal = r.f64()?;
                    let pitch = r.f64()?;
                    let index = r.u32()?;
                    thread_refs.push((index != u32::MAX).then_some(index));
                    ThreadMark::Thread {
                        nominal,
                        pitch,
                        name: None,
                    }
                }
                1 if version >= 9 => {
                    let code = r.u8()?;
                    let pattern =
                        KnurlPattern::from_code(code).ok_or(DecodeError::BadKnurlPattern(code))?;
                    let pitch = r.f64()?;
                    let index = r.u32()?;
                    thread_refs.push((index != u32::MAX).then_some(index));
                    ThreadMark::Knurl {
                        pattern,
                        pitch,
                        name: None,
                    }
                }
                other => return Err(DecodeError::BadMarkKind(other)),
            };
            threads.push(ThreadRow {
                face,
                center,
                axis,
                length,
                wall,
                minor,
                major,
                external,
                mark,
            });
        } else {
            let minor = r.f64()?;
            let major = r.f64()?;
            let index = if version >= 5 { Some(r.u32()?) } else { None };
            thread_refs.push(index);
            threads.push(ThreadRow {
                face,
                center,
                axis,
                length,
                wall: minor,
                minor,
                major,
                external: false,
                mark: ThreadMark::Legacy { designation: None },
            });
        }
    }
    for (row, index) in thread_refs.iter().enumerate() {
        let Some(index) = *index else { continue };
        let Some(text) = strings.get(index as usize).cloned() else {
            return Err(DecodeError::BadStringRef { row, index });
        };
        match &mut threads[row].mark {
            ThreadMark::Thread { name, .. } | ThreadMark::Knurl { name, .. } => *name = Some(text),
            ThreadMark::Legacy { designation } => *designation = Some(text),
        }
    }

    let depth_extent = if version >= 7 {
        let near = r.f64()?;
        let far = r.f64()?;
        if !near.is_finite() || !far.is_finite() || near < far {
            return Err(DecodeError::BadDepthExtent);
        }
        Some(DepthExtent { near, far })
    } else {
        None
    };
    let hlr_ms = r.f64()?;
    if r.remaining() != 0 {
        return Err(DecodeError::Trailing {
            bytes: r.remaining(),
        });
    }

    // References are checked after the rows are read: a bad index must never
    // turn into a slice, and the error names the row that carried it.
    let projection = Projection {
        version,
        unit_to_mm,
        frame,
        strings,
        bodies,
        edges,
        vertices,
        faces,
        segments,
        regions,
        threads,
        depth_extent,
        hlr_ms,
    };
    validate(&projection)?;
    Ok(projection)
}

fn validate(p: &Projection) -> Result<(), DecodeError> {
    let strings = p.strings.len() as u32;
    let bodies = p.bodies.len() as u32;
    for (row, body) in p.bodies.iter().enumerate() {
        if body.id >= strings {
            return Err(DecodeError::BadStringRef {
                row,
                index: body.id,
            });
        }
        if let Some(path) = body.instance_path {
            if path >= strings {
                return Err(DecodeError::BadStringRef { row, index: path });
            }
        }
    }
    for (row, edge) in p.edges.iter().enumerate() {
        if edge.body >= bodies {
            return Err(DecodeError::BadBodyRef {
                row,
                body: edge.body,
            });
        }
        if edge.query >= strings {
            return Err(DecodeError::BadStringRef {
                row,
                index: edge.query,
            });
        }
    }
    for (row, vertex) in p.vertices.iter().enumerate() {
        if vertex.body >= bodies {
            return Err(DecodeError::BadBodyRef {
                row,
                body: vertex.body,
            });
        }
        if vertex.query >= strings {
            return Err(DecodeError::BadStringRef {
                row,
                index: vertex.query,
            });
        }
    }
    for (row, face) in p.faces.iter().enumerate() {
        if face.body >= bodies {
            return Err(DecodeError::BadBodyRef {
                row,
                body: face.body,
            });
        }
        if face.query >= strings {
            return Err(DecodeError::BadStringRef {
                row,
                index: face.query,
            });
        }
    }
    let edges = p.edges.len() as u32;
    let faces = p.faces.len() as u32;
    for (row, segment) in p.segments.iter().enumerate() {
        let rows = match segment.source_kind {
            0 => edges,
            1 => faces,
            _ => bodies,
        };
        let ok = segment.source < rows;
        if !ok {
            return Err(DecodeError::BadRowRef {
                row,
                index: segment.source,
            });
        }
    }
    for (row, thread) in p.threads.iter().enumerate() {
        if thread.face >= faces {
            return Err(DecodeError::BadRowRef {
                row,
                index: thread.face,
            });
        }
    }
    for (row, region) in p.regions.iter().enumerate() {
        if region.body >= bodies {
            return Err(DecodeError::BadBodyRef {
                row,
                body: region.body,
            });
        }
        for loop_ in &region.loops {
            for curve in &loop_.curves {
                if let Some(index) = curve.face.filter(|face| *face >= faces) {
                    return Err(DecodeError::BadRowRef { row, index });
                }
            }
        }
    }
    Ok(())
}
