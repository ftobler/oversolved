use super::super::profile_loops::Vec2;
use super::super::{TOL_TOPOLOGY_EPS as EPS, TOL_TOPOLOGY_SPLIT as SPLIT_EPS};
use super::{angle_in_arc, InputEntity, TopoEntity};

// ─── Intersection primitives ───

// The closed forms live in `geom-core`, shared with the trim cut query.
pub(super) use super::super::curve_intersect::closed_form::cc;
use super::super::curve_intersect::closed_form::{lc, ll};

pub(super) fn collinear_overlap(ea: &TopoEntity, eb: &TopoEntity) -> Vec<(f64, f64, Vec2)> {
    let (
        TopoEntity::Line {
            start: p1, end: p2, ..
        },
        TopoEntity::Line {
            start: q1, end: q2, ..
        },
    ) = (ea, eb)
    else {
        return vec![];
    };
    let (p1, p2, q1, q2) = (*p1, *p2, *q1, *q2);

    let dx1 = p2[0] - p1[0];
    let dy1 = p2[1] - p1[1];
    let dx2 = q2[0] - q1[0];
    let dy2 = q2[1] - q1[1];

    if (dx1 * dy2 - dy1 * dx2).abs() > EPS {
        return vec![];
    }
    let pos_cross = dx1 * (q1[1] - p1[1]) - dy1 * (q1[0] - p1[0]);
    if pos_cross.abs() > EPS {
        return vec![];
    }
    let len1sq = dx1 * dx1 + dy1 * dy1;
    if len1sq < EPS {
        return vec![];
    }
    let proj_a = |pt: Vec2| ((pt[0] - p1[0]) * dx1 + (pt[1] - p1[1]) * dy1) / len1sq;
    let len2sq = dx2 * dx2 + dy2 * dy2;
    if len2sq < EPS {
        return vec![];
    }
    let proj_b = |pt: Vec2| ((pt[0] - q1[0]) * dx2 + (pt[1] - q1[1]) * dy2) / len2sq;

    let mut tb0 = proj_a(q1);
    let mut tb1 = proj_a(q2);
    if tb0 > tb1 {
        std::mem::swap(&mut tb0, &mut tb1);
    }
    let lo = tb0.max(0.0);
    let hi = tb1.min(1.0);
    if hi - lo < SPLIT_EPS {
        return vec![];
    }

    let mut result = Vec::new();
    for pt in [q1, q2] {
        let t_a = proj_a(pt);
        if t_a > SPLIT_EPS && t_a < 1.0 - SPLIT_EPS {
            result.push((t_a, proj_b(pt), pt));
        }
    }
    for pt in [p1, p2] {
        let tb = proj_b(pt);
        if tb > SPLIT_EPS && tb < 1.0 - SPLIT_EPS {
            result.push((proj_a(pt), tb, pt));
        }
    }
    result
}

/// Pairwise intersection dispatch (line/circle/arc only), mirroring `intersect`.
/// The kind is the variant, so an entity that reaches here is complete and the
/// old "missing geometry yields no crossing" guards are gone with the `Option`s
/// they protected.
pub(super) fn intersect(ea: &TopoEntity, eb: &TopoEntity) -> Vec<(f64, f64, Vec2)> {
    match (ea, eb) {
        (
            TopoEntity::Line {
                start: ap0,
                end: ap1,
                ..
            },
            TopoEntity::Line {
                start: bp0,
                end: bp1,
                ..
            },
        ) => ll(*ap0, *ap1, *bp0, *bp1).into_iter().collect(),
        (
            TopoEntity::Line {
                start: p0, end: p1, ..
            },
            TopoEntity::Circle {
                center: c,
                radius: r,
                ..
            },
        ) => lc(*p0, *p1, c[0], c[1], *r),
        (
            TopoEntity::Circle {
                center: c,
                radius: r,
                ..
            },
            TopoEntity::Line {
                start: p0, end: p1, ..
            },
        ) => lc(*p0, *p1, c[0], c[1], *r)
            .into_iter()
            .map(|(t, ang, pt)| (ang, t, pt))
            .collect(),
        (
            TopoEntity::Line {
                start: p0, end: p1, ..
            },
            TopoEntity::Arc {
                center: c,
                radius: r,
                angle_start,
                angle_end,
                ..
            },
        ) => lc(*p0, *p1, c[0], c[1], *r)
            .into_iter()
            .filter(|(_, ang, _)| angle_in_arc(*ang, *r, *angle_start, *angle_end))
            .collect(),
        (
            TopoEntity::Arc {
                center: c,
                radius: r,
                angle_start,
                angle_end,
                ..
            },
            TopoEntity::Line {
                start: p0, end: p1, ..
            },
        ) => lc(*p0, *p1, c[0], c[1], *r)
            .into_iter()
            .filter(|(_, ang, _)| angle_in_arc(*ang, *r, *angle_start, *angle_end))
            .map(|(t, ang, pt)| (ang, t, pt))
            .collect(),
        (
            TopoEntity::Circle {
                center: ac,
                radius: ar,
                ..
            },
            TopoEntity::Circle {
                center: bc,
                radius: br,
                ..
            },
        ) => cc(ac[0], ac[1], *ar, bc[0], bc[1], *br),
        (
            TopoEntity::Circle {
                center: ac,
                radius: ar,
                ..
            },
            TopoEntity::Arc {
                center: bc,
                radius: br,
                angle_start,
                angle_end,
                ..
            },
        ) => cc(ac[0], ac[1], *ar, bc[0], bc[1], *br)
            .into_iter()
            .filter(|(_, a2, _)| angle_in_arc(*a2, *br, *angle_start, *angle_end))
            .collect(),
        (
            TopoEntity::Arc {
                center: ac,
                radius: ar,
                angle_start,
                angle_end,
                ..
            },
            TopoEntity::Circle {
                center: bc,
                radius: br,
                ..
            },
        ) => cc(ac[0], ac[1], *ar, bc[0], bc[1], *br)
            .into_iter()
            .filter(|(a1, _, _)| angle_in_arc(*a1, *ar, *angle_start, *angle_end))
            .collect(),
        (
            TopoEntity::Arc {
                center: ac,
                radius: ar,
                angle_start: aas,
                angle_end: aae,
                ..
            },
            TopoEntity::Arc {
                center: bc,
                radius: br,
                angle_start: bas,
                angle_end: bae,
                ..
            },
        ) => cc(ac[0], ac[1], *ar, bc[0], bc[1], *br)
            .into_iter()
            .filter(|(a1, a2, _)| {
                angle_in_arc(*a1, *ar, *aas, *aae) && angle_in_arc(*a2, *br, *bas, *bae)
            })
            .collect(),
        _ => vec![],
    }
}

