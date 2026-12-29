//! The cut curves of a section or a local cut as anchors: which curve of a face
//! a stored role names, which one a click names, and their ends and middles.
//!
//! The face is found by its name alone. Only which of that one face's curves is
//! meant is a matter of geometry: they have no names of their own, so a role
//! names one by the side it lies on and, where that is not enough, by its rank
//! from there. A rank is an order and never a nearest match: past the last
//! curve it names nothing.

use std::f64::consts::TAU;

use crate::doc::features::{Anchor, AnchorRole, CutPoint, Extreme, SectionEdgeRole};
use crate::frames::ViewFrame;
use crate::layout::{curve_bbox, ellipse_point, sweep_of, Placement};
use crate::projection::{Curve2d, Projection, RegionLoop};
use crate::render::PickTarget;

use super::anchor::{
    curve_extreme, line_between, midpoint, AnchorAnswer, AnchorClass, AnchorGeometry, AnchorState,
    Circle2,
};
use super::leader::nearest_on_curve;
use super::model::{lift_at, line3_between, Circle3, Depth3, Model3};
use super::tool::POINT_REACH_MM;

/// Curves nearer to level than this, in sheet millimetres, are level: the tie
/// rule of an outline's extreme.
const LEVEL_MM: f64 = 1e-6;

/// Two lines this close, in sheet millimetres, are drawn on one place.
const SAME_PLACE_MM: f64 = 1e-4;

/// One cut curve of a face.
#[derive(Clone, Copy, Debug)]
struct CutPiece<'a> {
    curve: &'a Curve2d,
    /// The face row, which tells the instances of one part apart.
    face: usize,
    /// Its two ends, `CutPoint::Start` first. None for a closed curve.
    ends: Option<[CutEnd; 2]>,
}

#[derive(Clone, Copy, Debug)]
struct CutEnd {
    at: [f64; 2],
    /// Where the border of a local cut or an end of the section stops the
    /// curve, not the part.
    on_border: bool,
}

impl CutPiece<'_> {
    fn trimmed(&self) -> bool {
        self.ends
            .is_some_and(|ends| ends.iter().any(|end| end.on_border))
    }

    /// The points of the part this curve has, with their names.
    fn points(&self) -> Vec<(CutPoint, [f64; 2])> {
        let Some([start, end]) = self.ends else {
            return Vec::new();
        };
        let mut points = Vec::new();
        if !start.on_border {
            points.push((CutPoint::Start, start.at));
        }
        if !end.on_border {
            points.push((CutPoint::End, end.at));
        }
        // The middle of what the border left over is a place of the border too.
        if !self.trimmed() {
            points.push((CutPoint::Mid, curve_middle(self.curve)));
        }
        points
    }

    fn distance(&self, at: [f64; 2]) -> f64 {
        nearest_on_curve(self.curve, at).map_or(f64::INFINITY, |point| distance(point, at))
    }
}

/// Every cut curve of one source face. The cut can leave the face as several
/// rows of one query: a bore cut along its seam keeps a row per wall.
fn cut_pieces<'a>(
    projection: &'a Projection,
    minted: &str,
    instance: Option<&str>,
) -> Vec<CutPiece<'a>> {
    let mut pieces = Vec::new();
    for loop_ in projection.regions.iter().flat_map(|region| &region.loops) {
        for (index, cut) in loop_.curves.iter().enumerate() {
            let Some(face) = cut.face.map(|face| face as usize) else {
                continue;
            };
            let named = projection.faces.get(face).is_some_and(|row| {
                projection.body_matches_instance(row.body, instance)
                    && projection.face_query(row) == Some(minted)
            });
            if named {
                pieces.push(CutPiece {
                    curve: &cut.curve,
                    face,
                    ends: ends_in(loop_, index),
                });
            }
        }
    }
    pieces
}

