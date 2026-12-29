//! The sheet metal model: the fact input, the seed, the recognized model and
//! the flat pattern. Plain data only; the recognizer derives every field.
//!
//! The types here are the contract of the SHT1 wire (`codec.rs`) and of the
//! fixture JSON the TS harvester writes. The field names are the JSON names,
//! which is why the serde derives are unconditional: one spelling for the wire,
//! the fixtures and a bugreport dump.

use crate::refusal::SheetNote;
use serde::{Deserialize, Serialize};

pub type P2 = [f64; 2];
pub type P3 = [f64; 3];

/// A rigid transform: a rotation matrix (row major, world to flat) and a
/// translation. The recognizer composes one per element along the tree.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rigid3 {
    pub rot: [f64; 9],
    pub trans: P3,
}

impl Rigid3 {
    pub const IDENTITY: Rigid3 = Rigid3 {
        rot: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        trans: [0.0, 0.0, 0.0],
    };

    pub fn apply(&self, p: P3) -> P3 {
        let r = &self.rot;
        [
            r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + self.trans[0],
            r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + self.trans[1],
            r[6] * p[0] + r[7] * p[1] + r[8] * p[2] + self.trans[2],
        ]
    }

    /// The composed transform `self * inner` (inner runs first).
    pub fn compose(&self, inner: &Rigid3) -> Rigid3 {
        let mut rot = [0.0; 9];
        for i in 0..3 {
            for j in 0..3 {
                let mut acc = 0.0;
                for k in 0..3 {
                    acc += self.rot[i * 3 + k] * inner.rot[k * 3 + j];
                }
                rot[i * 3 + j] = acc;
            }
        }
        Rigid3 {
            rot,
            trans: self.apply(inner.trans),
        }
    }

    /// The inverse of a rigid motion (the rotation is orthonormal).
    pub fn inverse(&self) -> Rigid3 {
        let mut rot = [0.0; 9];
        for i in 0..3 {
            for j in 0..3 {
                rot[i * 3 + j] = self.rot[j * 3 + i];
            }
        }
        let inv = Rigid3 {
            rot,
            trans: [0.0, 0.0, 0.0],
        };
        let t = inv.apply(self.trans);
        Rigid3 {
            rot,
            trans: [-t[0], -t[1], -t[2]],
        }
    }

    /// The transform that maps the frame (origin, x, y, normal) onto the XY
    /// plane: rotation rows are (x, y, normal).
    pub fn from_frame(origin: P3, x: P3, y: P3, normal: P3) -> Rigid3 {
        let rot = [
            x[0], x[1], x[2], y[0], y[1], y[2], normal[0], normal[1], normal[2],
        ];
        let r = Rigid3 {
            rot,
            trans: [0.0, 0.0, 0.0],
        };
        let t = r.apply(origin);
        Rigid3 {
            rot,
            trans: [-t[0], -t[1], -t[2]],
        }
    }

    /// The rigid image of the z = 0 point `[u, v]`.
    pub fn point2(&self, u: f64, v: f64) -> P3 {
        self.apply([u, v, 0.0])
    }
}

impl Default for Rigid3 {
    fn default() -> Self {
        Rigid3::IDENTITY
    }
}

/// A surface as the fact extraction reports it. A plane carries a point on the
/// plane and its OUTWARD normal (material on the other side); a cylinder's
/// `origin` is a point on its axis and `axis` the unit axis direction.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Surface {
    Plane {
        origin: P3,
        normal: P3,
        xdir: P3,
    },
    Cylinder {
        origin: P3,
        axis: P3,
        radius: f64,
        #[serde(default)]
        fitted: bool,
    },
    Cone {
        origin: P3,
        axis: P3,
        radius: f64,
        semi_angle: f64,
    },
    Sphere {
        origin: P3,
        radius: f64,
    },
    Torus {
        origin: P3,
        axis: P3,
        radius: f64,
        minor_radius: f64,
    },
    Other {
        geom_type: u32,
    },
}

impl Surface {
    pub fn kind_name(&self) -> &'static str {
        match self {
            Surface::Plane { .. } => "plane",
            Surface::Cylinder { .. } => "cylinder",
            Surface::Cone { .. } => "cone",
            Surface::Sphere { .. } => "sphere",
            Surface::Torus { .. } => "torus",
            Surface::Other { .. } => "other",
        }
    }
}

/// One loop edge: a canonical edge index and whether the loop traverses the
/// edge against its curve's own direction.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoopEdge {
    pub edge: u32,
    pub reversed: bool,
}

