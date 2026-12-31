//! The decoded `DVP1` projection: plain data only.
//!
//! Every 3D value is in the frame the HLR ran in (part coordinates for a part
//! source, placed world coordinates for an assembly source), so the derive step
//! projects all of it through one [`Frame`] with no per-body transform. Queries
//! are opaque strings compared only by equality; a segment's `source` indexes
//! the edge table or the face table, never an HLR iteration position.

pub type Vec3 = [f64; 3];

/// The wire's version this build writes. Version 2 adds the section region
/// table and version 3 the cosmetic thread table; an older buffer still decodes
/// with the missing tables empty. Version 4 keeps the layout of 3 and changes
/// what a section says: region loops are in walking order, and the body table
/// has a row for a body the cut removed. Version 5 ends a thread row with its
/// designation. Version 6 adds what a local cut draws: break segments, and
/// region curves that belong to no face. Version 7 adds the depth extent of
/// the uncut bodies along the view normal. Version 8 carries a tagged mark and
/// the wall radius on every thread row, with a bool telling an external shaft
/// from an internal bore. Version 9 adds the knurl mark, with its pattern and
/// pitch, to the same row table. Any layout or meaning change bumps it again
/// (architecture R12).
pub const DVP_VERSION: u8 = 9;

/// How far the uncut bodies reach along the view normal, in model units from
/// the model origin. `near` is the point nearest the viewer (the front),
/// `far` the farthest.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DepthExtent {
    pub near: f64,
    pub far: f64,
}

/// Magic bytes at offset 0.
pub const DVP_MAGIC: [u8; 4] = *b"DVP1";

/// The frame the HLR ran in: model units, world coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub origin: Vec3,
    /// The viewing direction (rays travel along `dir`).
    pub dir: Vec3,
    /// The view's horizontal axis; `-dir x x_dir` is the vertical axis.
    pub x_dir: Vec3,
}

/// One body row. `instance_path` is a string-table index for an assembly
/// source, absent for a part source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Body {
    pub id: u32,
    pub instance_path: Option<u32>,
}

/// One edge row's 3D geometry, mirroring `EdgeData` (`types/cad.ts`).
#[derive(Debug, Clone, PartialEq)]
pub enum EdgeGeom {
    Line {
        start: Vec3,
        end: Vec3,
    },
    Circle {
        center: Vec3,
        radius: f64,
        axis: Vec3,
        x_axis: Vec3,
        angle_start: f64,
        angle_end: f64,
    },
    Ellipse {
        center: Vec3,
        a: f64,
        b: f64,
        axis: Vec3,
        x_axis: Vec3,
        angle_start: f64,
        angle_end: f64,
    },
    Spline {
        points: Vec<Vec3>,
    },
}

/// One edge of one body that a view may name or dimension.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgeRow {
    pub body: u32,
    pub query: u32,
    pub geom: EdgeGeom,
}

/// One non-hidden body vertex.
#[derive(Debug, Clone, PartialEq)]
pub struct VertexRow {
    pub body: u32,
    pub query: u32,
    pub point: Vec3,
}

/// A face's analytic facts. `Flat` and `Freeform` carry centroid and normal;
/// the curved kinds carry the surface frame `readFaceFacts` reads.
#[derive(Debug, Clone, PartialEq)]
pub enum SurfaceFacts {
    Flat {
        centroid: Vec3,
        normal: Vec3,
    },
    Cylinder {
        origin: Vec3,
        axis: Vec3,
        radius: f64,
    },
    Cone {
        origin: Vec3,
        axis: Vec3,
        radius: f64,
        semi_angle: f64,
    },
    Sphere {
        origin: Vec3,
        axis: Vec3,
        radius: f64,
    },
    Torus {
        origin: Vec3,
        axis: Vec3,
        radius: f64,
        minor_radius: f64,
    },
    Freeform {
        centroid: Vec3,
        normal: Vec3,
    },
}

/// One face row: every analytic face plus any face with an outline.
#[derive(Debug, Clone, PartialEq)]
pub struct FaceRow {
    pub body: u32,
    pub query: u32,
    pub facts: SurfaceFacts,
}