/// The ends of one curve of a region's loop. The curves next to it say which end
/// lies on the border of a local cut or at an end of the section: a piece of that
/// border has no source face.
fn ends_in(loop_: &RegionLoop, index: usize) -> Option<[CutEnd; 2]> {
    let own = curve_ends(&loop_.curves[index].curve)?;
    let count = loop_.curves.len();
    let before = (index + count - 1) % count;
    let after = (index + 1) % count;
    let mut on_border = [false; 2];
    for next_to in [before, after] {
        let border = &loop_.curves[next_to];
        if next_to == index || border.face.is_some() {
            continue;
        }
        if before == after {
            // One piece of border closes the loop alone, so it meets both ends.
            on_border = [true; 2];
        } else if let Some(met) = curve_ends(&border.curve) {
            let gap = |end: [f64; 2]| distance(end, met[0]).min(distance(end, met[1]));
            on_border[usize::from(gap(own[1]) < gap(own[0]))] = true;
        }
    }
    let end = |at: usize| CutEnd {
        at: own[at],
        on_border: on_border[at],
    };
    Some([end(0), end(1)])
}

/// A curve's two ends as [`CutPoint`] names them, or None when it is closed.
///
/// Some direction has to part left from right, and an edge that lies square to
/// it could have its ends swapped by rounding. This one is the golden ratio's
/// (3 - sqrt 5) / 2: no other number is as far from every simple fraction, so no
/// slope a part is drawn with lies square to it. An upright edge is far from it
/// too, so a wall may lean a little either way and keep its lower end first.
fn curve_ends(curve: &Curve2d) -> Option<[[f64; 2]; 2]> {
    const STEEP: f64 = 0.381_966_011_250_105;
    let [a, b] = match curve {
        Curve2d::Line { p0, p1 } => [*p0, *p1],
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let sweep = open_sweep(*angle_start, *angle_end)?;
            [*angle_start, angle_start + sweep]
                .map(|angle| ellipse_point(*center, *radius, *radius, 0.0, angle))
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let sweep = open_sweep(*t0, *t1)?;
            [*t0, t0 + sweep].map(|t| ellipse_point(*center, *a, *b, *rotation, t))
        }
        Curve2d::Polyline { points } => {
            let [first, last] = [*points.first()?, *points.last()?];
            if distance(first, last) <= 1e-9 {
                return None;
            }
            [first, last]
        }
    };
    let ahead = (b[0] - a[0]) + STEEP * (b[1] - a[1]);
    Some(if ahead >= 0.0 { [a, b] } else { [b, a] })
}

fn open_sweep(start: f64, end: f64) -> Option<f64> {
    Some(sweep_of(start, end)).filter(|sweep| *sweep < TAU - 1e-9)
}

/// The point halfway along an open curve.
fn curve_middle(curve: &Curve2d) -> [f64; 2] {
    match curve {
        Curve2d::Line { p0, p1 } => midpoint(*p0, *p1),
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let angle = angle_start + sweep_of(*angle_start, *angle_end) * 0.5;
            ellipse_point(*center, *radius, *radius, 0.0, angle)
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => ellipse_point(*center, *a, *b, *rotation, t0 + sweep_of(*t0, *t1) * 0.5),
        Curve2d::Polyline { points } => {
            let length = |pair: &[[f64; 2]]| distance(pair[0], pair[1]);
            let mut left = points.windows(2).map(length).sum::<f64>() * 0.5;
            for pair in points.windows(2) {
                let run = length(pair);
                if run > 0.0 && left <= run {
                    let t = left / run;
                    return [0, 1].map(|axis| pair[0][axis] + (pair[1][axis] - pair[0][axis]) * t);
                }
                left -= run;
            }
            points.first().copied().unwrap_or([0.0, 0.0])
        }
    }
}

// ─── which curve of the face ───

