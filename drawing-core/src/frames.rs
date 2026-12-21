//! View frames: the orthonormal basis a view looks through.
//!
//! A frame is `(n, x, y)`: `n` points toward the viewer (`-dir` of the HLR
//! run), `x` is sheet right and `y` is sheet up, with `y = n x x`. A projected
//! view's frame follows from where its viewer stands relative to the parent, so
//! the same image appears in first and third angle; only its placement differs.

use crate::doc::features::{NamedView, ProjectedSide, Side};
use crate::projection::Frame as RequestFrame;

pub type Vec3 = [f64; 3];

/// The orthonormal basis of one view, in model space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ViewFrame {
    /// Toward the viewer.
    pub n: Vec3,
    /// Sheet right.
    pub x: Vec3,
    /// Sheet up.
    pub y: Vec3,
}

impl ViewFrame {
    /// A frame with the named orientation. Front, Top and Right are the sketch
    /// plane frames the MCP world-frame sentence states. An opposite keeps one
    /// axis and flips the other two, a half turn about the kept axis: Back keeps
    /// Front's y, Left keeps Right's y, and Bottom keeps Top's x.
    pub fn named(named: NamedView) -> ViewFrame {
        match named {
            NamedView::Front => from_axes([0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
            NamedView::Back => from_axes([0.0, 0.0, -1.0], [-1.0, 0.0, 0.0]),
            NamedView::Top => from_axes([0.0, 1.0, 0.0], [1.0, 0.0, 0.0]),
            NamedView::Bottom => from_axes([0.0, -1.0, 0.0], [1.0, 0.0, 0.0]),
            NamedView::Right => from_axes([1.0, 0.0, 0.0], [0.0, 0.0, -1.0]),
            NamedView::Left => from_axes([-1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
            NamedView::Iso => iso(),
        }
    }

    /// An explicit direction and up vector in model space. The mutation already
    /// refused a zero or parallel pair; a caller that skipped that refusal gets
    /// `None` rather than a NaN basis.
    pub fn custom(dir: Vec3, up: Vec3) -> Option<ViewFrame> {
        let n = scale(normalized(dir)?, -1.0);
        let y = orthogonal(normalized(up)?, n)?;
        Some(from_axes(n, cross(y, n)))
    }

    /// The frame of a view whose viewer stands on `from` relative to `parent`.
    /// An axis side turns the parent a quarter turn toward that side, so the
    /// pair shares one axis exactly. A diagonal is the parent's isometric from
    /// that cube corner: the viewer sees the parent's corner toward the
    /// quadrant, with the parent's up kept as sheet up.
    pub fn projected(parent: ViewFrame, from: ProjectedSide) -> ViewFrame {
        if let Some(side) = from.axis() {
            return match side {
                Side::Above => ViewFrame {
                    n: parent.y,
                    x: parent.x,
                    y: scale(parent.n, -1.0),
                },
                Side::Below => ViewFrame {
                    n: scale(parent.y, -1.0),
                    x: parent.x,
                    y: parent.n,
                },
                Side::Right => ViewFrame {
                    n: parent.x,
                    x: scale(parent.n, -1.0),
                    y: parent.y,
                },
                Side::Left => ViewFrame {
                    n: scale(parent.x, -1.0),
                    x: parent.n,
                    y: parent.y,
                },
            };
        }
        let [vx, vy] = from.sheet_vector();
        let sx = if vx < 0.0 { -1.0 } else { 1.0 };
        let sy = if vy < 0.0 { -1.0 } else { 1.0 };
        let corner = add(add(parent.n, scale(parent.x, sx)), scale(parent.y, sy));
        // Parent.n, x and y are orthonormal, so the corner sum cannot be zero.
        let n = normalized(corner).unwrap_or(parent.n);
        let y = orthogonal(parent.y, n).unwrap_or(parent.y);
        from_axes(n, cross(y, n))
    }

    /// The frame the OCC Worker runs HLR in: the origin is the world origin and
    /// the rays travel along `-n`.
    pub fn request_frame(self) -> RequestFrame {
        RequestFrame {
            origin: [0.0, 0.0, 0.0],
            dir: scale(self.n, -1.0),
            x_dir: self.x,
        }
    }

    /// Whether this is a principal (orthographic) view: its normal is parallel
    /// to one model axis within the face-on tolerance. The model frame is the
    /// one the projection's 3D rows are in, so its axes are the unit vectors.
    /// A principal view measures in its plane and ignores depth; every other
    /// view is axonometric and measures true 3D.
    pub fn is_principal(self) -> bool {
        [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
            .into_iter()
            .any(|axis| crate::annotate::anchor::face_on(axis, self.n))
    }

    /// Whether the basis is right handed and orthonormal within `tolerance`.
    pub fn is_orthonormal(self, tolerance: f64) -> bool {
        let unit = |v: Vec3| (dot(v, v) - 1.0).abs() <= tolerance;
        unit(self.n)
            && unit(self.x)
            && unit(self.y)
            && dot(self.n, self.x).abs() <= tolerance
            && dot(self.n, self.y).abs() <= tolerance
            && dot(self.x, self.y).abs() <= tolerance
            && distance(cross(self.n, self.x), self.y) <= tolerance
    }
}

/// Build a frame from `n` and `x`, deriving `y = n x x`.
fn from_axes(n: Vec3, x: Vec3) -> ViewFrame {
    ViewFrame {
        n,
        x,
        y: cross(n, x),
    }
}

/// A standard isometric view: the world up direction kept as sheet up.
fn iso() -> ViewFrame {
    let n = scale([1.0, 1.0, 1.0], 1.0 / 3.0_f64.sqrt());
    let y = orthogonal([0.0, 1.0, 0.0], n).unwrap_or([0.0, 1.0, 0.0]);
    from_axes(n, cross(y, n))
}

/// Make `vector` orthogonal to `axis` and unit length, or `None` when it is
/// already parallel to the axis and would leave no up direction.
fn orthogonal(vector: Vec3, axis: Vec3) -> Option<Vec3> {
    let projection = scale(axis, dot(vector, axis));
    normalized(subtract(vector, projection))
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn subtract(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(a: Vec3, factor: f64) -> Vec3 {
    [a[0] * factor, a[1] * factor, a[2] * factor]
}

fn normalized(vector: Vec3) -> Option<Vec3> {
    let length = dot(vector, vector).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some(scale(vector, 1.0 / length))
    }
}

fn distance(a: Vec3, b: Vec3) -> f64 {
    dot(subtract(a, b), subtract(a, b)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [NamedView; 7] = [
        NamedView::Front,
        NamedView::Back,
        NamedView::Top,
        NamedView::Bottom,
        NamedView::Left,
        NamedView::Right,
        NamedView::Iso,
    ];

    const DIAGONALS: [ProjectedSide; 4] = [
        ProjectedSide::AboveLeft,
        ProjectedSide::AboveRight,
        ProjectedSide::BelowLeft,
        ProjectedSide::BelowRight,
    ];

    const ALL_PROJECTED: [ProjectedSide; 8] = [
        ProjectedSide::Left,
        ProjectedSide::Right,
        ProjectedSide::Above,
        ProjectedSide::Below,
        ProjectedSide::AboveLeft,
        ProjectedSide::AboveRight,
        ProjectedSide::BelowLeft,
        ProjectedSide::BelowRight,
    ];

    fn assert_close(a: Vec3, b: Vec3, tolerance: f64) {
        assert!(
            distance(a, b) <= tolerance,
            "expected {b:?}, got {a:?} (tolerance {tolerance})"
        );
    }

    fn fixture_frame(view: &str) -> crate::projection::Frame {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join(format!("box-{view}.dvp"));
        let bytes =
            std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
        crate::projection::decode(&bytes)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()))
            .frame
    }

    fn negate(vector: Vec3) -> Vec3 {
        [-vector[0], -vector[1], -vector[2]]
    }

    #[test]
    fn the_named_frames_are_the_mcp_sketch_and_fixture_frames() {
        // Compared exactly: the request frame of Front, Top, Right and Iso must
        // equal the frame stored in the DVP fixture that was projected with the
        // same orientation. Front, Top and Right are the three sketch planes the
        // MCP world-frame sentence states; the fixture is the real-OCC record of
        // them. Back, Bottom and Left are not in the sentence, so they are
        // checked as the half-turn opposites of those three.
        for (named, view) in [
            (NamedView::Front, "front"),
            (NamedView::Top, "top"),
            (NamedView::Right, "right"),
            (NamedView::Iso, "iso"),
        ] {
            assert_eq!(
                ViewFrame::named(named).request_frame(),
                fixture_frame(view),
                "{named:?}: the named request frame and the fixture frame differ"
            );
        }

        let front = ViewFrame::named(NamedView::Front);
        let back = ViewFrame::named(NamedView::Back);
        assert_eq!(back.n, negate(front.n), "Back: n is negated");
        assert_eq!(back.x, negate(front.x), "Back: x is negated");
        assert_eq!(back.y, front.y, "Back: y is kept");

        let top = ViewFrame::named(NamedView::Top);
        let bottom = ViewFrame::named(NamedView::Bottom);
        assert_eq!(bottom.n, negate(top.n), "Bottom: n is negated");
        assert_eq!(bottom.x, top.x, "Bottom: x is kept");
        assert_eq!(bottom.y, negate(top.y), "Bottom: y is negated");

        let right = ViewFrame::named(NamedView::Right);
        let left = ViewFrame::named(NamedView::Left);
        assert_eq!(left.n, negate(right.n), "Left: n is negated");
        assert_eq!(left.x, negate(right.x), "Left: x is negated");
        assert_eq!(left.y, right.y, "Left: y is kept");

        // Iso is its own rule, not an opposite: n points along (1, 1, 1), sheet
        // up is world +Y made orthogonal to n, and sheet right is y x n.
        let iso = ViewFrame::named(NamedView::Iso);
        let n = [1.0, 1.0, 1.0].map(|value| value / 3.0_f64.sqrt());
        assert_close(iso.n, n, 1e-12);
        assert_close(
            iso.y,
            [-1.0, 2.0, -1.0].map(|value| value / 6.0_f64.sqrt()),
            1e-12,
        );
        assert_close(
            iso.x,
            [1.0, 0.0, -1.0].map(|value| value / 2.0_f64.sqrt()),
            1e-12,
        );
    }

    #[test]
    fn every_frame_is_right_handed_and_orthonormal() {
        for named in ALL {
            assert!(ViewFrame::named(named).is_orthonormal(1e-12), "{named:?}");
        }
        let custom = ViewFrame::custom([0.0, 0.0, 1.0], [0.0, 2.0, 0.0]).expect("usable");
        assert!(custom.is_orthonormal(1e-12));
        for from in ALL_PROJECTED {
            let projected = ViewFrame::projected(ViewFrame::named(NamedView::Front), from);
            assert!(projected.is_orthonormal(1e-12), "{from:?}");
        }
    }

    #[test]
    fn named_top_and_right_equal_the_parent_projected_views() {
        let front = ViewFrame::named(NamedView::Front);
        assert_eq!(
            ViewFrame::projected(front, ProjectedSide::Above),
            ViewFrame::named(NamedView::Top)
        );
        assert_eq!(
            ViewFrame::projected(front, ProjectedSide::Below),
            ViewFrame::named(NamedView::Bottom)
        );
        assert_eq!(
            ViewFrame::projected(front, ProjectedSide::Right),
            ViewFrame::named(NamedView::Right)
        );
        assert_eq!(
            ViewFrame::projected(front, ProjectedSide::Left),
            ViewFrame::named(NamedView::Left)
        );
    }

    #[test]
    fn a_diagonal_from_front_is_the_named_isometric() {
        let front = ViewFrame::named(NamedView::Front);
        let projected = ViewFrame::projected(front, ProjectedSide::AboveRight);
        let iso = ViewFrame::named(NamedView::Iso);
        assert_close(projected.n, iso.n, 1e-12);
        assert_close(projected.x, iso.x, 1e-12);
        assert_close(projected.y, iso.y, 1e-12);
    }

    #[test]
    fn every_diagonal_of_every_named_parent_is_orthonormal_in_its_quadrant() {
        for named in ALL {
            let parent = ViewFrame::named(named);
            for from in DIAGONALS {
                let frame = ViewFrame::projected(parent, from);
                assert!(frame.is_orthonormal(1e-12), "{named:?} {from:?}");
                let [vx, vy] = from.sheet_vector();
                assert!(dot(frame.n, parent.n) > 0.0, "{named:?} {from:?}");
                assert!(
                    dot(frame.n, parent.x) * vx > 0.0,
                    "{named:?} {from:?}: x sign"
                );
                assert!(
                    dot(frame.n, parent.y) * vy > 0.0,
                    "{named:?} {from:?}: y sign"
                );
            }
        }
    }

    #[test]
    fn projected_side_helpers_name_the_axis_and_quadrant_directions() {
        for side in ALL_PROJECTED {
            let [x, y] = side.sheet_vector();
            assert!((x * x + y * y - 1.0).abs() <= 1e-12, "{side:?}");
            assert_eq!(side.axis().is_none(), DIAGONALS.contains(&side));
        }
        let diagonal = 1.0 / 2.0_f64.sqrt();
        assert!((ProjectedSide::AboveLeft.sheet_vector()[1] - diagonal).abs() <= 1e-12);
        assert!((ProjectedSide::BelowRight.sheet_vector()[0] - diagonal).abs() <= 1e-12);
    }

    #[test]
    fn the_request_frame_looks_along_minus_n() {
        for named in ALL {
            let frame = ViewFrame::named(named);
            let request = frame.request_frame();
            assert_eq!(request.origin, [0.0, 0.0, 0.0]);
            assert_close(request.dir, scale(frame.n, -1.0), 1e-12);
            assert_eq!(request.x_dir, frame.x);
        }
    }

    #[test]
    fn a_custom_frame_uses_up_off_the_direction() {
        let frame = ViewFrame::custom([0.0, 0.0, 1.0], [1.0, 1.0, 0.0]).expect("usable");
        assert_close(frame.n, [0.0, 0.0, -1.0], 1e-12);
        assert_close(frame.y, [1.0, 1.0, 0.0].map(|v| v / 2.0_f64.sqrt()), 1e-12);
        assert!(frame.is_orthonormal(1e-12));
    }

    #[test]
    fn a_zero_or_parallel_custom_pair_is_refused() {
        assert!(ViewFrame::custom([0.0, 0.0, 0.0], [0.0, 1.0, 0.0]).is_none());
        assert!(ViewFrame::custom([0.0, 0.0, 1.0], [0.0, 0.0, 2.0]).is_none());
    }
}