/// A projected curve, in view-2D coordinates (millimetres after the frame's
/// unit scale is applied by the derive).
///
/// Circle and ellipse pieces run counter-clockwise from the first angle to the
/// second: `angle_end >= angle_start` and `t1 >= t0`. The producer
/// (`projectViews.ts` `canonicalArcParams`, `sectionCut.ts` `projectEdge`)
/// guarantees it, so every reader may normalise with a counter-clockwise
/// `rem_euclid` sweep and never needs a signed one.
#[derive(Debug, Clone, PartialEq)]
pub enum Curve2d {
    Line {
        p0: [f64; 2],
        p1: [f64; 2],
    },
    Arc {
        center: [f64; 2],
        radius: f64,
        angle_start: f64,
        angle_end: f64,
    },
    Ellipse {
        center: [f64; 2],
        a: f64,
        b: f64,
        rotation: f64,
        t0: f64,
        t1: f64,
    },
    Polyline {
        points: Vec<[f64; 2]>,
    },
}

/// One output segment of one view.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    /// Bits: visible / sharp / smooth / sewn / outline / break.
    pub class: u8,
    /// 0 = an edge row, 1 = a face row, 2 = a body row. A break line is the
    /// border of a local cut, no edge or face of the part, so it only names the
    /// body it crosses.
    pub source_kind: u8,
    /// Row index in `edges`, `faces` or `bodies`.
    pub source: u32,
    pub curve: Curve2d,
}

/// One curve of a section region's boundary, with the source face whose
/// intersection with the cut plane made it.
#[derive(Debug, Clone, PartialEq)]
pub struct RegionCurve {
    pub curve: Curve2d,
    /// The face row index of the body face this cut edge belongs to. An anchor
    /// names that face's query, so `SectionEdge` finds the cut curve through
    /// the same identity the rest of the drawing uses. None where the border of
    /// a local cut ends the region: it bounds the hatch and is no cut edge.
    pub face: Option<u32>,
}

/// One closed loop of a section region: the outer boundary or a hole. Its curves
/// are in walking order, each starting where the one before it ended; an arc or
/// ellipse stays counter-clockwise, so one walked clockwise is met at its end.
#[derive(Debug, Clone, PartialEq)]
pub struct RegionLoop {
    pub outer: bool,
    pub curves: Vec<RegionCurve>,
}

/// A filled region of one body's cut: the material the hatcher fills, with its
/// holes. Version 1 has none.
#[derive(Debug, Clone, PartialEq)]
pub struct Region {
    /// Body row index, the DVP `bodies` table.
    pub body: u32,
    pub loops: Vec<RegionLoop>,
}

/// A knurl's ridge pattern as the projection wire names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KnurlPattern {
    Straight,
    DiagonalLeft,
    DiagonalRight,
    Diamond,
}

impl KnurlPattern {
    pub fn from_code(code: u8) -> Option<Self> {
        match code {
            0 => Some(Self::Straight),
            1 => Some(Self::DiagonalLeft),
            2 => Some(Self::DiagonalRight),
            3 => Some(Self::Diamond),
            _ => None,
        }
    }

    pub fn din_code(self) -> &'static str {
        match self {
            Self::Straight => "RAA",
            Self::DiagonalLeft => "RBL",
            Self::DiagonalRight => "RBR",
            Self::Diamond => "RGE",
        }
    }
}

/// The tagged mark a thread row carries. Version 8 writes a `Thread` mark,
/// version 9 adds `Knurl`; older buffers carried only a designation string and
/// decode as `Legacy`.
#[derive(Debug, Clone, PartialEq)]
pub enum ThreadMark {
    Thread {
        /// The major diameter in millimetres, whatever the model unit is.
        nominal: f64,
        /// The pitch in millimetres per turn.
        pitch: f64,
        /// Only a non-M thread's name; an M thread derives its text.
        name: Option<String>,
    },
    Knurl {
        pattern: KnurlPattern,
        /// The pitch in millimetres.
        pitch: f64,
        /// A knurl's own name; a standard knurl derives its DIN 82 text.
        name: Option<String>,
    },
    Legacy {
        designation: Option<String>,
    },
}

