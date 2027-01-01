//! Golden-fixture and hand-built-byte tests for the `DVP1` decoder.
//!
//! The fixtures under `tests/fixtures/` are written by the real-OCC vitest
//! suite (`app/src/kernel/drawing/__tests__/dvpFixturesReal.test.ts`,
//! `just drawing-fixtures`): every fixture part in four named views, each as a
//! `.dvp` buffer and a `.json` twin read by the TS decoder. These tests prove
//! every checked-in buffer decodes, every decoded value equals the twin's,
//! every named refusal fires, and no prefix length can panic the decoder.
//!
//! A hand-built wire (`TestProjection`) covers the cases no fixture has: a
//! polyline segment (curve 3), and one malformed value per refusal.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;

use super::decode::decode;
use super::decode::DecodeError;
use super::types::{Curve2d, EdgeGeom, FaceRow, Projection, SurfaceFacts};

const PARTS: &[&str] = &[
    "box",
    "box-hole",
    "cylinder",
    "fillet-block",
    "inch-plate",
    "two-bodies",
    "spline-block",
    "revolve-cone",
    "revolve-sphere",
    "revolve-torus",
];
const VIEWS: &[&str] = &["front", "top", "right", "iso"];

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
}

/// Every fixture stem (`box-front`, ...), sorted for a stable failure order.
fn fixture_stems() -> Vec<String> {
    let dir = fixture_dir();
    let mut stems: Vec<String> = fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("read {}: {e}", dir.display()))
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter_map(|name| name.strip_suffix(".dvp").map(str::to_owned))
        .collect();
    stems.sort();
    stems
}