/// One face of the facts, in canonical face order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FaceFacts {
    pub surface: Surface,
    /// +1 when the face's outward normal is the surface's natural normal, -1
    /// when it is flipped (TopAbs_REVERSED). On a cylinder +1 means the face is
    /// the outer (convex) skin and -1 the inner (concave) one.
    pub outward_sign: f64,
    pub area: f64,
    /// Wires, outer first.
    pub loops: Vec<Vec<LoopEdge>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Curve {
    Line {
        p0: P3,
        p1: P3,
    },
    Circle {
        centre: P3,
        axis: P3,
        radius: f64,
        p0: P3,
        p1: P3,
        /// Signed parameter span: positive is CCW about `axis`.
        sweep: f64,
    },
    /// A sampled 3D polyline within the K9 linear tolerance.
    Sampled {
        points: Vec<P3>,
        closed: bool,
    },
}

impl Curve {
    pub fn start(&self) -> P3 {
        match self {
            Curve::Line { p0, .. } => *p0,
            Curve::Circle { p0, .. } => *p0,
            Curve::Sampled { points, .. } => points.first().copied().unwrap_or([0.0; 3]),
        }
    }

    pub fn end(&self) -> P3 {
        match self {
            Curve::Line { p1, .. } => *p1,
            Curve::Circle { p1, .. } => *p1,
            Curve::Sampled { points, .. } => points.last().copied().unwrap_or([0.0; 3]),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EdgeFacts {
    pub curve: Curve,
    /// The canonical indices of the one or two faces meeting at the edge.
    pub faces: Vec<u32>,
}

/// The one input of the recognizer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetFacts {
    pub faces: Vec<FaceFacts>,
    pub edges: Vec<EdgeFacts>,
    /// One UUID (or null) per canonical face.
    #[serde(default)]
    pub uuids: Vec<Option<String>>,
    /// One UUID (or null) per canonical edge.
    #[serde(default)]
    pub edge_uuids: Vec<Option<String>>,
    /// Per face, the pre-split parent TS resolved, or null (K5).
    #[serde(default)]
    pub parent_uuid: Vec<Option<String>>,
    #[serde(default)]
    pub shape_tol: f64,
    #[serde(default)]
    pub imported: bool,
    pub seed: SheetSeed,
}

/// The one K-factor a sheet body starts with: Convert's default, used by
/// `SheetSeed::default` and mirrored by the app's constant.
pub const DEFAULT_K_FACTOR: f64 = 0.5;

/// A gap the start feature cut, named by the cutter's surviving wall faces.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RipSeed {
    #[serde(default)]
    pub wall_faces: Vec<String>,
    #[serde(default)]
    pub gap: f64,
    #[serde(default)]
    pub relief: Relief,
}

/// The previous model's id map, keyed by the UUIDs of its faces (K5).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PreviousIdMap {
    #[serde(default)]
    pub panels: Vec<PreviousElement>,
    #[serde(default)]
    pub bends: Vec<PreviousElement>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PreviousElement {
    pub id: String,
    #[serde(default)]
    pub faces: Vec<String>,
}

/// User intent. Written only by the start feature and by sheet features; the
/// `previous` member is the one part recognition rewrites.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetSeed {
    #[serde(default)]
    pub fixed_face: Option<String>,
    pub k: f64,
    #[serde(default)]
    pub thickness: Option<f64>,
    #[serde(default)]
    pub default_radius: Option<f64>,
    #[serde(default)]
    pub rips: Vec<RipSeed>,
    #[serde(default)]
    pub previous: PreviousIdMap,
}

impl Default for SheetSeed {
    fn default() -> Self {
        SheetSeed {
            fixed_face: None,
            k: DEFAULT_K_FACTOR,
            thickness: None,
            default_radius: None,
            rips: Vec::new(),
            previous: PreviousIdMap::default(),
        }
    }
}

/// A bend end relief, reserved now (K10). Only `None` is produced in phase 1.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Relief {
    #[default]
    None,
    Round {
        d: f64,
    },
    Square {
        w: f64,
    },
}

/// Reserved bend kinds (K10). Conical and Sharp refuse until their phase.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BendKind {
    Cylindrical,
    Conical,
    Sharp,
}

/// Reserved hem kinds (K10).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HemKind {
    Open,
    Closed,
    Teardrop,
}

/// Reserved form kinds (K10).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FormKind {
    Closed,
    Lanced,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BendDirection {
    Up,
    Down,
}