/// Where each curve lies counted from one side, then from the left, right,
/// bottom or top where they are level there, then from the sides opposite.
/// Curves level on a side share their place, so rounding never orders them.
fn places(pieces: &[CutPiece<'_>], side: Extreme, scale: f64) -> Vec<[usize; 4]> {
    let (beside, opposite) = match side {
        Extreme::XMin => (Extreme::YMin, Extreme::XMax),
        Extreme::XMax => (Extreme::YMax, Extreme::XMin),
        Extreme::YMin => (Extreme::XMin, Extreme::YMax),
        Extreme::YMax => (Extreme::XMax, Extreme::YMin),
    };
    let across = match beside {
        Extreme::XMin => Extreme::XMax,
        Extreme::XMax => Extreme::XMin,
        Extreme::YMin => Extreme::YMax,
        Extreme::YMax => Extreme::YMin,
    };
    let mut places = vec![[0; 4]; pieces.len()];
    for (slot, side) in [side, beside, opposite, across].into_iter().enumerate() {
        let inward: Vec<f64> = pieces
            .iter()
            .map(|piece| {
                let bbox = curve_bbox(piece.curve);
                let reach = if side.sign() < 0.0 {
                    bbox.min
                } else {
                    bbox.max
                };
                -side.sign() * reach[side.axis()]
            })
            .collect();
        let mut order: Vec<usize> = (0..pieces.len()).collect();
        order.sort_by(|a, b| inward[*a].total_cmp(&inward[*b]));
        let mut place = 0;
        for (at, index) in order.iter().enumerate() {
            if at > 0 && (inward[*index] - inward[order[at - 1]]) * scale > LEVEL_MM {
                place += 1;
            }
            places[*index][slot] = place;
        }
    }
    places
}

/// Why a role names no curve.
enum Unnamed {
    Ambiguous,
    Gone(&'static str),
}

/// The curve a stored role names.
fn named(pieces: &[CutPiece<'_>], role: &SectionEdgeRole, scale: f64) -> Result<usize, Unnamed> {
    let Some(side) = role.extreme else {
        return match (role.rank, pieces.len()) {
            (Some(_), _) => Err(Unnamed::Gone("its rank does not say from which side")),
            (None, 1) => Ok(0),
            (None, _) => Err(Unnamed::Ambiguous),
        };
    };
    let places = places(pieces, side, scale);
    let Some(rank) = role.rank else {
        let mut outermost = (0..pieces.len()).filter(|index| places[*index][0] == 0);
        return match (outermost.next(), outermost.next()) {
            (Some(only), None) => Ok(only),
            _ => Err(Unnamed::Ambiguous),
        };
    };
    let mut order: Vec<usize> = (0..pieces.len()).collect();
    order.sort_by_key(|index| places[*index]);
    let Some(chosen) = order.get(rank as usize).copied() else {
        return Err(Unnamed::Gone("its face is cut into fewer pieces now"));
    };
    if places
        .iter()
        .filter(|place| **place == places[chosen])
        .count()
        > 1
    {
        return Err(Unnamed::Ambiguous);
    }
    Ok(chosen)
}

/// The name of one of a face's curves: none for the only one, the side it lies
/// outermost on, else its rank from the side it is nearest to and not level
/// with another curve on.
fn name_of(pieces: &[CutPiece<'_>], clicked: usize, scale: f64) -> SectionEdgeRole {
    if pieces.len() == 1 {
        return SectionEdgeRole::default();
    }
    let size = curve_bbox(pieces[clicked].curve).size();
    let mut sides = [Extreme::YMin, Extreme::YMax, Extreme::XMin, Extreme::XMax];
    // A side the edge faces squarely is the one that keeps naming it.
    if size[0] < size[1] {
        sides.rotate_left(2);
    }
    let from = |side: Extreme| {
        let places = places(pieces, side, scale);
        let own = places[clicked];
        let level = places.iter().filter(|place| place[0] == own[0]).count() > 1;
        let rank = places.iter().filter(|place| **place < own).count() as u32;
        (level, rank, side)
    };
    let (level, rank, side) = sides
        .into_iter()
        .map(from)
        .min_by_key(|(level, rank, _)| (*level, *rank))
        .expect("four sides");
    SectionEdgeRole {
        extreme: Some(side),
        rank: (level || rank > 0).then_some(rank),
        at: None,
    }
}

// ─── the anchor ───

/// Resolve a section edge role on the face `minted` names. An assembly section
/// also names the instance it means.
pub(crate) fn section_edge(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    role: &SectionEdgeRole,
    scale: f64,
    instance: Option<&str>,
) -> AnchorAnswer {
    if !projection.faces.iter().any(|row| {
        projection.body_matches_instance(row.body, instance)
            && projection.face_query(row) == Some(minted)
    }) {
        return AnchorAnswer::unresolved("its face is not in this view");
    }
    let pieces = cut_pieces(projection, minted, instance);
    if pieces.is_empty() {
        return AnchorAnswer::unresolved("its face is not cut in this section");
    }
    let piece = match named(&pieces, role, scale) {
        Ok(index) => &pieces[index],
        Err(Unnamed::Ambiguous) => return AnchorAnswer::failed(AnchorState::Ambiguous),
        Err(Unnamed::Gone(why)) => return AnchorAnswer::unresolved(why),
    };
    let point = match role.at {
        None => whole_point(piece.curve, role.extreme),
        Some(CutPoint::Center) => match piece.curve {
            Curve2d::Arc { center, .. } => *center,
            _ => return AnchorAnswer::unresolved("its cut edge is no longer round"),
        },
        Some(at) => match piece.points().iter().find(|(name, _)| *name == at) {
            Some((_, point)) => *point,
            None if piece.ends.is_none() => {
                return AnchorAnswer::unresolved("its cut edge is closed and has no ends")
            }
            None => return AnchorAnswer::unresolved("the cut now stops short of that point"),
        },
    };
    AnchorAnswer::resolved(piece_geometry(projection, frame, piece, point))
}

/// The point a whole cut curve stands on when the role does not say: the one on
/// the side that names it, or its middle or centre.
fn whole_point(curve: &Curve2d, extreme: Option<Extreme>) -> [f64; 2] {
    match (curve, extreme) {
        (_, Some(extreme)) => curve_extreme(curve, extreme),
        (Curve2d::Line { p0, p1 }, None) => midpoint(*p0, *p1),
        (Curve2d::Arc { center, .. } | Curve2d::Ellipse { center, .. }, None) => *center,
        (Curve2d::Polyline { points }, None) => points.first().copied().unwrap_or([0.0, 0.0]),
    }
}

fn piece_geometry(
    projection: &Projection,
    frame: ViewFrame,
    piece: &CutPiece<'_>,
    point: [f64; 2],
) -> AnchorGeometry {
    let span = match piece.curve {
        Curve2d::Line { .. } => piece.ends.map(|ends| ends.map(|end| end.at)),
        _ => None,
    };
    let line = span.and_then(|[start, end]| line_between(start, end));
    let (circle, arc_span, class) = match piece.curve {
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let circle = Circle2 {
                centre: *center,
                radius: *radius,
            };
            match open_sweep(*angle_start, *angle_end) {
                Some(sweep) => (
                    Some(circle),
                    Some((*angle_start, angle_start + sweep)),
                    AnchorClass::Arc,
                ),
                None => (Some(circle), None, AnchorClass::Circle),
            }
        }
        _ => (None, None, AnchorClass::SectionEdge),
    };
    // A cut curve lies in the cut plane, which faces this view square on. Its
    // depth is that plane's, known to the section request and not to the
    // projection, so the value step places it (`Model3::place_at_depth`).
    let lift = |p: [f64; 2]| lift_at(frame, p, 0.0);
    let span3 = span.map(|ends| ends.map(lift));
    AnchorGeometry {
        point,
        line,
        circle,
        arc_span,
        span,
        axis: None,
        body: projection.faces[piece.face].body,
        face: Some(piece.face),
        class,
        thread: None,
        model: Model3 {
            point: lift(point),
            line: line.and(span3).and_then(|[p0, p1]| line3_between(p0, p1)),
            // What the border of a local cut or an end of the section left of
            // an edge is drawn with two ends, but its length is no size of the
            // part.
            span: span3.filter(|_| !piece.trimmed()),
            circle: circle.map(|circle| Circle3 {
                centre: lift(circle.centre),
                radius: circle.radius,
                axis: frame.n,
            }),
            depth: Depth3::OnCutPlane,
        },
    }
}

// ─── the click ───

type Clicked = (Anchor, Option<AnchorGeometry>);

/// The cut edge of a face nearest to a click, or the end or middle of it within
/// reach. A round has a size instead and stands on its centre, like a round edge.
pub(super) fn clicked(
    placement: &Placement,
    projection: &Projection,
    face: &str,
    instance: Option<&str>,
    click: [f64; 2],
) -> Option<Clicked> {
    let pieces = cut_pieces(projection, face, instance);
    let at = placement.sheet_to_model(click);
    let nearest = (0..pieces.len())
        .min_by(|a, b| pieces[*a].distance(at).total_cmp(&pieces[*b].distance(at)))?;
    let piece = &pieces[nearest];
    let point = if matches!(piece.curve, Curve2d::Arc { .. }) {
        Some(CutPoint::Center)
    } else {
        piece
            .points()
            .into_iter()
            .map(|(name, point)| (name, distance(point, at) * placement.scale))
            .filter(|(_, away)| *away <= POINT_REACH_MM)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(name, _)| name)
    };
    let role = SectionEdgeRole {
        at: point,
        ..name_of(&pieces, nearest, placement.scale)
    };
    let geometry = section_edge(
        projection,
        placement.frame,
        face,
        &role,
        placement.scale,
        instance,
    )
    .geometry;
    Some((
        Anchor {
            r#ref: face.to_string(),
            role: AnchorRole::SectionEdge(role),
            instance: instance.map(str::to_string),
        },
        geometry,
    ))
}

/// The straight cut edge a click on a line of the part means, when that line
/// runs behind it on the same place. A straight wall draws its far edge exactly
/// over its cut edge, and the far edge can be longer: it goes on where the cut
/// one ends.
///
/// An end or middle within reach goes before a whole line, and the nearer of two
/// goes first, whichever line it is on. The cut edge, which is in front, has the
/// rest: two points equally near, and its length against that of the line. Where
/// both name one place, or have the same ends, the line keeps its anchor, which
/// no change of the cut can take away.
pub(super) fn in_front_of(
    pick: &PickTarget,
    behind: &Clicked,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<Clicked> {
    if !matches!(pick, PickTarget::Edge { .. } | PickTarget::Outline { .. }) {
        return None;
    }
    let (behind_anchor, behind) = (&behind.0, behind.1.as_ref()?);
    let line = behind.line?;
    let close = SAME_PLACE_MM / placement.scale;
    let on_line = |p: [f64; 2]| {
        let off = [p[0] - line.point[0], p[1] - line.point[1]];
        (off[0] * line.dir[1] - off[1] * line.dir[0]).abs() <= close
    };
    let at = placement.sheet_to_model(click);
    let off = [at[0] - line.point[0], at[1] - line.point[1]];
    let along = off[0] * line.dir[0] + off[1] * line.dir[1];
    let foot = [0, 1].map(|axis| line.point[axis] + line.dir[axis] * along);
    let (face, away) = projection
        .regions
        .iter()
        .flat_map(|region| &region.loops)
        .flat_map(|loop_| &loop_.curves)
        .filter_map(|cut| {
            let row = projection.faces.get(cut.face? as usize)?;
            let Curve2d::Line { p0, p1 } = cut.curve else {
                return None;
            };
            let along = row.body == behind.body && on_line(p0) && on_line(p1);
            let nearest = nearest_on_curve(&cut.curve, foot).filter(|_| along)?;
            Some((row, distance(nearest, foot)))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))?;
    let front = clicked(
        placement,
        projection,
        projection.face_query(face)?,
        projection
            .bodies
            .get(face.body as usize)
            .and_then(|body| projection.body_instance_path(body)),
        click,
    )?;
    let geometry = front.1.as_ref()?;
    let same = |a: [f64; 2], b: [f64; 2]| distance(a, b) <= close;
    let points = [&behind_anchor.role, &front.0.role].map(AnchorRole::names_point);
    let wins = match points {
        [true, true] => {
            !same(geometry.point, behind.point)
                && distance(geometry.point, at) <= distance(behind.point, at) + close
        }
        [true, false] => false,
        [false, true] => true,
        [false, false] => {
            // One the cut stops short has no length to answer with.
            let has_length = geometry.model.span.is_some();
            let same_ends = behind
                .span
                .zip(geometry.span)
                .is_some_and(|([a, b], [c, d])| {
                    (same(a, c) && same(b, d)) || (same(a, d) && same(b, c))
                });
            away <= close && has_length && !same_ends
        }
    };
    wins.then_some(front)
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}