fn fixture_bytes(stem: &str) -> Vec<u8> {
    let path = fixture_dir().join(format!("{stem}.dvp"));
    fs::read(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn json_len(twin: &Value, key: &str) -> usize {
    twin[key]
        .as_array()
        .unwrap_or_else(|| panic!("JSON twin has no array `{key}`"))
        .len()
}

// ─── The JSON twin, mirrored ───
// The twin is the TS decoder's reading of the same bytes, written in the wire's
// snake_case names. These structs mirror it exactly, so equality here is a
// field-by-field proof that both decoders agree, not just that sizes match.

#[derive(Debug, Deserialize)]
struct Twin {
    version: u8,
    unit_to_mm: f64,
    frame: TwinFrame,
    strings: Vec<String>,
    bodies: Vec<TwinBody>,
    edges: Vec<TwinEdge>,
    vertices: Vec<TwinVertex>,
    faces: Vec<TwinFace>,
    segments: Vec<TwinSegment>,
    // Only a section's twin carries its regions.
    #[serde(default)]
    regions: Vec<TwinRegion>,
    // Only a tapped part's twin carries threads.
    #[serde(default)]
    threads: Vec<TwinThread>,
    depth_near: f64,
    depth_far: f64,
    hlr_ms: f64,
}

#[derive(Debug, Deserialize)]
struct TwinThread {
    face: u32,
    center: [f64; 3],
    axis: [f64; 3],
    length: f64,
    wall: f64,
    minor: f64,
    major: f64,
    external: bool,
    mark: TwinThreadMark,
}

#[derive(Debug, Deserialize)]
struct TwinThreadMark {
    #[serde(rename = "type")]
    kind: String,
    nominal: f64,
    pitch: f64,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TwinRegion {
    body: u32,
    loops: Vec<TwinLoop>,
}

#[derive(Debug, Deserialize)]
struct TwinLoop {
    outer: bool,
    curves: Vec<TwinRegionCurve>,
}

#[derive(Debug, Deserialize)]
struct TwinRegionCurve {
    curve: u8,
    params: Vec<f64>,
    face: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct TwinFrame {
    origin: [f64; 3],
    dir: [f64; 3],
    x_dir: [f64; 3],
}

#[derive(Debug, Deserialize)]
struct TwinBody {
    id: String,
    instance_path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TwinEdge {
    body: u32,
    query: String,
    geom: TwinGeom,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind")]
enum TwinGeom {
    #[serde(rename = "line")]
    Line { start: [f64; 3], end: [f64; 3] },
    #[serde(rename = "circle")]
    Circle {
        center: [f64; 3],
        radius: f64,
        axis: [f64; 3],
        x_axis: [f64; 3],
        angle_start: f64,
        angle_end: f64,
    },
    #[serde(rename = "arc")]
    Arc {
        center: [f64; 3],
        radius: f64,
        axis: [f64; 3],
        x_axis: [f64; 3],
        angle_start: f64,
        angle_end: f64,
    },
    #[serde(rename = "ellipse")]
    Ellipse {
        center: [f64; 3],
        a: f64,
        b: f64,
        axis: [f64; 3],
        x_axis: [f64; 3],
        angle_start: f64,
        angle_end: f64,
    },
    #[serde(rename = "spline")]
    Spline { points: Vec<[f64; 3]> },
}

#[derive(Debug, Deserialize)]
struct TwinVertex {
    body: u32,
    query: String,
    point: [f64; 3],
}

#[derive(Debug, Deserialize)]
struct TwinFace {
    body: u32,
    query: String,
    surface: String,
    centroid: [f64; 3],
    normal: Option<[f64; 3]>,
    frame: Option<TwinSurfaceFrame>,
}

#[derive(Debug, Deserialize)]
struct TwinSurfaceFrame {
    axis: [f64; 3],
    origin: [f64; 3],
    radius: Option<f64>,
    semi_angle: Option<f64>,
    minor_radius: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct TwinSegment {
    class: u8,
    source_kind: u8,
    source: u32,
    curve: u8,
    params: Vec<f64>,
}

fn expected_geom(geom: &TwinGeom) -> EdgeGeom {
    match geom {
        TwinGeom::Line { start, end } => EdgeGeom::Line {
            start: *start,
            end: *end,
        },
        TwinGeom::Circle {
            center,
            radius,
            axis,
            x_axis,
            angle_start,
            angle_end,
        }
        | TwinGeom::Arc {
            center,
            radius,
            axis,
            x_axis,
            angle_start,
            angle_end,
        } => EdgeGeom::Circle {
            center: *center,
            radius: *radius,
            axis: *axis,
            x_axis: *x_axis,
            angle_start: *angle_start,
            angle_end: *angle_end,
        },
        TwinGeom::Ellipse {
            center,
            a,
            b,
            axis,
            x_axis,
            angle_start,
            angle_end,
        } => EdgeGeom::Ellipse {
            center: *center,
            a: *a,
            b: *b,
            axis: *axis,
            x_axis: *x_axis,
            angle_start: *angle_start,
            angle_end: *angle_end,
        },
        TwinGeom::Spline { points } => EdgeGeom::Spline {
            points: points.clone(),
        },
    }
}

fn expected_facts(face: &TwinFace) -> SurfaceFacts {
    let frame = face.frame.as_ref();
    match face.surface.as_str() {
        "cylinderface" => SurfaceFacts::Cylinder {
            origin: frame.expect("cylinder frame").origin,
            axis: frame.expect("cylinder frame").axis,
            radius: frame
                .expect("cylinder frame")
                .radius
                .expect("cylinder radius"),
        },
        "coneface" => SurfaceFacts::Cone {
            origin: frame.expect("cone frame").origin,
            axis: frame.expect("cone frame").axis,
            radius: frame.expect("cone frame").radius.expect("cone radius"),
            semi_angle: frame
                .expect("cone frame")
                .semi_angle
                .expect("cone semi_angle"),
        },
        "sphereface" => SurfaceFacts::Sphere {
            origin: frame.expect("sphere frame").origin,
            axis: frame.expect("sphere frame").axis,
            radius: frame.expect("sphere frame").radius.expect("sphere radius"),
        },
        "torusface" => SurfaceFacts::Torus {
            origin: frame.expect("torus frame").origin,
            axis: frame.expect("torus frame").axis,
            radius: frame.expect("torus frame").radius.expect("torus radius"),
            minor_radius: frame
                .expect("torus frame")
                .minor_radius
                .expect("torus minor_radius"),
        },
        "flatface" => SurfaceFacts::Flat {
            centroid: face.centroid,
            normal: face.normal.expect("plane normal"),
        },
        "face" => SurfaceFacts::Freeform {
            centroid: face.centroid,
            normal: face.normal.expect("freeform normal"),
        },
        other => panic!("twin has unknown surface {other}"),
    }
}

/// The wire parameters a decoded curve came from, for a byte-for-byte compare
/// against the twin's raw `params`.
fn curve_params(curve: &Curve2d) -> Vec<f64> {
    match curve {
        Curve2d::Line { p0, p1 } => vec![p0[0], p0[1], p1[0], p1[1]],
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            vec![center[0], center[1], *radius, *angle_start, *angle_end]
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            vec![center[0], center[1], *a, *b, *rotation, *t0, *t1]
        }
        Curve2d::Polyline { points } => {
            let mut out = vec![points.len() as f64];
            for point in points {
                out.push(point[0]);
                out.push(point[1]);
            }
            out
        }
    }
}

fn curve_kind(curve: &Curve2d) -> u8 {
    match curve {
        Curve2d::Line { .. } => 0,
        Curve2d::Arc { .. } => 1,
        Curve2d::Ellipse { .. } => 2,
        Curve2d::Polyline { .. } => 3,
    }
}

fn assert_matches_twin(stem: &str, decoded: &Projection, twin: &Twin) {
    assert_eq!(decoded.version, twin.version, "{stem}: version");
    assert_eq!(decoded.unit_to_mm, twin.unit_to_mm, "{stem}: unit_to_mm");
    assert_eq!(
        decoded.frame.origin, twin.frame.origin,
        "{stem}: frame origin"
    );
    assert_eq!(decoded.frame.dir, twin.frame.dir, "{stem}: frame dir");
    assert_eq!(decoded.frame.x_dir, twin.frame.x_dir, "{stem}: frame x_dir");
    assert_eq!(decoded.strings, twin.strings, "{stem}: string table");
    assert_eq!(
        decoded.depth_extent.map(|extent| (extent.near, extent.far)),
        Some((twin.depth_near, twin.depth_far)),
        "{stem}: depth extent"
    );
    assert_eq!(decoded.hlr_ms, twin.hlr_ms, "{stem}: hlr_ms");

    assert_eq!(decoded.bodies.len(), twin.bodies.len(), "{stem}: bodies");
    for (row, (got, want)) in decoded.bodies.iter().zip(&twin.bodies).enumerate() {
        assert_eq!(
            Some(want.id.as_str()),
            decoded.strings.get(got.id as usize).map(String::as_str),
            "{stem}: body {row} id"
        );
        let instance = got
            .instance_path
            .and_then(|index| decoded.strings.get(index as usize).map(String::as_str));
        assert_eq!(
            want.instance_path.as_deref(),
            instance,
            "{stem}: body {row} instance path"
        );
    }

    assert_eq!(decoded.edges.len(), twin.edges.len(), "{stem}: edges");
    for (row, (got, want)) in decoded.edges.iter().zip(&twin.edges).enumerate() {
        assert_eq!(got.body, want.body, "{stem}: edge {row} body");
        assert_eq!(
            Some(want.query.as_str()),
            decoded.strings.get(got.query as usize).map(String::as_str),
            "{stem}: edge {row} query"
        );
        assert_eq!(
            got.geom,
            expected_geom(&want.geom),
            "{stem}: edge {row} geometry"
        );
    }

    assert_eq!(
        decoded.vertices.len(),
        twin.vertices.len(),
        "{stem}: vertices"
    );
    for (row, (got, want)) in decoded.vertices.iter().zip(&twin.vertices).enumerate() {
        assert_eq!(got.body, want.body, "{stem}: vertex {row} body");
        assert_eq!(
            Some(want.query.as_str()),
            decoded.strings.get(got.query as usize).map(String::as_str),
            "{stem}: vertex {row} query"
        );
        assert_eq!(got.point, want.point, "{stem}: vertex {row} point");
    }

    assert_eq!(decoded.faces.len(), twin.faces.len(), "{stem}: faces");
    for (row, (got, want)) in decoded.faces.iter().zip(&twin.faces).enumerate() {
        assert_eq!(got.body, want.body, "{stem}: face {row} body");
        assert_eq!(
            Some(want.query.as_str()),
            decoded.strings.get(got.query as usize).map(String::as_str),
            "{stem}: face {row} query"
        );
        assert_eq!(got.facts, expected_facts(want), "{stem}: face {row} facts");
    }

    assert_eq!(
        decoded.segments.len(),
        twin.segments.len(),
        "{stem}: segments"
    );
    for (row, (got, want)) in decoded.segments.iter().zip(&twin.segments).enumerate() {
        assert_eq!(got.class, want.class, "{stem}: segment {row} class");
        assert_eq!(
            got.source_kind, want.source_kind,
            "{stem}: segment {row} source kind"
        );
        assert_eq!(got.source, want.source, "{stem}: segment {row} source");
        assert_eq!(
            curve_kind(&got.curve),
            want.curve,
            "{stem}: segment {row} curve kind"
        );
        assert_eq!(
            curve_params(&got.curve),
            want.params,
            "{stem}: segment {row} params"
        );
    }

    assert_eq!(decoded.regions.len(), twin.regions.len(), "{stem}: regions");
    for (row, (got, want)) in decoded.regions.iter().zip(&twin.regions).enumerate() {
        assert_eq!(got.body, want.body, "{stem}: region {row} body");
        assert_eq!(
            got.loops.len(),
            want.loops.len(),
            "{stem}: region {row} loops"
        );
        for (got, want) in got.loops.iter().zip(&want.loops) {
            assert_eq!(got.outer, want.outer, "{stem}: region {row} outer");
            let got: Vec<(u8, Vec<f64>, Option<u32>)> = got
                .curves
                .iter()
                .map(|piece| {
                    (
                        curve_kind(&piece.curve),
                        curve_params(&piece.curve),
                        piece.face,
                    )
                })
                .collect();
            let want: Vec<(u8, Vec<f64>, Option<u32>)> = want
                .curves
                .iter()
                .map(|piece| (piece.curve, piece.params.clone(), piece.face))
                .collect();
            assert_eq!(got, want, "{stem}: region {row} curves");
        }
    }

    assert_eq!(decoded.threads.len(), twin.threads.len(), "{stem}: threads");
    for (row, (got, want)) in decoded.threads.iter().zip(&twin.threads).enumerate() {
        assert_eq!(got.face, want.face, "{stem}: thread {row} face");
        assert_eq!(got.center, want.center, "{stem}: thread {row} center");
        assert_eq!(got.axis, want.axis, "{stem}: thread {row} axis");
        assert_eq!(got.length, want.length, "{stem}: thread {row} length");
        assert_eq!(got.wall, want.wall, "{stem}: thread {row} wall");
        assert_eq!(got.minor, want.minor, "{stem}: thread {row} minor");
        assert_eq!(got.major, want.major, "{stem}: thread {row} major");
        assert_eq!(got.external, want.external, "{stem}: thread {row} external");
        assert_eq!(want.mark.kind, "thread");
        assert_eq!(
            got.mark,
            crate::projection::ThreadMark::Thread {
                nominal: want.mark.nominal,
                pitch: want.mark.pitch,
                name: want.mark.name.clone(),
            },
            "{stem}: thread {row} mark"
        );
    }
}

// ─── A hand-built wire ───
// The default is a valid one-edge, one-segment projection; every refusal test
// mutates exactly one value, so the named error can only come from that value.

#[derive(Clone)]
struct TestEdge {
    body: u32,
    query: u32,
    kind: u8,
    params: Vec<f64>,
}

impl Default for TestEdge {
    fn default() -> Self {
        TestEdge {
            body: 0,
            query: 0,
            kind: 0,
            params: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        }
    }
}

#[derive(Clone)]
struct TestFace {
    body: u32,
    query: u32,
    surface: u8,
    params: Vec<f64>,
}

#[derive(Clone)]
struct TestSegment {
    class: u8,
    source_kind: u8,
    source: u32,
    curve: u8,
    params: Vec<f64>,
}

impl Default for TestSegment {
    fn default() -> Self {
        TestSegment {
            class: 3,
            source_kind: 0,
            source: 0,
            curve: 0,
            params: vec![0.0, 0.0, 1.0, 0.0],
        }
    }
}

#[derive(Clone)]
struct TestProjection {
    unit_to_mm: f64,
    depth_near: f64,
    depth_far: f64,
    hlr_ms: f64,
    frame: [f64; 9],
    strings: Vec<Vec<u8>>,
    bodies: Vec<(u32, u32)>,
    edges: Vec<TestEdge>,
    vertices: Vec<(u32, u32, [f64; 3])>,
    faces: Vec<TestFace>,
    segments: Vec<TestSegment>,
}

impl Default for TestProjection {
    fn default() -> Self {
        TestProjection {
            unit_to_mm: 1.0,
            depth_near: 0.0,
            depth_far: 0.0,
            hlr_ms: 0.0,
            frame: [0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0],
            strings: vec![b"q".to_vec()],
            bodies: vec![(0, u32::MAX)],
            edges: vec![TestEdge::default()],
            vertices: Vec::new(),
            faces: Vec::new(),
            segments: vec![TestSegment::default()],
        }
    }
}

impl TestProjection {
    fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"DVP1");
        out.push(super::types::DVP_VERSION);
        out.extend_from_slice(&[0, 0, 0]);
        out.extend_from_slice(&self.unit_to_mm.to_le_bytes());
        for value in self.frame {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&(self.strings.len() as u32).to_le_bytes());
        for string in &self.strings {
            out.extend_from_slice(&(string.len() as u32).to_le_bytes());
            out.extend_from_slice(string);
        }
        out.extend_from_slice(&(self.bodies.len() as u32).to_le_bytes());
        for (id, instance) in &self.bodies {
            out.extend_from_slice(&id.to_le_bytes());
            out.extend_from_slice(&instance.to_le_bytes());
        }
        out.extend_from_slice(&(self.edges.len() as u32).to_le_bytes());
        for edge in &self.edges {
            out.extend_from_slice(&edge.body.to_le_bytes());
            out.extend_from_slice(&edge.query.to_le_bytes());
            out.push(edge.kind);
            for value in &edge.params {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
        out.extend_from_slice(&(self.vertices.len() as u32).to_le_bytes());
        for (body, query, point) in &self.vertices {
            out.extend_from_slice(&body.to_le_bytes());
            out.extend_from_slice(&query.to_le_bytes());
            for value in point {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
        out.extend_from_slice(&(self.faces.len() as u32).to_le_bytes());
        for face in &self.faces {
            out.extend_from_slice(&face.body.to_le_bytes());
            out.extend_from_slice(&face.query.to_le_bytes());
            out.push(face.surface);
            for value in &face.params {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
        out.extend_from_slice(&(self.segments.len() as u32).to_le_bytes());
        for segment in &self.segments {
            out.push(segment.class);
            out.push(segment.source_kind);
            out.extend_from_slice(&segment.source.to_le_bytes());
            out.push(segment.curve);
            out.extend_from_slice(&(segment.params.len() as u32).to_le_bytes());
            for value in &segment.params {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
        // Version 2's region table and version 3's thread table: this encoder
        // writes a section-less view with no threads.
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&self.depth_near.to_le_bytes());
        out.extend_from_slice(&self.depth_far.to_le_bytes());
        out.extend_from_slice(&self.hlr_ms.to_le_bytes());
        out
    }
}

fn expect_error(wire: &TestProjection, matches: impl Fn(&DecodeError) -> bool, what: &str) {
    match decode(&wire.encode()) {
        Err(error) if matches(&error) => {}
        other => panic!("{what}: expected its named refusal, got {other:?}"),
    }
}

// ─── Fixtures ───

#[test]
fn every_part_and_view_fixture_exists() {
    let stems = fixture_stems();
    for part in PARTS {
        for view in VIEWS {
            let stem = format!("{part}-{view}");
            assert!(stems.contains(&stem), "missing fixture {stem}.dvp");
            assert!(
                fixture_dir().join(format!("{stem}.json")).is_file(),
                "missing fixture {stem}.json"
            );
        }
    }
}

#[test]
fn every_fixture_decodes() {
    for stem in fixture_stems() {
        let projection =
            decode(&fixture_bytes(&stem)).unwrap_or_else(|e| panic!("{stem}.dvp refused: {e}"));
        assert!(!projection.bodies.is_empty(), "{stem}: no body rows");
        // A sphere has no non-hidden edge at all: its seam is display-only, so
        // the edge table may be empty while the faces and silhouettes are not.
        assert!(!projection.faces.is_empty(), "{stem}: no face rows");
        assert!(!projection.segments.is_empty(), "{stem}: no segments");
    }
}

#[test]
fn every_value_equals_the_json_twin() {
    for stem in fixture_stems() {
        let decoded = decode(&fixture_bytes(&stem)).expect("fixture decodes");
        let raw = fs::read_to_string(fixture_dir().join(format!("{stem}.json"))).expect("twin");
        let twin: Twin = serde_json::from_str(&raw).expect("twin JSON");
        assert_matches_twin(&stem, &decoded, &twin);

        // Row counts are a separate, cheaper contract even when a value compare
        // above already walked the same arrays.
        let value: Value = serde_json::from_str(&raw).expect("twin JSON value");
        assert_eq!(
            decoded.strings.len(),
            json_len(&value, "strings"),
            "{stem}: strings"
        );
        assert_eq!(
            decoded.bodies.len(),
            json_len(&value, "bodies"),
            "{stem}: bodies"
        );
        assert_eq!(
            decoded.edges.len(),
            json_len(&value, "edges"),
            "{stem}: edges"
        );
        assert_eq!(
            decoded.vertices.len(),
            json_len(&value, "vertices"),
            "{stem}: vertices"
        );
        assert_eq!(
            decoded.faces.len(),
            json_len(&value, "faces"),
            "{stem}: faces"
        );
        assert_eq!(
            decoded.segments.len(),
            json_len(&value, "segments"),
            "{stem}: segments"
        );
    }
}

#[test]
fn the_assembly_fixture_carries_two_instance_paths() {
    let projection =
        decode(&fixture_bytes("two-boxes-assembly-front")).expect("the assembly fixture decodes");
    let paths: Vec<&str> = projection
        .bodies
        .iter()
        .filter_map(|body| projection.body_instance_path(body))
        .collect();
    assert_eq!(paths, vec!["near", "far"]);
}

#[test]
fn fixtures_cover_the_curves_and_surfaces() {
    let mut curves = std::collections::BTreeSet::new();
    let mut surfaces = std::collections::BTreeSet::new();
    for stem in fixture_stems() {
        let projection = decode(&fixture_bytes(&stem)).expect("fixture decodes");
        for segment in &projection.segments {
            curves.insert(curve_kind(&segment.curve));
        }
        for face in &projection.faces {
            surfaces.insert(surface_code(face));
        }
    }
    // 3 = polyline (the spline fixture), 1 = arc/circle, 2 = ellipse.
    assert!(curves.contains(&3), "no fixture carries a polyline segment");
    // 1 cylinder, 2 cone, 3 sphere, 4 torus.
    for code in [1, 2, 3, 4] {
        assert!(
            surfaces.contains(&code),
            "no fixture carries surface {code}"
        );
    }
}

// ─── Decoder refusals ───

#[test]
fn a_version_two_region_table_decodes() {
    let mut wire = TestProjection::default();
    wire.faces.push(TestFace {
        body: 0,
        query: 0,
        surface: 0,
        params: vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0],
    });
    let mut bytes = wire.encode();
    // Replace the empty region and thread tables and the trailing depth extent
    // with one region, no threads and no depth.
    let hlr = bytes.split_off(bytes.len() - 8);
    let _ = bytes.split_off(bytes.len() - 24);
    bytes.extend_from_slice(&1u32.to_le_bytes()); // one region
    bytes.extend_from_slice(&0u32.to_le_bytes()); // body 0
    bytes.extend_from_slice(&1u32.to_le_bytes()); // one loop
    bytes.push(1); // outer
    bytes.extend_from_slice(&1u32.to_le_bytes()); // one curve
    bytes.push(0); // line
    bytes.extend_from_slice(&4u32.to_le_bytes());
    for value in [0.0f64, 0.0, 1.0, 0.0] {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes.extend_from_slice(&0u32.to_le_bytes()); // face row 0
    bytes.extend_from_slice(&0u32.to_le_bytes()); // no threads
    bytes.extend_from_slice(&0.0f64.to_le_bytes());
    bytes.extend_from_slice(&0.0f64.to_le_bytes());
    bytes.extend_from_slice(&hlr);
    let decoded = decode(&bytes).expect("a region table decodes");
    assert_eq!(decoded.version, super::types::DVP_VERSION);
    assert_eq!(decoded.regions.len(), 1);
    assert_eq!(decoded.regions[0].body, 0);
    assert!(decoded.regions[0].loops[0].outer);
    assert_eq!(decoded.regions[0].loops[0].curves[0].face, Some(0));
    assert_eq!(
        decoded.regions[0].loops[0].curves[0].curve,
        crate::projection::Curve2d::Line {
            p0: [0.0, 0.0],
            p1: [1.0, 0.0],
        }
    );
}

#[test]
fn a_version_one_buffer_still_decodes_without_regions() {
    // The checked-in fixtures move with the wire version, so take a current
    // buffer whose region and thread tables are empty and strip them: that is
    // exactly the version 1 layout, and it must keep decoding.
    let bytes = std::fs::read(fixture_dir().join("box-front.dvp")).expect("the fixture reads");
    assert_eq!(bytes[4], super::types::DVP_VERSION);
    let mut v1 = bytes[..bytes.len() - 32].to_vec();
    v1[4] = 1;
    v1.extend_from_slice(&bytes[bytes.len() - 8..]);
    let decoded = decode(&v1).expect("a version 1 buffer decodes");
    assert_eq!(decoded.version, 1);
    assert!(decoded.regions.is_empty());
    assert!(decoded.threads.is_empty());
}

#[test]
fn a_version_two_buffer_still_decodes_without_threads() {
    // Strip the empty thread table and the depth extent: the version 2
    // layout.
    let bytes = std::fs::read(fixture_dir().join("box-front.dvp")).expect("the fixture reads");
    let mut v2 = bytes[..bytes.len() - 28].to_vec();
    v2[4] = 2;
    v2.extend_from_slice(&bytes[bytes.len() - 8..]);
    let decoded = decode(&v2).expect("a version 2 buffer decodes");
    assert_eq!(decoded.version, 2);
    assert!(decoded.threads.is_empty());
}

/// The current-version bytes of a thread-free test projection with one thread
/// row spliced in before `hlr_ms`. `name_index` is the string-table index of
/// the thread's optional name; `u32::MAX` writes no name.
fn bytes_with_thread(face: u32, name_index: u32) -> Vec<u8> {
    let mut wire = TestProjection {
        strings: vec![b"q".to_vec(), b"G 1/4".to_vec()],
        ..Default::default()
    };
    wire.faces.push(TestFace {
        body: 0,
        query: 0,
        surface: 1,
        params: vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.5],
    });
    let mut bytes = wire.encode();
    // The tail is the depth extent and `hlr_ms`, after the empty thread count.
    let tail = bytes.split_off(bytes.len() - 24);
    let _ = bytes.split_off(bytes.len() - 4);
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&face.to_le_bytes());
    for value in [1.0f64, 2.0, 3.0, 0.0, 0.0, 1.0, 8.0, 1.5, 1.5, 2.0] {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes.push(1); // external
    bytes.push(0); // mark kind: thread
    for value in [4.0f64, 0.7] {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes.extend_from_slice(&name_index.to_le_bytes());
    bytes.extend_from_slice(&tail);
    bytes
}

/// The current-version bytes of a one-row knurl table, before `hlr_ms`.
fn bytes_with_knurl(pattern: u8, name_index: u32) -> Vec<u8> {
    let mut wire = TestProjection {
        strings: vec![b"q".to_vec(), b"Rolled".to_vec()],
        ..Default::default()
    };
    wire.faces.push(TestFace {
        body: 0,
        query: 0,
        surface: 1,
        params: vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.5],
    });
    let mut bytes = wire.encode();
    let tail = bytes.split_off(bytes.len() - 24);
    let _ = bytes.split_off(bytes.len() - 4);
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    for value in [1.0f64, 2.0, 3.0, 0.0, 0.0, 1.0, 8.0, 1.5, 1.5, 1.5] {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes.push(1); // external
    bytes.push(1); // mark kind: knurl
    bytes.push(pattern);
    bytes.extend_from_slice(&0.8f64.to_le_bytes());
    bytes.extend_from_slice(&name_index.to_le_bytes());
    bytes.extend_from_slice(&tail);
    bytes
}

#[test]
fn a_version_nine_buffer_decodes_a_knurl_row_and_its_din_text() {
    for (code, din) in [(0, "RAA"), (1, "RBL"), (2, "RBR"), (3, "RGE")] {
        let decoded = decode(&bytes_with_knurl(code, u32::MAX)).expect("a knurl row decodes");
        assert_eq!(decoded.threads.len(), 1);
        assert_eq!(
            decoded.thread_name(&decoded.threads[0]),
            Some(format!("DIN 82 {din} 0.8"))
        );
    }
    let named = decode(&bytes_with_knurl(3, 1)).expect("a named knurl decodes");
    assert_eq!(
        named.thread_name(&named.threads[0]),
        Some("Rolled".to_string())
    );
    match decode(&bytes_with_knurl(9, u32::MAX)) {
        Err(DecodeError::BadKnurlPattern(9)) => {}
        other => panic!("expected BadKnurlPattern(9), got {other:?}"),
    }
}

/// An older buffer's thread row: minor, major and (from version 5) a
/// designation string index.
fn older_bytes_with_thread(version: u8, face: u32, designation: u32) -> Vec<u8> {
    let mut wire = TestProjection {
        strings: vec![b"q".to_vec(), b"M4x0.7".to_vec()],
        ..Default::default()
    };
    wire.faces.push(TestFace {
        body: 0,
        query: 0,
        surface: 1,
        params: vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.5],
    });
    let mut bytes = wire.encode();
    let hlr = bytes.split_off(bytes.len() - 8);
    let depth = bytes.split_off(bytes.len() - 16);
    let _ = bytes.split_off(bytes.len() - 4);
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&face.to_le_bytes());
    for value in [1.0f64, 2.0, 3.0, 0.0, 0.0, 1.0, 8.0, 1.5, 2.0] {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    if version >= 5 {
        bytes.extend_from_slice(&designation.to_le_bytes());
    }
    if version >= 7 {
        bytes.extend_from_slice(&depth);
    }
    bytes.extend_from_slice(&hlr);
    bytes[4] = version;
    bytes
}

#[test]
fn a_version_seven_buffer_decodes_its_depth_extent_and_legacy_thread_row() {
    // Version 7 predates the tagged mark: the thread row is the legacy
    // minor/major/designation shape, and the depth extent follows it.
    let decoded = decode(&older_bytes_with_thread(7, 0, 1)).expect("a version 7 buffer decodes");
    assert_eq!(decoded.version, 7);
    assert_eq!(
        decoded.depth_extent,
        Some(crate::projection::DepthExtent {
            near: 0.0,
            far: 0.0
        })
    );
    assert_eq!(decoded.threads.len(), 1);
    assert_eq!(decoded.threads[0].major, 2.0);
    assert_eq!(decoded.threads[0].wall, decoded.threads[0].minor);
    assert!(!decoded.threads[0].external);
    assert_eq!(
        decoded.thread_name(&decoded.threads[0]),
        Some("M4x0.7".to_string())
    );
}

#[test]
fn a_thread_table_decodes_with_its_wall_external_flag_and_mark() {
    let decoded = decode(&bytes_with_thread(0, u32::MAX)).expect("a thread table decodes");
    assert_eq!(decoded.threads.len(), 1);
    assert_eq!(
        decoded.threads[0],
        crate::projection::ThreadRow {
            face: 0,
            center: [1.0, 2.0, 3.0],
            axis: [0.0, 0.0, 1.0],
            length: 8.0,
            wall: 1.5,
            minor: 1.5,
            major: 2.0,
            external: true,
            mark: crate::projection::ThreadMark::Thread {
                nominal: 4.0,
                pitch: 0.7,
                name: None,
            },
        }
    );
    assert_eq!(
        decoded.thread_name(&decoded.threads[0]),
        Some("M4x0.7".to_string())
    );

    let named = decode(&bytes_with_thread(0, 1)).expect("a named thread decodes");
    assert_eq!(
        named.thread_name(&named.threads[0]),
        Some("G 1/4".to_string())
    );
}

#[test]
fn a_thread_table_older_than_the_mark_still_decodes() {
    for version in [3, 4, 5, 6] {
        let decoded =
            decode(&older_bytes_with_thread(version, 0, 1)).expect("an older thread table decodes");
        assert_eq!(decoded.threads.len(), 1);
        let row = &decoded.threads[0];
        assert_eq!(row.major, 2.0);
        assert_eq!(row.wall, row.minor);
        assert!(!row.external);
        if version >= 5 {
            assert_eq!(decoded.thread_name(row), Some("M4x0.7".to_string()));
        } else {
            assert_eq!(decoded.thread_name(row), None);
        }
    }
}

#[test]
fn a_thread_row_naming_a_missing_face_or_string_refuses_by_name() {
    match decode(&bytes_with_thread(7, 1)) {
        Err(DecodeError::BadRowRef { index: 7, .. }) => {}
        other => panic!("expected BadRowRef(7), got {other:?}"),
    }
    match decode(&bytes_with_thread(0, 9)) {
        Err(DecodeError::BadStringRef { index: 9, .. }) => {}
        other => panic!("expected BadStringRef(9), got {other:?}"),
    }
}

#[test]
fn the_section_fixture_carries_two_regions() {
    let bytes = std::fs::read(fixture_dir().join("box-hole-section.dvp"))
        .expect("the section fixture reads");
    let decoded = decode(&bytes).expect("the section fixture decodes");
    assert_eq!(decoded.version, super::types::DVP_VERSION);
    assert_eq!(decoded.regions.len(), 2, "the hole gap splits the material");
    for region in &decoded.regions {
        assert!(!region.loops.is_empty());
        for loop_ in &region.loops {
            for curve in &loop_.curves {
                let face = curve.face.expect("a full section has no border");
                assert!((face as usize) < decoded.faces.len());
            }
        }
    }
}

#[test]
fn unknown_version_refuses_by_name() {
    let mut bytes = fixture_bytes("box-front");
    bytes[4] = 99;
    match decode(&bytes) {
        Err(DecodeError::UnknownVersion(99)) => {}
        other => panic!("expected UnknownVersion(99), got {other:?}"),
    }
}

#[test]
fn bad_magic_refuses_by_name() {
    let mut bytes = fixture_bytes("box-front");
    bytes[0] = b'X';
    match decode(&bytes) {
        Err(DecodeError::BadMagic(_)) => {}
        other => panic!("expected BadMagic, got {other:?}"),
    }
}

#[test]
fn truncated_buffers_refuse_by_name() {
    let bytes = fixture_bytes("box-front");
    for len in 0..bytes.len() {
        match decode(&bytes[..len]) {
            Err(DecodeError::Truncated { .. }) => {}
            other => panic!("prefix {len} did not refuse: {other:?}"),
        }
    }
}

#[test]
fn a_bad_depth_extent_refuses_by_name() {
    for (near, far) in [(0.0, 1.0), (f64::NAN, 0.0), (1.0, f64::INFINITY)] {
        let wire = TestProjection {
            depth_near: near,
            depth_far: far,
            ..Default::default()
        };
        expect_error(
            &wire,
            |e| *e == DecodeError::BadDepthExtent,
            "BadDepthExtent",
        );
    }
}

#[test]
fn bad_unit_refuses_by_name() {
    for unit in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let wire = TestProjection {
            unit_to_mm: unit,
            ..Default::default()
        };
        expect_error(&wire, |e| *e == DecodeError::BadUnit, "BadUnit");
    }
}

#[test]
fn corrupt_frame_refuses_by_name() {
    let bad_dir = TestProjection {
        frame: [0.0, 0.0, 0.0, f64::NAN, 0.0, -1.0, 1.0, 0.0, 0.0],
        ..Default::default()
    };
    expect_error(
        &bad_dir,
        |e| matches!(e, DecodeError::NonFinite { field } if *field == "frame dir"),
        "non-finite frame dir",
    );
    let zero_axis = TestProjection {
        frame: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        ..Default::default()
    };
    expect_error(
        &zero_axis,
        |e| matches!(e, DecodeError::NotUnit { field } if *field == "frame dir"),
        "zero frame dir",
    );
    let scaled_x = TestProjection {
        frame: [0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 2.0, 0.0, 0.0],
        ..Default::default()
    };
    expect_error(
        &scaled_x,
        |e| matches!(e, DecodeError::NotUnit { field } if *field == "frame x_dir"),
        "non-unit frame x_dir",
    );
    let tilted_x = TestProjection {
        frame: [0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 1.0],
        ..Default::default()
    };
    expect_error(
        &tilted_x,
        |e| matches!(e, DecodeError::NotPerpendicular { field } if *field == "frame x_dir"),
        "tilted frame x_dir",
    );
    let bad_origin = TestProjection {
        frame: [f64::INFINITY, 0.0, 0.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0],
        ..Default::default()
    };
    expect_error(
        &bad_origin,
        |e| matches!(e, DecodeError::NonFinite { field } if *field == "frame origin"),
        "non-finite frame origin",
    );
}

#[test]
fn corrupt_geometry_values_refuse_by_name() {
    let wire = TestProjection {
        edges: vec![TestEdge {
            kind: 1,
            params: vec![0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::NotPositive { field } if *field == "edge circle radius"),
        "negative edge circle radius",
    );

    let mut wire = TestProjection::default();
    wire.faces.push(TestFace {
        body: 0,
        query: 0,
        surface: 1,
        params: vec![0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
    });
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::NotPositive { field } if *field == "face radius"),
        "zero face radius",
    );

    let wire = TestProjection {
        vertices: vec![(0, 0, [0.0, f64::NAN, 0.0])],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::NonFinite { field } if *field == "vertex point"),
        "non-finite vertex point",
    );

    let wire = TestProjection {
        segments: vec![TestSegment {
            curve: 1,
            params: vec![0.0, 0.0, -2.0, 0.0, 1.0],
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::NotPositive { field } if *field == "curve arc radius"),
        "negative curve arc radius",
    );

    let wire = TestProjection {
        segments: vec![TestSegment {
            curve: 0,
            params: vec![0.0, 0.0, f64::INFINITY, 0.0],
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::NonFinite { field } if *field == "curve line point"),
        "non-finite curve line point",
    );

    let wire = TestProjection {
        segments: vec![TestSegment {
            curve: 1,
            params: vec![0.0, 0.0, 2.0, 0.0, f64::NAN],
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::NonFinite { field } if *field == "curve arc angle"),
        "non-finite curve arc angle",
    );
}

#[test]
fn corrupt_hlr_ms_refuses_by_name() {
    for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let wire = TestProjection {
            hlr_ms: value,
            ..Default::default()
        };
        expect_error(
            &wire,
            |e| matches!(e, DecodeError::NonFinite { field } if *field == "hlr_ms"),
            "non-finite hlr_ms",
        );
    }
}

#[test]
fn bad_utf8_refuses_by_name() {
    let wire = TestProjection {
        strings: vec![vec![0xff]],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::BadUtf8 { .. }),
        "BadUtf8",
    );
}

#[test]
fn bad_edge_kind_refuses_by_name() {
    let wire = TestProjection {
        edges: vec![TestEdge {
            kind: 9,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(&wire, |e| *e == DecodeError::BadEdgeKind(9), "BadEdgeKind");
}

#[test]
fn bad_surface_code_refuses_by_name() {
    let mut wire = TestProjection::default();
    wire.faces.push(TestFace {
        body: 0,
        query: 0,
        surface: 9,
        params: Vec::new(),
    });
    expect_error(
        &wire,
        |e| *e == DecodeError::BadSurfaceCode(9),
        "BadSurfaceCode",
    );
}

#[test]
fn bad_segment_class_refuses_by_name() {
    let wire = TestProjection {
        segments: vec![TestSegment {
            class: 0x40,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| *e == DecodeError::BadSegmentClass(0x40),
        "BadSegmentClass",
    );
}

#[test]
fn bad_curve_kind_refuses_by_name() {
    let wire = TestProjection {
        segments: vec![TestSegment {
            curve: 9,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| *e == DecodeError::BadCurveKind(9),
        "BadCurveKind",
    );
}

#[test]
fn bad_source_kind_refuses_by_name() {
    let wire = TestProjection {
        segments: vec![TestSegment {
            source_kind: 3,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| *e == DecodeError::BadSourceKind(3),
        "BadSourceKind",
    );
}

#[test]
fn a_break_segment_names_a_body() {
    let mut wire = TestProjection {
        segments: vec![TestSegment {
            class: 0x21,
            source_kind: 2,
            source: 1,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::BadRowRef { index: 1, .. }),
        "a break segment of no body",
    );
    wire.segments[0].source = 0;
    let decoded = decode(&wire.encode()).expect("the break segment decodes");
    assert_eq!(decoded.segments[0].class, 0x21);
}

#[test]
fn bad_body_ref_refuses_by_name() {
    let wire = TestProjection {
        edges: vec![TestEdge {
            body: 5,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::BadBodyRef { row: 0, body: 5 }),
        "BadBodyRef",
    );
}

#[test]
fn bad_string_ref_refuses_by_name() {
    let wire = TestProjection {
        edges: vec![TestEdge {
            query: 5,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::BadStringRef { row: 0, index: 5 }),
        "BadStringRef",
    );
}

#[test]
fn bad_row_ref_refuses_by_name() {
    let wire = TestProjection {
        segments: vec![TestSegment {
            source: 5,
            ..Default::default()
        }],
        ..Default::default()
    };
    expect_error(
        &wire,
        |e| matches!(e, DecodeError::BadRowRef { row: 0, index: 5 }),
        "BadRowRef",
    );
}

#[test]
fn trailing_bytes_refuse_by_name() {
    let mut bytes = TestProjection::default().encode();
    bytes.push(0);
    match decode(&bytes) {
        Err(DecodeError::Trailing { bytes: 1 }) => {}
        other => panic!("expected Trailing {{ bytes: 1 }}, got {other:?}"),
    }
}

// ─── Curve 3 (polyline) ───

fn polyline_wire(params: Vec<f64>) -> TestProjection {
    TestProjection {
        segments: vec![TestSegment {
            curve: 3,
            params,
            ..Default::default()
        }],
        ..Default::default()
    }
}

#[test]
fn polyline_decodes_n_points_in_2n_plus_1_slots() {
    let projection =
        decode(&polyline_wire(vec![2.0, 0.0, 0.0, 1.0, 0.0]).encode()).expect("valid polyline");
    match &projection.segments[0].curve {
        Curve2d::Polyline { points } => assert_eq!(points, &vec![[0.0, 0.0], [1.0, 0.0]]),
        other => panic!("expected a polyline, got {other:?}"),
    }
}

#[test]
fn polyline_short_block_refuses() {
    expect_error(
        &polyline_wire(vec![2.0, 0.0, 0.0]),
        |e| {
            matches!(
                e,
                DecodeError::BadCurveLength {
                    segment: 0,
                    curve: 3,
                    params: 3
                }
            )
        },
        "short polyline",
    );
}

#[test]
fn polyline_huge_count_refuses_without_panicking() {
    expect_error(
        &polyline_wire(vec![1e300, 0.0, 0.0]),
        |e| {
            matches!(
                e,
                DecodeError::BadCurveLength {
                    segment: 0,
                    curve: 3,
                    ..
                }
            )
        },
        "huge polyline count",
    );
}

#[test]
fn polyline_non_integer_count_refuses() {
    expect_error(
        &polyline_wire(vec![1.5, 0.0, 0.0, 0.0]),
        |e| {
            matches!(
                e,
                DecodeError::BadCurveLength {
                    segment: 0,
                    curve: 3,
                    ..
                }
            )
        },
        "non-integer polyline count",
    );
}

#[test]
fn polyline_overflowing_count_refuses() {
    expect_error(
        &polyline_wire(vec![1e18, 0.0, 0.0]),
        |e| {
            matches!(
                e,
                DecodeError::BadCurveLength {
                    segment: 0,
                    curve: 3,
                    ..
                }
            )
        },
        "overflowing polyline count",
    );
}

#[test]
fn no_prefix_length_panics() {
    for stem in fixture_stems() {
        let bytes = fixture_bytes(&stem);
        for len in 0..bytes.len() {
            let _ = decode(&bytes[..len]);
        }
    }
    let wire = polyline_wire(vec![2.0, 0.0, 0.0, 1.0, 0.0]).encode();
    for len in 0..wire.len() {
        let _ = decode(&wire[..len]);
    }
}

fn surface_code(face: &FaceRow) -> u8 {
    match &face.facts {
        SurfaceFacts::Flat { .. } => 0,
        SurfaceFacts::Cylinder { .. } => 1,
        SurfaceFacts::Cone { .. } => 2,
        SurfaceFacts::Sphere { .. } => 3,
        SurfaceFacts::Torus { .. } => 4,
        SurfaceFacts::Freeform { .. } => 5,
    }
}