/// A node of the bend tree: a panel or a bend.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "index", rename_all = "snake_case")]
pub enum Node {
    Panel(u32),
    Bend(u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Line3 {
    pub origin: P3,
    pub dir: P3,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Line2 {
    pub a: P2,
    pub b: P2,
}

/// One flat curve. `source_edge` is the canonical 3D edge it came from; a bend
/// centre line has none.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FlatCurve {
    Line {
        a: P2,
        b: P2,
        source_edge: Option<u32>,
    },
    Arc {
        centre: P2,
        radius: f64,
        start_angle: f64,
        end_angle: f64,
        ccw: bool,
        source_edge: Option<u32>,
    },
    Spline {
        poles: Vec<P2>,
        knots: Vec<f64>,
        source_edge: Option<u32>,
    },
}

impl FlatCurve {
    pub fn source_edge(&self) -> Option<u32> {
        match self {
            FlatCurve::Line { source_edge, .. }
            | FlatCurve::Arc { source_edge, .. }
            | FlatCurve::Spline { source_edge, .. } => *source_edge,
        }
    }

    pub fn start(&self) -> P2 {
        match self {
            FlatCurve::Line { a, .. } => *a,
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                ..
            } => [
                centre[0] + radius * start_angle.cos(),
                centre[1] + radius * start_angle.sin(),
            ],
            FlatCurve::Spline { poles, .. } => poles.first().copied().unwrap_or([0.0, 0.0]),
        }
    }

    pub fn end(&self) -> P2 {
        match self {
            FlatCurve::Line { b, .. } => *b,
            FlatCurve::Arc {
                centre,
                radius,
                end_angle,
                ..
            } => [
                centre[0] + radius * end_angle.cos(),
                centre[1] + radius * end_angle.sin(),
            ],
            FlatCurve::Spline { poles, .. } => poles.last().copied().unwrap_or([0.0, 0.0]),
        }
    }

    /// The curve's length; a spline is measured along its polyline.
    pub fn length(&self) -> f64 {
        match self {
            FlatCurve::Line { a, b, .. } => (b[0] - a[0]).hypot(b[1] - a[1]),
            FlatCurve::Arc {
                radius,
                start_angle,
                end_angle,
                ccw,
                ..
            } => radius.abs() * arc_turn(*start_angle, *end_angle, *ccw).abs(),
            FlatCurve::Spline { poles, .. } => spline_points(poles)
                .windows(2)
                .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
                .sum(),
        }
    }

    pub fn reversed(&self) -> FlatCurve {
        match self.clone() {
            FlatCurve::Line { a, b, source_edge } => FlatCurve::Line {
                a: b,
                b: a,
                source_edge,
            },
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ccw,
                source_edge,
            } => FlatCurve::Arc {
                centre,
                radius,
                start_angle: end_angle,
                end_angle: start_angle,
                ccw: !ccw,
                source_edge,
            },
            FlatCurve::Spline {
                mut poles,
                mut knots,
                source_edge,
            } => {
                poles.reverse();
                let ends = knots.first().zip(knots.last()).map_or(0.0, |(a, b)| a + b);
                knots.reverse();
                knots.iter_mut().for_each(|k| *k = ends - *k);
                FlatCurve::Spline {
                    poles,
                    knots,
                    source_edge,
                }
            }
        }
    }
}

/// The signed angle a flat arc turns through, positive counter-clockwise.
pub fn arc_turn(start_angle: f64, end_angle: f64, ccw: bool) -> f64 {
    let turn = end_angle - start_angle;
    if ccw && turn < 0.0 {
        turn + std::f64::consts::TAU
    } else if !ccw && turn > 0.0 {
        turn - std::f64::consts::TAU
    } else {
        turn
    }
}

/// How far a sampled spline may run from the curve between two points.
const SPLINE_CHORD_TOL: f64 = 1e-4;

/// A point of a cubic Bezier piece.
pub fn bezier_at(piece: &[P2; 4], t: f64) -> P2 {
    let s = 1.0 - t;
    let w = [s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t];
    [0, 1].map(|i| (0..4).map(|k| w[k] * piece[k][i]).sum())
}

/// The Bezier pieces of a flat spline's pole chain.
pub fn spline_pieces(poles: &[P2]) -> impl Iterator<Item = [P2; 4]> + '_ {
    (0..poles.len().saturating_sub(3))
        .step_by(3)
        .map(|i| [poles[i], poles[i + 1], poles[i + 2], poles[i + 3]])
}