/// One marked wall (a cosmetic thread), in the frame the HLR ran in. The
/// drawing derives the thread representation from it: hidden-line removal
/// draws only the real wall, never the thread's other diameter or its end.
#[derive(Debug, Clone, PartialEq)]
pub struct ThreadRow {
    /// The face row of the wall (its first piece when a gap split it).
    pub face: u32,
    /// Where the run starts, on the wall axis.
    pub center: Vec3,
    /// The direction the run follows.
    pub axis: Vec3,
    /// The run length from `center` along `axis`.
    pub length: f64,
    /// The real face's radius: the bore wall or the shaft's outside.
    pub wall: f64,
    /// The thread's minor radius (the tap drill's radius).
    pub minor: f64,
    /// The thread's nominal radius (the major diameter).
    pub major: f64,
    /// True on a shaft (material inside the cylinder), false in a bore.
    pub external: bool,
    /// The mark this run carries.
    pub mark: ThreadMark,
}

/// One decoded `DVP1` buffer.
#[derive(Debug, Clone, PartialEq)]
pub struct Projection {
    pub version: u8,
    /// Model units to paper millimetres: 25.4 for an inch source, 1 otherwise.
    pub unit_to_mm: f64,
    pub frame: Frame,
    pub strings: Vec<String>,
    pub bodies: Vec<Body>,
    pub edges: Vec<EdgeRow>,
    pub vertices: Vec<VertexRow>,
    pub faces: Vec<FaceRow>,
    pub segments: Vec<Segment>,
    /// Section cut regions; empty for a normal view and for version 1.
    pub regions: Vec<Region>,
    /// Cosmetic threads; empty for a view with none and for versions 1 and 2.
    pub threads: Vec<ThreadRow>,
    /// The uncut bodies' extent along the view normal; absent before version 7.
    pub depth_extent: Option<DepthExtent>,
    pub hlr_ms: f64,
}

impl Projection {
    /// Resolve a body row's string-table id.
    pub fn body_id(&self, body: &Body) -> Option<&str> {
        self.strings.get(body.id as usize).map(String::as_str)
    }

    /// Resolve a body row's assembly instance path, when the source is an
    /// assembly.
    pub fn body_instance_path(&self, body: &Body) -> Option<&str> {
        body.instance_path
            .and_then(|index| self.strings.get(index as usize))
            .map(String::as_str)
    }

    /// Whether a row's body belongs to the anchor's instance path. A part
    /// source has no instance path on either side; an assembly anchor names one.
    pub fn body_matches_instance(&self, body: u32, instance: Option<&str>) -> bool {
        self.bodies
            .get(body as usize)
            .map(|row| self.body_instance_path(row) == instance)
            .unwrap_or(false)
    }

    /// Resolve an edge row's minted query.
    pub fn edge_query(&self, edge: &EdgeRow) -> Option<&str> {
        self.strings.get(edge.query as usize).map(String::as_str)
    }

    /// Resolve a vertex row's minted query.
    pub fn vertex_query(&self, vertex: &VertexRow) -> Option<&str> {
        self.strings.get(vertex.query as usize).map(String::as_str)
    }

    /// Resolve a face row's minted query.
    pub fn face_query(&self, face: &FaceRow) -> Option<&str> {
        self.strings.get(face.query as usize).map(String::as_str)
    }

    /// The mark's text as the part states it: a thread's own name or
    /// `M<nominal>x<pitch>`, a knurl's own name or `DIN 82 <code> <pitch>`.
    /// `None` only for an old buffer that carried no designation.
    pub fn thread_name(&self, thread: &ThreadRow) -> Option<String> {
        match &thread.mark {
            ThreadMark::Thread {
                nominal,
                pitch,
                name,
            } => Some(
                name.clone()
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| {
                        format!("M{}x{}", format_number(*nominal), format_number(*pitch))
                    }),
            ),
            ThreadMark::Knurl {
                pattern,
                pitch,
                name,
            } => Some(
                name.clone()
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| {
                        format!("DIN 82 {} {}", pattern.din_code(), format_number(*pitch))
                    }),
            ),
            ThreadMark::Legacy { designation } => designation
                .clone()
                .filter(|designation| !designation.is_empty()),
        }
    }

    /// The older spelling of [`Self::thread_name`], kept for callers of the
    /// designation-era API.
    pub fn thread_designation(&self, thread: &ThreadRow) -> Option<String> {
        self.thread_name(thread)
    }
}

/// A number as the M text spells it: no trailing `.0`.
fn format_number(value: f64) -> String {
    if value.fract() == 0.0 && value.is_finite() {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}