// ─── Classification ───

#[derive(Default)]
pub(super) struct Classified {
    pub(super) lines: Vec<(String, TopoEntity)>,
    pub(super) circles: Vec<(String, TopoEntity)>,
    pub(super) arcs: Vec<(String, TopoEntity)>,
    pub(super) splines: Vec<(String, TopoEntity)>,
    pub(super) fit_splines: Vec<(String, TopoEntity)>,
    pub(super) ellipses: Vec<(String, TopoEntity)>,
}

impl Classified {
    /// Split the buckets into the real geometry, which builds vertices, edges
    /// and faces exactly as it did before construction entities were let in,
    /// and the construction geometry, which only ever contributes crossings.
    /// `partition` keeps input order within each half, so the real half is
    /// byte-for-byte the list `classify` used to return.
    pub(super) fn split_construction(self) -> (Classified, Classified) {
        let part = |bucket: Vec<(String, TopoEntity)>| {
            bucket
                .into_iter()
                .partition::<Vec<_>, _>(|(_, e)| !e.construction())
        };
        let (r_lines, c_lines) = part(self.lines);
        let (r_circles, c_circles) = part(self.circles);
        let (r_arcs, c_arcs) = part(self.arcs);
        let (r_splines, c_splines) = part(self.splines);
        let (r_fit_splines, c_fit_splines) = part(self.fit_splines);
        let (r_ellipses, c_ellipses) = part(self.ellipses);
        (
            Classified {
                lines: r_lines,
                circles: r_circles,
                arcs: r_arcs,
                splines: r_splines,
                fit_splines: r_fit_splines,
                ellipses: r_ellipses,
            },
            Classified {
                lines: c_lines,
                circles: c_circles,
                arcs: c_arcs,
                splines: c_splines,
                fit_splines: c_fit_splines,
                ellipses: c_ellipses,
            },
        )
    }

    pub(super) fn is_empty(&self) -> bool {
        self.lines.is_empty()
            && self.circles.is_empty()
            && self.arcs.is_empty()
            && self.splines.is_empty()
            && self.fit_splines.is_empty()
            && self.ellipses.is_empty()
    }
}

/// Complete the raw records and sort them into the buckets the passes consume.
/// Classification and the completeness gate now live in `TryFrom<InputEntity>`,
/// so this only routes each complete entity to its bucket by variant. A partial
/// record is dropped at the boundary, never demoted to a neighbouring kind.
pub(super) fn classify(geometry: &[(String, InputEntity)]) -> Classified {
    let mut c = Classified::default();
    for (eid, ent) in geometry {
        let Ok(entity) = TopoEntity::try_from(ent.clone()) else {
            continue;
        };
        match &entity {
            TopoEntity::Spline { .. } => c.splines.push((eid.clone(), entity)),
            TopoEntity::FitSpline { .. } => c.fit_splines.push((eid.clone(), entity)),
            TopoEntity::Ellipse { .. } => c.ellipses.push((eid.clone(), entity)),
            TopoEntity::Arc { .. } => c.arcs.push((eid.clone(), entity)),
            TopoEntity::Line { .. } => c.lines.push((eid.clone(), entity)),
            TopoEntity::Circle { .. } => c.circles.push((eid.clone(), entity)),
        }
    }
    c
}