/// A flat spline as a polyline: its fit points, and more between them where the
/// curve leaves the straight line.
pub fn spline_points(poles: &[P2]) -> Vec<P2> {
    let mut out: Vec<P2> = poles.first().copied().into_iter().collect();
    for piece in spline_pieces(poles) {
        // The second differences bound how far the piece leaves its chords.
        let bend = [0, 1]
            .map(|k| {
                let d = |i: usize| piece[k][i] - 2.0 * piece[k + 1][i] + piece[k + 2][i];
                d(0).hypot(d(1))
            })
            .into_iter()
            .fold(0.0, f64::max);
        let steps = (0.75 * bend / SPLINE_CHORD_TOL)
            .sqrt()
            .ceil()
            .clamp(1.0, 64.0) as usize;
        for i in 1..steps {
            out.push(bezier_at(&piece, i as f64 / steps as f64));
        }
        out.push(piece[3]);
    }
    out
}

/// A closed flat loop: the curves in order, head to tail.
pub type FlatLoop = Vec<FlatCurve>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BendLineKind {
    ZoneStart,
    ZoneEnd,
    Centre,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FlatBendLine {
    pub bend: u32,
    pub kind: BendLineKind,
    pub a: P2,
    pub b: P2,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FlatForm {
    pub form: u32,
    pub footprint: FlatLoop,
    pub centre: P2,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BendTableRow {
    pub bend: u32,
    pub angle_deg: f64,
    pub inner_radius: f64,
    pub direction: BendDirection,
    pub k: f64,
    pub ba: f64,
    /// Null at 180 deg and above: no virtual sharp exists there.
    pub bend_deduction: Option<f64>,
    pub outer_setback: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Panel {
    pub id: Option<String>,
    pub a_faces: Vec<u32>,
    pub b_faces: Vec<u32>,
    pub origin: P3,
    pub normal: P3,
    /// The panel's own loops, in the flat plane.
    pub loops: Vec<FlatLoop>,
    pub to_flat: Rigid3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bend {
    pub id: Option<String>,
    pub kind: BendKind,
    pub from: Node,
    pub to: Node,
    pub axis: Line3,
    pub inner_radius: f64,
    pub bend_angle: f64,
    pub direction: BendDirection,
    pub k: f64,
    pub allowance: f64,
    pub inner_faces: Vec<u32>,
    pub outer_faces: Vec<u32>,
    /// The two zone lines (near tangent, far tangent) in the flat.
    pub zone: [Line2; 2],
    pub centre: Line2,
    pub reliefs: [Relief; 2],
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rip {
    pub id: String,
    /// The cut's surviving wall faces, the rip's identity after the target edge
    /// is gone (the seed names it the same way).
    pub wall_faces: Vec<u32>,
    pub edges: Vec<u32>,
    pub gap: f64,
    pub owner: Node,
    pub corner: Relief,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Form {
    pub id: Option<String>,
    pub kind: FormKind,
    pub panel: u32,
    pub faces: Vec<u32>,
    pub footprint: FlatLoop,
    pub centre: P2,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FlatPattern {
    pub outer: FlatLoop,
    pub holes: Vec<FlatLoop>,
    pub bend_lines: Vec<FlatBendLine>,
    pub forms: Vec<FlatForm>,
    pub bend_table: Vec<BendTableRow>,
    pub fixed_frame: Rigid3,
    pub area: f64,
    pub bbox: [P2; 2],
    pub min_web: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetModel {
    pub thickness: f64,
    pub k_factor: f64,
    pub default_radius: f64,
    pub fixed_panel: u32,
    pub panels: Vec<Panel>,
    pub bends: Vec<Bend>,
    pub rips: Vec<Rip>,
    pub forms: Vec<Form>,
    pub tolerance: f64,
}

/// One emitted model, flat pattern and the notes that explain what was worked
/// around.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetOutcome {
    pub model: SheetModel,
    pub flat: FlatPattern,
    pub notes: Vec<SheetNote>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FaceRole {
    ASkin,
    BSkin,
    Side,
    HoleWall,
    Form,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeRole {
    OutlineA,
    OutlineB,
    Tangent,
    Thickness,
    HoleA,
    HoleB,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FaceRoleRow {
    pub face: u32,
    pub role: FaceRole,
    pub panel: Option<u32>,
    pub bend: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EdgeRoleRow {
    pub edge: u32,
    pub role: EdgeRole,
    pub panel: Option<u32>,
    pub bend: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RoleTables {
    pub face_roles: Vec<FaceRoleRow>,
    pub edge_roles: Vec<EdgeRoleRow>,
}
