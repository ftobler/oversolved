//! Deriving the render model: placement, styled primitives, picks and groups.
//!
//! Nothing derived is stored in the document (architecture R2). One model feeds
//! the canvas groups and the SVG export (R6). The engine that owns the document
//! holds a [`Deriver`] and calls [`Deriver::update`] lazily from its derive,
//! render, export and pick-info methods, not on every document version change;
//! per-view geometry and annotation groups are reused when their inputs and
//! projection bytes did not move.

pub(crate) mod derive;
mod detail;
mod note;

pub use derive::{CentreMarkReport, DimensionReport};
pub use export_2d::pdf::PdfExport;
pub use export_2d::svg::Mode as SvgMode;

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Arc;

use export_2d::{dxf, pdf, svg, Drawing, Primitive, Unit};
use serde::Serialize;
use serde_json::Value;

use crate::annotate::GrabShapes;
use crate::doc::features::{
    DrawingFeature, Extreme, LeaderStyles, ProjectionAngle, SourceRef, TangentEdges, TextItem,
    ThreadPart,
};
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::last_good::LastGood;
use crate::layout::{plan_views, plan_views_around, Placement};
use crate::local_cut::{self, CutRequest};
use crate::projection::{decode, DecodeError, Frame as DvpFrame, Projection, Vec3};
use crate::resolutions::ResolutionStore;
use crate::section_cut::{self, CutLine, CutParent};
use crate::section_ends::{self, EndsRequest};
use crate::sheet::{self, SheetLayout};
use crate::style;

/// Bumped when the derive output changes meaning without a document change, so
/// a group's revision moves and the canvas replaces it.
pub const RENDER_VERSION: &str = "drawing-render-1";

/// A projection's render revision: the first 16 hex digits of its SHA-256.
pub fn content_rev(bytes: &[u8]) -> u64 {
    let hash = doc_core::hash::sha256_hex(bytes);
    u64::from_str_radix(&hash[..16], 16).unwrap_or(0)
}

/// One request the host sends to the OCC Worker.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ProjectionRequest {
    /// SHA-256 of the stable JSON of `source`, `frame` and `options`.
    pub key: String,
    pub view: String,
    pub source: SourceRef,
    pub frame: RequestFrameOut,
    pub options: RequestOptions,
    /// The bodies the view shows, when it filters to some of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bodies: Option<Vec<String>>,
    /// The assembly instance paths the view shows, when it filters to some.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instances: Option<Vec<String>>,
    /// The cut plane of a section view, already resolved to a model point and
    /// normal; absent for a normal view.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<SectionRequest>,
    /// A section that has no line to cut along yet. Its anchor still needs an
    /// answer, but projecting it would draw the whole part under its name.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub waiting: bool,
    /// The local cuts of a view, each made on what the one before it left.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cuts: Vec<CutRequest>,
    /// The view as it is without its local cuts, which their depths and the
    /// view's place are read from, or a section without its ends. The engine
    /// needs it, the sheet never shows it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub measure_only: bool,
    /// The key of the same section without its ends, which it is placed by. The
    /// host has no use for it.
    #[serde(skip)]
    pub whole_key: Option<String>,
    /// Opaque anchor queries plus the assembly instance each names.
    pub anchors: Vec<RequestAnchor>,
}

/// One anchor a view's dimensions name. `instance` is the assembly handle path
/// for an assembly source, absent for a part source.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RequestAnchor {
    pub query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance: Option<String>,
}

/// A section's cut plane in model units. `normal` points toward the section's
/// viewer, so the Worker removes the half-space on that side.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SectionRequest {
    pub origin: [f64; 3],
    pub normal: [f64; 3],
    /// The bodies the Worker leaves whole. Left out when there are none, so the
    /// key of a plain section says nothing about them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub uncut: Vec<String>,
    /// Where the section stops along its line. Left out when it is complete,
    /// for the same reason.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ends: Option<EndsRequest>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct RequestFrameOut {
    pub origin: [f64; 3],
    pub dir: [f64; 3],
    pub x_dir: [f64; 3],
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct RequestOptions {
    pub hidden: bool,
    /// Whether the worker emits smooth (Rg1) edges at all.
    pub smooth: bool,
    pub algo: &'static str,
}

#[derive(Serialize)]
struct KeyInput<'a> {
    source: &'a SourceRef,
    frame: RequestFrameOut,
    options: RequestOptions,
    #[serde(skip_serializing_if = "Option::is_none")]
    bodies: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    instances: Option<&'a [String]>,
    section: Option<&'a SectionRequest>,
    /// Keeps a section without a line apart from the uncut view that looks the
    /// same way, whose picture it would show otherwise.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    waiting: bool,
    #[serde(skip_serializing_if = "<[CutRequest]>::is_empty")]
    cuts: &'a [CutRequest],
}

fn view_key(
    placement: &Placement,
    section: Option<&SectionRequest>,
    waiting: bool,
    cuts: &[CutRequest],
) -> String {
    doc_core::hash::doc_hash_of(&KeyInput {
        source: &placement.source,
        frame: request_frame(placement.frame),
        options: request_options(placement),
        bodies: placement.bodies.as_deref(),
        instances: placement.instances.as_deref(),
        section,
        waiting,
        cuts,
    })
}

/// A view's shown local cuts as requests. Their depth is measured from the
/// front of the part, which is read from the view's own projection without
/// cuts, never from the picture they make.
fn cuts_of(doc: &DrawingDoc, placement: &Placement, store: &ProjectionStore) -> Vec<CutRequest> {
    let plain = store.stored(&view_key(placement, None, false, &[]));
    local_cut::requests(doc, placement, plain)
}

/// Place every view around what it shows, and one with local cuts around what
/// it shows without them: a cut that takes a corner of the silhouette away must
/// not move the view against its children, its notes and its own border. So is a
/// section without its ends, or what it still shows would jump at every drag.
pub(crate) fn place_views(
    doc: &DrawingDoc,
    shown: &HashMap<String, &Projection>,
    store: &ProjectionStore,
) -> Vec<Placement> {
    let mut uncut: HashMap<String, &Projection> = HashMap::new();
    for placement in plan_views(doc, &HashMap::new()) {
        if !local_cut::has_cuts(doc, &placement.id) {
            continue;
        }
        if let Some(plain) = store.stored(&view_key(&placement, None, false, &[])) {
            uncut.insert(placement.id, &plain.projection);
        }
    }
    for view in store.whole_keys.keys() {
        if let Some(whole) = store.whole_section(view) {
            uncut.insert(view.clone(), whole);
        }
    }
    plan_views_around(doc, shown, &uncut)
}

fn request_options(placement: &Placement) -> RequestOptions {
    RequestOptions {
        hidden: placement.options.hidden_lines,
        smooth: placement.options.tangent_edges != TangentEdges::Hidden,
        algo: match placement.algo {
            crate::doc::features::HlrAlgo::Exact => "exact",
            crate::doc::features::HlrAlgo::Poly => "poly",
        },
    }
}

fn request_frame(frame: ViewFrame) -> RequestFrameOut {
    let frame: DvpFrame = frame.request_frame();
    RequestFrameOut {
        origin: frame.origin,
        dir: frame.dir,
        x_dir: frame.x_dir,
    }
}

/// Every visible view's request, in document order, with no cached projection
/// to resolve a section's `Through` line against. A caller that holds the
/// projection store uses [`projection_requests_with_store`].
pub fn projection_requests(doc: &DrawingDoc) -> Vec<ProjectionRequest> {
    projection_requests_with_store(
        doc,
        &ProjectionStore::default(),
        &ResolutionStore::default(),
    )
}

/// Every visible view's request, in document order. A section request carries
/// its cut plane already resolved to a model point and normal: a `Through`
/// line reads the parent's projection tables here, so the Worker never has to
/// interpret an anchor query.
pub fn projection_requests_with_store(
    doc: &DrawingDoc,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
) -> Vec<ProjectionRequest> {
    projection_requests_recalling(doc, store, resolutions, &LastGood::default())
}

/// The same for a session, which also knows where a section line that lost its
/// target last ran.
pub fn projection_requests_recalling(
    doc: &DrawingDoc,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> Vec<ProjectionRequest> {
    let empty: HashMap<String, &Projection> = HashMap::new();
    let placements = plan_views(doc, &empty);
    let cuts: HashMap<&str, Vec<CutRequest>> = placements
        .iter()
        .map(|placement| {
            let cuts = cuts_of(doc, placement, store);
            (placement.id.as_str(), cuts)
        })
        .collect();
    let mut requests: Vec<ProjectionRequest> = placements
        .iter()
        .filter(|placement| {
            !doc.feature(&placement.id)
                .is_some_and(|feature| feature.is_detail_view())
        })
        .map(|placement| {
            let frame = request_frame(placement.frame);
            let options = request_options(placement);
            let mut anchors = dimension_anchors(doc, &placement.id);
            let is_section = matches!(
                doc.feature(&placement.id),
                Some(DrawingFeature::SectionView { .. })
            );
            if let Some(DrawingFeature::SectionView { section_view, .. }) =
                doc.feature(&placement.id)
            {
                if let crate::doc::features::SectionLine::Through { anchor, .. } =
                    &section_view.line
                {
                    // The host resolves this so the request's plane can be
                    // built from the parent's next projection.
                    let wanted = RequestAnchor {
                        query: anchor.r#ref.clone(),
                        instance: anchor.instance.clone(),
                    };
                    if !anchors.contains(&wanted) {
                        anchors.push(wanted);
                    }
                }
            }
            let section = section_request(
                doc,
                placement,
                &placements,
                &cuts,
                store,
                resolutions,
                last_good,
            );
            let waiting = is_section && section.is_none();
            let cuts = cuts[placement.id.as_str()].clone();
            let whole_key = section
                .as_ref()
                .and_then(SectionRequest::without_ends)
                .map(|whole| view_key(placement, Some(&whole), false, &cuts));
            ProjectionRequest {
                whole_key,
                key: view_key(placement, section.as_ref(), waiting, &cuts),
                view: placement.id.clone(),
                source: placement.source.clone(),
                frame,
                options,
                bodies: placement.bodies.clone(),
                instances: placement.instances.clone(),
                waiting,
                section,
                cuts,
                measure_only: false,
                anchors,
            }
        })
        .collect();
    // A view that already shows itself uncut is measured by what it shows, and
    // so is one with an equal uncut view beside it.
    for placement in &placements {
        if !local_cut::has_cuts(doc, &placement.id) {
            continue;
        }
        let key = view_key(placement, None, false, &[]);
        if requests.iter().any(|request| request.key == key) {
            continue;
        }
        requests.push(ProjectionRequest {
            key,
            view: placement.id.clone(),
            source: placement.source.clone(),
            frame: request_frame(placement.frame),
            options: request_options(placement),
            bodies: placement.bodies.clone(),
            instances: placement.instances.clone(),
            waiting: false,
            section: None,
            cuts: Vec::new(),
            measure_only: true,
            whole_key: None,
            anchors: Vec::new(),
        });
    }
    for index in 0..requests.len() {
        let Some(key) = requests[index].whole_key.clone() else {
            continue;
        };
        if requests.iter().any(|request| request.key == key) {
            continue;
        }
        let whole = ProjectionRequest {
            key,
            section: requests[index]
                .section
                .as_ref()
                .and_then(SectionRequest::without_ends),
            measure_only: true,
            whole_key: None,
            anchors: Vec::new(),
            ..requests[index].clone()
        };
        requests.push(whole);
    }
    requests
}

impl SectionRequest {
    /// The same section over its whole line; `None` when it already is.
    fn without_ends(&self) -> Option<Self> {
        self.ends.as_ref()?;
        Some(Self {
            ends: None,
            ..self.clone()
        })
    }
}

/// A section view's cut plane, or `None` for a normal view and for a section
/// that has no line to cut along yet.
fn section_request(
    doc: &DrawingDoc,
    placement: &Placement,
    placements: &[Placement],
    cuts: &HashMap<&str, Vec<CutRequest>>,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> Option<SectionRequest> {
    let feature = doc.feature(&placement.id)?;
    let DrawingFeature::SectionView { section_view, .. } = feature else {
        return None;
    };
    let parent = match doc.feature(section_view.parent.target())? {
        DrawingFeature::BaseView { .. } | DrawingFeature::ProjectedView { .. } => {
            section_view.parent.target().to_string()
        }
        _ => return None,
    };
    // Two equal views share one projection, stored under either of them, so the
    // parent's is found by its key.
    let unprojected = placements.iter().find(|other| other.id == parent)?;
    let shown = view_key(unprojected, None, false, &cuts[parent.as_str()]);
    let slot = store.for_view(&parent, &shown);
    let cached = slot
        .map(|slot| (parent.clone(), &slot.projection))
        .into_iter()
        .collect();
    let parent_placement = place_views(doc, &cached, store)
        .into_iter()
        .find(|other| other.id == parent)?;
    let cut_parent = CutParent {
        placement: &parent_placement,
        projection: slot.map(|slot| &slot.projection),
        generation: slot.map(|slot| slot.generation.as_str()),
    };
    let coordinate = section_cut::cut_line(
        doc,
        &placement.id,
        section_view,
        &cut_parent,
        resolutions,
        last_good,
    )
    .place()?;
    let axis = section_view.line.orientation().position_axis();
    let along = parent_placement.box_centre[axis];
    let mut local = [0.0, 0.0];
    local[axis] = coordinate / parent_placement.scale;
    local[1 - axis] = along;
    let origin = [
        local[0] * parent_placement.frame.x[0] + local[1] * parent_placement.frame.y[0],
        local[0] * parent_placement.frame.x[1] + local[1] * parent_placement.frame.y[1],
        local[0] * parent_placement.frame.x[2] + local[1] * parent_placement.frame.y[2],
    ];
    Some(SectionRequest {
        origin,
        normal: placement.frame.n,
        uncut: section_view.uncut.clone().unwrap_or_default(),
        ends: section_ends::request(doc, &placement.id, section_view, &parent_placement),
    })
}

/// A cut plane's offset along its normal, which is the view's own normal: the
/// depth the cut curves on that plane lie at.
fn cut_depth(origin: [f64; 3], normal: [f64; 3]) -> f64 {
    origin
        .iter()
        .zip(normal.iter())
        .map(|(origin, normal)| origin * normal)
        .sum()
}

/// The depth of every cut curve in a view, by view id. A view whose local cuts
/// go to different depths has none: a cut curve does not say which cut it is of.
fn cut_depths(requests: &[ProjectionRequest]) -> HashMap<String, f64> {
    requests
        .iter()
        .filter(|request| !request.measure_only)
        .filter_map(|request| {
            let depth = match &request.section {
                Some(section) => cut_depth(section.origin, section.normal),
                None => {
                    let mut depths = request
                        .cuts
                        .iter()
                        .map(|cut| cut_depth(cut.depth_origin, cut.normal));
                    let first = depths.next()?;
                    depths.all(|depth| depth == first).then_some(first)?
                }
            };
            Some((request.view.clone(), depth))
        })
        .collect()
}

/// The key of what each view shows, by view id.
pub(crate) fn shown_keys(requests: Vec<ProjectionRequest>) -> HashMap<String, String> {
    requests
        .into_iter()
        .filter(|request| !request.measure_only)
        .map(|request| (request.view, request.key))
        .collect()
}

/// Per-gesture cache for dimension text snapping. It keeps the view layout
/// (projection request keys and placements) and each dimension's measured
/// geometry until the document or projections change in a way that can move
/// anchors or views. Moving a dimension's text reuses the cached geometry and
/// only refreshes that dimension's text point and offset.
#[derive(Default)]
pub struct SnapCache {
    layout: Option<SnapLayout>,
}

struct SnapLayout {
    key_by_view: HashMap<String, String>,
    cut_depth_by_view: HashMap<String, f64>,
    placements: HashMap<String, Placement>,
    /// `None` caches a pending, errored or unsupported measurement so it is
    /// not re-resolved on every pointer move.
    geometries: HashMap<String, Option<crate::annotate::SnapGeometry>>,
}

impl SnapCache {
    pub fn clear(&mut self) {
        self.layout = None;
    }

    /// Snap a proposed dimension text point against the dimension's measured
    /// geometry and every other `ok` dimension on the same sheet.
    pub fn snap_dimension_text(
        &mut self,
        doc: &DrawingDoc,
        id: &str,
        store: &ProjectionStore,
        resolutions: &ResolutionStore,
        last_good: &LastGood,
        request: crate::annotate::SnapRequest,
    ) -> crate::annotate::SnapResult {
        let free = crate::annotate::SnapResult::free(request.at);
        let Some(DrawingFeature::Dimension {
            dimension, visible, ..
        }) = doc.feature(id)
        else {
            return free;
        };
        if *visible == Some(false) {
            return free;
        }
        let own_view = dimension.view.target();
        let Some(own_sheet) = doc.view_sheet(own_view) else {
            return free;
        };
        let layout = self
            .layout
            .get_or_insert_with(|| build_snap_layout(doc, store, resolutions, last_good));
        let SnapLayout {
            key_by_view,
            cut_depth_by_view,
            placements,
            geometries,
        } = layout;
        let views = SnapViews {
            key_by_view,
            cut_depth_by_view,
        };
        let Some(own_placement) = placements.get(own_view) else {
            return free;
        };
        // Measuring the own dimension with the proposed text point keeps an
        // angle sector on the side the gesture's pointer is actually on.
        let mut proposed = dimension.clone();
        proposed.text_at = [
            request.at[0] - own_placement.origin_on_sheet[0],
            request.at[1] - own_placement.origin_on_sheet[1],
        ];
        let own_geometry = cached_or_measure(
            geometries,
            doc,
            id,
            &proposed,
            request.at,
            own_placement,
            &views,
            store,
            resolutions,
        );
        let Some(own_geometry) = own_geometry else {
            return free;
        };
        let mut others = Vec::new();
        for feature in &doc.features {
            let DrawingFeature::Dimension {
                id: other_id,
                visible,
                dimension,
                ..
            } = feature
            else {
                continue;
            };
            if other_id == id || *visible == Some(false) {
                continue;
            }
            let view = dimension.view.target();
            if doc.view_sheet(view).as_deref() != Some(own_sheet.as_str()) {
                continue;
            }
            let Some(placement) = placements.get(view) else {
                continue;
            };
            let text = placement.to_sheet(dimension.text_at);
            if let Some(geometry) = cached_or_measure(
                geometries,
                doc,
                other_id,
                dimension,
                text,
                placement,
                &views,
                store,
                resolutions,
            ) {
                others.push(geometry);
            }
        }
        crate::annotate::snap_text(&own_geometry, &others, request)
    }
}

fn build_snap_layout(
    doc: &DrawingDoc,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> SnapLayout {
    let requests = projection_requests_recalling(doc, store, resolutions, last_good);
    let cut_depth_by_view = cut_depths(&requests);
    let key_by_view = shown_keys(requests);
    let mut projection_map: HashMap<String, &Projection> = HashMap::new();
    for (view, key) in &key_by_view {
        if let Some(slot) = store.for_view(view, key) {
            projection_map.insert(view.clone(), &slot.projection);
        }
    }
    let placements = place_views(doc, &projection_map, store)
        .into_iter()
        .map(|placement| (placement.id.clone(), placement))
        .collect();
    SnapLayout {
        key_by_view,
        cut_depth_by_view,
        placements,
        geometries: HashMap::new(),
    }
}

#[allow(clippy::too_many_arguments)]
fn cached_or_measure(
    geometries: &mut HashMap<String, Option<crate::annotate::SnapGeometry>>,
    doc: &DrawingDoc,
    id: &str,
    measured_def: &crate::doc::features::DimensionDef,
    text: [f64; 2],
    placement: &Placement,
    views: &SnapViews<'_>,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
) -> Option<crate::annotate::SnapGeometry> {
    if let Some(entry) = geometries.get(id) {
        return entry.as_ref().map(|geometry| geometry.at_text(text));
    }
    let context = snap_context(doc, id, measured_def, placement, views, store, resolutions);
    let measured = crate::annotate::dimension_geometry(&context);
    let answer = measured.clone().map(|geometry| geometry.at_text(text));
    geometries.insert(id.to_string(), measured);
    answer
}

#[allow(clippy::too_many_arguments)]
fn snap_context<'a>(
    doc: &'a DrawingDoc,
    id: &'a str,
    def: &'a crate::doc::features::DimensionDef,
    placement: &'a Placement,
    views: &SnapViews<'_>,
    store: &'a ProjectionStore,
    resolutions: &'a ResolutionStore,
) -> crate::annotate::DimensionContext<'a> {
    let key = views
        .key_by_view
        .get(&placement.projection_view)
        .map(String::as_str)
        .unwrap_or("");
    let slot = store.for_view(&placement.projection_view, key);
    let used_fallback = slot.map(|slot| slot.key != key).unwrap_or(false);
    let generation = if used_fallback {
        None
    } else {
        slot.map(|slot| slot.generation.as_str())
    };
    crate::annotate::DimensionContext {
        id,
        def,
        projection: slot.map(|slot| &slot.projection),
        generation,
        source_doc_id: placement.source.doc_id.as_str(),
        resolutions,
        placement,
        cut_depth: views
            .cut_depth_by_view
            .get(&placement.projection_view)
            .copied(),
        unit: doc
            .length_unit
            .unwrap_or(crate::doc::features::LengthUnit::Mm),
        dimension_label: doc.label_for(id),
        view_label: doc.label_for(&placement.id),
        last: None,
    }
}

/// The per-view request facts a snap measurement reads.
struct SnapViews<'a> {
    key_by_view: &'a HashMap<String, String>,
    cut_depth_by_view: &'a HashMap<String, f64>,
}

/// The opaque anchor queries a view's dimensions, centre marks and note leaders
/// name, deduped in order. The host resolves exactly these against the source
/// build.
pub fn dimension_anchors(doc: &DrawingDoc, view: &str) -> Vec<RequestAnchor> {
    let mut anchors: Vec<RequestAnchor> = Vec::new();
    let mut push = |anchor: &crate::doc::features::Anchor| {
        let wanted = RequestAnchor {
            query: anchor.r#ref.clone(),
            instance: anchor.instance.clone(),
        };
        if !anchors.contains(&wanted) {
            anchors.push(wanted);
        }
    };
    for feature in &doc.features {
        match feature {
            DrawingFeature::Dimension {
                visible, dimension, ..
            } => {
                if dimension.view.target() != view || *visible == Some(false) {
                    continue;
                }
                for anchor in std::iter::once(&dimension.a).chain(dimension.b.iter()) {
                    push(anchor);
                }
            }
            DrawingFeature::Note { visible, note, .. }
                if !matches!(visible, Some(false))
                    && !note.attach.is_sheet()
                    && note.attach.target().target() == view =>
            {
                if let Some(anchor) = &note.leader.anchor {
                    push(anchor);
                }
            }
            DrawingFeature::CentreMark {
                visible,
                centre_mark,
                ..
            } if centre_mark.view.target() == view && *visible != Some(false) => {
                push(&centre_mark.anchor);
            }
            _ => {}
        }
    }
    anchors
}

/// The shown notes and texts attached to one sheet or view, in document order.
fn attached_items<'a>(doc: &'a DrawingDoc, to_sheet: bool, target: &str) -> Vec<TextItem<'a>> {
    doc.features
        .iter()
        .filter(|feature| feature.visible() != Some(false))
        .filter_map(DrawingFeature::text_item)
        .filter(|item| {
            item.attach.is_sheet() == to_sheet && item.attach.target().target() == target
        })
        .collect()
}

/// Why a projection could not be stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoreError {
    /// The key was never named by `projection_requests`.
    UnknownKey,
    /// The `DVP1` buffer did not decode; nothing was stored.
    Decode(DecodeError),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::UnknownKey => write!(f, "the projection key was never requested"),
            StoreError::Decode(error) => write!(f, "{error}"),
        }
    }
}

/// One stored projection, tied to the view that asked for it.
#[derive(Clone, Debug)]
pub struct ProjectionSlot {
    pub key: String,
    pub view: String,
    pub generation: String,
    pub content_rev: u64,
    pub projection: Projection,
    /// Where the picture stops, for a section asked for with ends. A view can
    /// still show it after its document moved on to other ends.
    pub ends: Option<EndsRequest>,
}

impl ProjectionSlot {
    /// A section whose ends took everything away. There is nothing to look at,
    /// so the view keeps the picture it had.
    fn shows_nothing(&self) -> bool {
        self.ends.is_some()
            && self.projection.segments.is_empty()
            && self.projection.regions.is_empty()
    }
}

/// The projections the engine holds. A view may keep drawing its last
/// projection while a newer request is pending, so a slot's key need not be the
/// view's current one.
#[derive(Clone, Debug, Default)]
pub struct ProjectionStore {
    slots: Vec<ProjectionSlot>,
    key_view: HashMap<String, String>,
    latest: HashMap<String, usize>,
    /// The keys asked for only to measure an uncut view: never a view's latest
    /// picture, which a view falls back to while its new one is on its way.
    measure_only: HashSet<String>,
    /// The key of each section's picture without its ends, by view id.
    whole_keys: HashMap<String, String>,
    /// The ends each key was asked for with.
    key_ends: HashMap<String, EndsRequest>,
}

impl ProjectionStore {
    /// Record the key of every request, so `set_projection` can name the view.
    pub fn note_requests(&mut self, requests: &[ProjectionRequest]) {
        self.measure_only.clear();
        self.whole_keys.clear();
        for request in requests {
            if let Some(whole) = &request.whole_key {
                self.whole_keys.insert(request.view.clone(), whole.clone());
            }
            if let Some(ends) = request.section.as_ref().and_then(|cut| cut.ends.as_ref()) {
                self.key_ends.insert(request.key.clone(), ends.clone());
            }
            self.key_view
                .insert(request.key.clone(), request.view.clone());
            if request.measure_only {
                self.measure_only.insert(request.key.clone());
            }
        }
    }

    /// The projection stored under exactly this key.
    fn stored(&self, key: &str) -> Option<&ProjectionSlot> {
        self.slots.iter().find(|slot| slot.key == key)
    }

    /// The picture without its ends of a section that has some.
    pub(crate) fn whole_section(&self, view: &str) -> Option<&Projection> {
        let slot = self.stored(self.whole_keys.get(view)?)?;
        Some(&slot.projection)
    }

    /// Store bytes under a request key. A decode failure stores nothing.
    pub fn insert(&mut self, key: &str, generation: &str, bytes: &[u8]) -> Result<(), StoreError> {
        let Some(view) = self.key_view.get(key).cloned() else {
            return Err(StoreError::UnknownKey);
        };
        let projection = decode(bytes).map_err(StoreError::Decode)?;
        let slot = ProjectionSlot {
            key: key.to_string(),
            view: view.clone(),
            generation: generation.to_string(),
            content_rev: content_rev(bytes),
            projection,
            ends: self.key_ends.get(key).cloned(),
        };
        let shows_nothing = slot.shows_nothing();
        let index = match self.slots.iter().position(|s| s.key == key) {
            Some(index) => {
                self.slots[index] = slot;
                index
            }
            None => {
                self.slots.push(slot);
                self.slots.len() - 1
            }
        };
        if !self.measure_only.contains(key) && !shows_nothing {
            self.latest.insert(view, index);
        }
        Ok(())
    }

    pub fn forget(&mut self, key: &str) {
        if let Some(index) = self.slots.iter().position(|s| s.key == key) {
            self.slots.remove(index);
            self.latest.clear();
            for (slot_index, slot) in self.slots.iter().enumerate() {
                if !self.measure_only.contains(&slot.key) && !slot.shows_nothing() {
                    self.latest.insert(slot.view.clone(), slot_index);
                }
            }
        }
    }

    /// The view's current-key projection, else the last one it had. A section
    /// with nothing left between its ends shows its last one too.
    pub fn for_view(&self, view: &str, current_key: &str) -> Option<&ProjectionSlot> {
        let current = self.stored(current_key);
        if current.is_some_and(|slot| !slot.shows_nothing()) {
            return current;
        }
        self.latest(view).or(current)
    }

    /// The last projection a view stored, whatever its key. A section's
    /// `Through` line reads the parent this way before the parent's current
    /// key is known.
    pub fn latest(&self, view: &str) -> Option<&ProjectionSlot> {
        self.latest
            .get(view)
            .and_then(|index| self.slots.get(*index))
    }

    /// Store a decoded projection directly, for tests that exercise a
    /// projection-consuming path without the byte codec.
    #[cfg(test)]
    pub(crate) fn insert_decoded(
        &mut self,
        view: &str,
        key: &str,
        generation: &str,
        projection: Projection,
    ) {
        let slot = ProjectionSlot {
            key: key.to_string(),
            view: view.to_string(),
            generation: generation.to_string(),
            content_rev: content_rev(format!("{projection:?}").as_bytes()),
            projection,
            ends: self.key_ends.get(key).cloned(),
        };
        let shows_nothing = slot.shows_nothing();
        self.slots.push(slot);
        let index = self.slots.len() - 1;
        if !self.measure_only.contains(key) && !shows_nothing {
            self.latest.insert(view.to_string(), index);
        }
        self.key_view.insert(key.to_string(), view.to_string());
    }
}

/// What a pick id means. The id itself is opaque to TS; this is the engine's
/// answer.
#[derive(Clone, Debug, PartialEq)]
pub enum PickTarget {
    Edge {
        view: String,
        minted: String,
        instance: Option<String>,
    },
    Outline {
        view: String,
        face: String,
        index: u32,
        bbox: crate::layout::Bbox,
        /// The extreme this piece names wherever it is clicked, or `None` when
        /// the click decides.
        extreme: Option<Extreme>,
        instance: Option<String>,
    },
    /// A section cut curve; `face` is the source face whose intersection with
    /// the cut plane made it, and `instance` names the assembly instance.
    SectionEdge {
        view: String,
        face: String,
        instance: Option<String>,
    },
    /// A line of a cosmetic thread; `face` is the wall of the bore it is on.
    Thread {
        view: String,
        face: String,
        part: ThreadPart,
        instance: Option<String>,
    },
    /// A line of a knurl patch; `face` is the marked cylinder face.
    Knurl {
        view: String,
        face: String,
        instance: Option<String>,
    },
    View {
        view: String,
    },
    /// The title of a base, section or detail view, dragged on its own; `at` is
    /// the sheet point the text is centred on.
    ViewLabel {
        view: String,
        at: [f64; 2],
    },
    /// A section's cut line, drawn on the view it cuts. `view` is the section;
    /// `at` is a sheet point on the line, where a drag measures from.
    SectionLine {
        view: String,
        at: [f64; 2],
    },
    /// One label at an end of a section's cut line, dragged on its own. `view`
    /// is the section; `end` names the lower or left (`start`) or the other
    /// end, and `at` is the sheet point the text is centred on.
    SectionLabel {
        view: String,
        end: crate::section_ends::LineEnd,
        at: [f64; 2],
    },
    /// A detail's circle, drawn on the view it enlarges. `view` is the detail; the
    /// middle and radius are where a drag measures from, in sheet millimetres.
    DetailCircle {
        view: String,
        at: [f64; 2],
        radius: f64,
    },
    /// The label beside a detail's circle, dragged on its own. `view` is the
    /// detail; `at` is the sheet point the text is centred on.
    DetailLabel {
        view: String,
        at: [f64; 2],
    },
    /// The border of a local cut, drawn on the view it cuts. `feature` is the
    /// cut and `traced` says whether any break line of the view lies on it.
    LocalCut {
        feature: String,
        view: String,
        traced: bool,
    },
    Note {
        feature: String,
    },
    Text {
        feature: String,
    },
    Title {
        sheet: String,
        field: String,
    },
    Dimension {
        feature: String,
        view: String,
    },
    CentreMark {
        feature: String,
        view: String,
    },
}

/// A view's projection state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewStatus {
    Ok,
    /// No projection under the current key. `stale` means a last projection is
    /// still drawn while a newer one is pending.
    Pending {
        stale: bool,
    },
}

impl ViewStatus {
    pub fn status_str(self) -> &'static str {
        match self {
            ViewStatus::Ok => "ok",
            ViewStatus::Pending { .. } => "pending",
        }
    }

    pub fn message(self) -> Option<&'static str> {
        match self {
            ViewStatus::Ok => None,
            ViewStatus::Pending { stale: false } => Some("projection pending"),
            ViewStatus::Pending { stale: true } => {
                Some("projection pending; showing the last projection")
            }
        }
    }
}

/// One feature's status row. `kind` is the stored feature kind, so a dimension
/// row's message (which already names its view) is not prefixed a second time.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FeatureStatus {
    pub id: String,
    pub kind: &'static str,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// The status sentence for a view whose render dropped visible lines. The count
/// names the reason so a reader knows whether a view option or a missing pick
/// row caused it.
fn dropped_message(drops: RenderDrops) -> String {
    let lost = drops.lost();
    let line = if lost == 1 { "line" } else { "lines" };
    format!(
        "{lost} visible {line} not drawn ({} by line style, {} with no pick)",
        drops.style, drops.pick
    )
}

#[derive(Clone, Debug)]
pub struct DerivedGeometry {
    pub primitives: Vec<Primitive>,
    pub status: ViewStatus,
    pub picks: Vec<(String, PickTarget)>,
    /// Projection segments this view's render dropped, by reason. A view whose
    /// visible lines were dropped without a note is a silent hole, so the
    /// status row carries the count (see [`RenderDrops`]).
    pub drops: RenderDrops,
}

/// Why a DVP segment never reached the sheet. The reasons are kept apart so a
/// status message can say whether the view's line options or its identity rows
/// lost the piece.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct RenderDrops {
    /// Visible pieces a line-style rule dropped without the view's tangent-edge
    /// option asking for it (a hidden piece dropped because hidden lines are off
    /// and a pure tangent dropped by the tangent option are intended, not
    /// counted).
    pub style: usize,
    /// Pieces with no minted pick row or query, so no identity could be stored.
    pub pick: usize,
    /// Visible pieces the view's body or instance filter excluded.
    pub body: usize,
    /// Cut faces with an open outline: drawn without a hatch, since a guess at
    /// the inside would show material where there is none.
    pub unhatched: usize,
}

impl RenderDrops {
    /// The unintended losses: a visible line the view options or the identity
    /// table dropped. The body filter is the author's own choice.
    pub fn lost(self) -> usize {
        self.style + self.pick
    }

    pub fn is_empty(self) -> bool {
        self == RenderDrops::default()
    }

    /// What the view's status says about its losses.
    fn messages(self) -> Vec<String> {
        let mut out = Vec::new();
        if self.lost() > 0 {
            out.push(dropped_message(self));
        }
        if self.unhatched > 0 {
            let face = if self.unhatched == 1 { "face" } else { "faces" };
            out.push(format!(
                "{} cut {face} not hatched, the outline is open",
                self.unhatched
            ));
        }
        out
    }
}

/// One note's derived status: a free tip is ok, an anchored one reports a
/// pending or lost target the way a dimension row does. The leader's style is
/// what the note asks for, also while a lost target draws no leader.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct NoteReport {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(flatten)]
    pub styles: LeaderStyles,
}

#[derive(Clone, Debug, Default)]
pub struct DerivedNotes {
    pub primitives: Vec<Primitive>,
    pub picks: Vec<(String, PickTarget)>,
    pub reports: Vec<NoteReport>,
    /// What a drag can take hold of on each note and text, and on the view's
    /// own name under the view's id.
    pub grabs: Vec<(String, GrabShapes)>,
}

#[derive(Clone, Debug)]
pub struct SheetModel {
    pub id: String,
    pub layout: SheetLayout,
    pub paper: [f64; 2],
    pub primitives: Vec<Primitive>,
    pub picks: Vec<(String, PickTarget)>,
    pub grabs: Vec<(String, GrabShapes)>,
    pub rev: u64,
}

#[derive(Clone, Debug)]
pub struct ViewModel {
    pub id: String,
    pub sheet: String,
    pub paper_height: f64,
    pub placement: Placement,
    pub geometry: Arc<DerivedGeometry>,
    pub notes: Arc<DerivedNotes>,
    pub dimensions: Arc<derive::DerivedDimensions>,
    pub geometry_rev: u64,
    pub notes_rev: u64,
    pub dimensions_rev: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupRef {
    Sheet(usize),
    Geometry(usize),
    Notes(usize),
    Dimensions(usize),
}

/// The whole derived drawing: views, sheets, the pick registry and statuses.
#[derive(Clone, Debug, Default)]
pub struct DrawingModel {
    pub views: Vec<ViewModel>,
    pub sheets: Vec<SheetModel>,
    pub groups: Vec<GroupRef>,
    pub picks: HashMap<String, PickTarget>,
    pub statuses: Vec<FeatureStatus>,
    /// Every view's dimensions in document order, the MCP measure rows.
    pub dimension_reports: Vec<DimensionReport>,
    /// Every centre mark's status in document order, the MCP measure rows.
    pub centre_mark_reports: Vec<CentreMarkReport>,
    /// Every note's leader status in document order, the MCP measure rows.
    pub note_reports: Vec<NoteReport>,
}

impl DrawingModel {
    /// The JSON answer for one pick id, or `None` when the id is not a current
    /// render's pick.
    pub fn pick_info(&self, pick: &str) -> Option<Value> {
        let target = self.picks.get(pick)?;
        let info = match target {
            PickTarget::Edge {
                view,
                minted,
                instance,
            } => PickInfo::new("edge")
                .view(view.clone())
                .minted(minted.clone())
                .instance(instance.clone()),
            PickTarget::Outline {
                view,
                face,
                bbox,
                extreme,
                instance,
                ..
            } => {
                let extreme = extreme.unwrap_or_else(|| {
                    crate::annotate::outline_extreme(
                        *bbox,
                        self.outline_bbox(view, face, instance.as_deref())
                            .unwrap_or(*bbox),
                        bbox.centre(),
                    )
                });
                PickInfo::new("outline")
                    .view(view.clone())
                    .minted(face.clone())
                    .face(face.clone())
                    .extreme(extreme.as_str())
                    .instance(instance.clone())
            }
            PickTarget::SectionEdge {
                view,
                face,
                instance,
            } => PickInfo::new("section_edge")
                .view(view.clone())
                .minted(face.clone())
                .face(face.clone())
                .instance(instance.clone()),
            PickTarget::Thread {
                view,
                face,
                instance,
                ..
            } => PickInfo::new("thread")
                .view(view.clone())
                .minted(face.clone())
                .face(face.clone())
                .instance(instance.clone()),
            PickTarget::Knurl {
                view,
                face,
                instance,
            } => PickInfo::new("knurl")
                .view(view.clone())
                .minted(face.clone())
                .face(face.clone())
                .instance(instance.clone()),
            PickTarget::View { view } => PickInfo::new("view").view(view.clone()),
            PickTarget::ViewLabel { view, at } => {
                PickInfo::new("view_label").view(view.clone()).at(*at)
            }
            PickTarget::SectionLine { view, at } => {
                PickInfo::new("section_line").view(view.clone()).at(*at)
            }
            PickTarget::SectionLabel { view, end, at } => PickInfo::new("section_label")
                .view(view.clone())
                .end(end.as_str())
                .at(*at),
            PickTarget::DetailCircle { view, at, radius } => PickInfo::new("detail_circle")
                .view(view.clone())
                .at(*at)
                .radius(*radius),
            PickTarget::DetailLabel { view, at } => {
                PickInfo::new("detail_label").view(view.clone()).at(*at)
            }
            PickTarget::LocalCut {
                feature,
                view,
                traced,
            } => PickInfo::new("local_cut")
                .feature(feature.clone())
                .view(view.clone())
                .traced(*traced),
            PickTarget::Note { feature } => PickInfo::new("note").feature(feature.clone()),
            PickTarget::Text { feature } => PickInfo::new("text").feature(feature.clone()),
            PickTarget::Title { sheet, field } => PickInfo::new("title")
                .feature(sheet.clone())
                .field(field.clone()),
            PickTarget::Dimension { feature, view } => PickInfo::new("dimension")
                .feature(feature.clone())
                .view(view.clone()),
            PickTarget::CentreMark { feature, view } => PickInfo::new("centre_mark")
                .feature(feature.clone())
                .view(view.clone()),
        };
        serde_json::to_value(info).ok()
    }

    /// What a drag can take hold of on the dimension, note, text or view title
    /// `id`, a title going by its view, on the label beside a detail's circle by
    /// its pick `dl:<detail>`, or on a section cut line's label by its pick
    /// `sl:<section>:<end>`. `None` for anything else, and for what is not
    /// drawn.
    pub fn grab_shapes(&self, id: &str) -> Option<&GrabShapes> {
        let of_views = self
            .views
            .iter()
            .flat_map(|view| view.dimensions.grabs.iter().chain(&view.notes.grabs));
        let of_sheets = self.sheets.iter().flat_map(|sheet| &sheet.grabs);
        of_views
            .chain(of_sheets)
            .find(|(grabbed, _)| grabbed == id)
            .map(|(_, shapes)| shapes)
    }

    /// The model directions of the two rays angle dimension `id` runs between
    /// now, the one on `a` first. `None` for anything else, and for an angle
    /// that is not measured.
    pub fn angle_rays(&self, id: &str) -> Option<[Vec3; 2]> {
        self.views
            .iter()
            .flat_map(|view| &view.dimensions.rays)
            .find(|(angle, _)| angle == id)
            .map(|(_, rays)| *rays)
    }

    /// The sheet box of every drawn outline piece of one face in one view.
    fn outline_bbox(
        &self,
        view: &str,
        face: &str,
        instance: Option<&str>,
    ) -> Option<crate::layout::Bbox> {
        self.picks
            .values()
            .filter_map(|target| match target {
                PickTarget::Outline {
                    view: other_view,
                    face: other_face,
                    bbox,
                    instance: other_instance,
                    ..
                } if other_view == view
                    && other_face == face
                    && other_instance.as_deref() == instance =>
                {
                    Some(*bbox)
                }
                _ => None,
            })
            .reduce(|mut seen, bbox| {
                seen.include(bbox.min);
                seen.include(bbox.max);
                seen
            })
    }
}

#[derive(Serialize)]
struct PickInfo {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    view: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    minted: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    face: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extreme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    feature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    instance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    traced: Option<bool>,
}

impl PickInfo {
    fn new(kind: &'static str) -> Self {
        PickInfo {
            kind,
            view: None,
            minted: None,
            face: None,
            extreme: None,
            feature: None,
            field: None,
            instance: None,
            at: None,
            radius: None,
            end: None,
            traced: None,
        }
    }

    fn traced(mut self, value: bool) -> Self {
        self.traced = Some(value);
        self
    }

    fn at(mut self, value: [f64; 2]) -> Self {
        self.at = Some(value);
        self
    }

    fn end(mut self, value: &'static str) -> Self {
        self.end = Some(value);
        self
    }

    fn radius(mut self, value: f64) -> Self {
        self.radius = Some(value);
        self
    }

    fn view(mut self, value: impl Into<String>) -> Self {
        self.view = Some(value.into());
        self
    }

    fn minted(mut self, value: impl Into<String>) -> Self {
        self.minted = Some(value.into());
        self
    }

    fn face(mut self, value: impl Into<String>) -> Self {
        self.face = Some(value.into());
        self
    }

    fn extreme(mut self, value: impl Into<String>) -> Self {
        self.extreme = Some(value.into());
        self
    }

    fn feature(mut self, value: impl Into<String>) -> Self {
        self.feature = Some(value.into());
        self
    }

    fn field(mut self, value: impl Into<String>) -> Self {
        self.field = Some(value.into());
        self
    }

    fn instance(mut self, value: Option<String>) -> Self {
        self.instance = value;
        self
    }
}

/// One render group the canvas inserts: a sheet frame, a view layer or one
/// view's annotations.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RenderGroup {
    pub key: String,
    /// u64 decimal string of the group's input hash.
    pub rev: String,
    pub svg: String,
}

#[derive(Clone, Debug)]
struct Cached<T> {
    rev: u64,
    value: Arc<T>,
}

#[derive(Clone, Debug)]
struct CachedText {
    rev: u64,
    value: String,
}

/// The per-view caches and the last model. The engine owns one of these.
#[derive(Clone, Debug, Default)]
pub struct Deriver {
    geometry: HashMap<String, Cached<DerivedGeometry>>,
    notes: HashMap<String, Cached<DerivedNotes>>,
    dimensions: HashMap<String, Cached<derive::DerivedDimensions>>,
    sheets: HashMap<String, Cached<SheetModel>>,
    groups: HashMap<String, CachedText>,
    last: DrawingModel,
    last_good: LastGood,
}

#[derive(Serialize)]
struct GeometryInput<'a> {
    version: &'static str,
    id: &'a str,
    sheet: &'a str,
    request_key: &'a str,
    projection_rev: Option<u64>,
    generation: Option<&'a str>,
    used_fallback: bool,
    frame: RequestFrameOut,
    at: [f64; 2],
    scale: f64,
    origin: [f64; 2],
    paper_height: f64,
    hidden: bool,
    tangent: &'static str,
    algo: &'static str,
    bodies: Option<Vec<String>>,
    instances: Option<Vec<String>>,
    /// What a detail cuts out of its parent.
    circle: Option<([f64; 2], f64)>,
}

#[derive(Serialize)]
struct NotesInput<'a> {
    version: &'static str,
    id: &'a str,
    origin: [f64; 2],
    paper_height: f64,
    projection_rev: Option<u64>,
    generation: Option<&'a str>,
    used_fallback: bool,
    at: [f64; 2],
    scale: f64,
    /// A leader's tip keeps to the pieces these options draw.
    line_options: style::LineOptions,
    items: Vec<TextItem<'a>>,
    /// The section lines and detail circles this view's children draw on it.
    marks: Vec<derive::MarkInput>,
    /// The view's own label, so a rename, a scale or a drag redraws it.
    label: Option<&'a crate::section::ViewLabel>,
    /// The resolution answers the note leaders read, so an answer that changes
    /// a tip or status moves the group's revision.
    answers: Vec<(String, Option<&'a crate::resolutions::ResolutionRow>)>,
}

#[derive(Serialize)]
struct DimensionInput<'a> {
    id: &'a str,
    /// The human label, so a rename moves the group's revision and its
    /// messages.
    label: String,
    dimension: &'a crate::doc::features::DimensionDef,
    visible: Option<bool>,
}

#[derive(Serialize)]
struct CentreMarkInput<'a> {
    id: &'a str,
    label: String,
    centre_mark: &'a crate::doc::features::CentreMarkDef,
    visible: Option<bool>,
}

#[derive(Serialize)]
struct DimensionsInput<'a> {
    version: &'static str,
    id: &'a str,
    /// Decides whether a last good state still belongs to the view.
    frame: RequestFrameOut,
    cut_depth: Option<f64>,
    origin: [f64; 2],
    paper_height: f64,
    projection_rev: Option<u64>,
    generation: Option<&'a str>,
    used_fallback: bool,
    at: [f64; 2],
    scale: f64,
    bodies: Option<Vec<String>>,
    instances: Option<Vec<String>>,
    unit: &'static str,
    view_label: String,
    dimensions: Vec<DimensionInput<'a>>,
    centre_marks: Vec<CentreMarkInput<'a>>,
    /// The resolution answers the anchors read, so a worker answer that
    /// changes a value moves the group's revision.
    answers: Vec<(String, Option<&'a crate::resolutions::ResolutionRow>)>,
}

fn unit_str(unit: crate::doc::features::LengthUnit) -> &'static str {
    match unit {
        crate::doc::features::LengthUnit::Mm => "mm",
        crate::doc::features::LengthUnit::Inch => "inch",
    }
}

/// The dimensions attached to one view, with their visibility flags, in
/// document order.
fn view_dimension_inputs<'a>(doc: &'a DrawingDoc, view: &str) -> Vec<DimensionInput<'a>> {
    doc.features
        .iter()
        .filter_map(|feature| match feature {
            DrawingFeature::Dimension {
                id,
                visible,
                dimension,
                ..
            } if dimension.view.target() == view => Some(DimensionInput {
                id,
                label: doc.label_for(id),
                dimension,
                visible: *visible,
            }),
            _ => None,
        })
        .collect()
}

/// The centre marks attached to one view, in document order.
fn view_centre_mark_inputs<'a>(doc: &'a DrawingDoc, view: &str) -> Vec<CentreMarkInput<'a>> {
    doc.features
        .iter()
        .filter_map(|feature| match feature {
            DrawingFeature::CentreMark {
                id,
                visible,
                centre_mark,
                ..
            } if centre_mark.view.target() == view => Some(CentreMarkInput {
                id,
                label: doc.label_for(id),
                centre_mark,
                visible: *visible,
            }),
            _ => None,
        })
        .collect()
}

#[derive(Serialize)]
struct SheetInput<'a> {
    version: &'static str,
    id: &'a str,
    sheet: &'a crate::doc::features::SheetDef,
    angle: ProjectionAngle,
    paper: [f64; 2],
    number: usize,
    count: usize,
    items: Vec<TextItem<'a>>,
}

fn tangent_str(tangent: TangentEdges) -> &'static str {
    match tangent {
        TangentEdges::Hidden => "hidden",
        TangentEdges::Thin => "thin",
        TangentEdges::Visible => "visible",
    }
}

fn rev_of<T: Serialize>(value: &T) -> u64 {
    let hash = doc_core::hash::doc_hash_of(value);
    u64::from_str_radix(&hash[..16], 16).unwrap_or(0)
}

impl Deriver {
    pub fn new() -> Self {
        Self::default()
    }

    /// A deriver that already knows what a reopened drawing last measured.
    pub fn with_last_good(last_good: LastGood) -> Self {
        Self {
            last_good,
            ..Self::default()
        }
    }

    pub fn last_good(&self) -> &LastGood {
        &self.last_good
    }

    /// Dimension `id` got a new anchor between the two documents. As long as it
    /// cannot be measured, it stays drawn as it was before.
    pub fn carry_last_good(&mut self, before: &DrawingDoc, after: &DrawingDoc, id: &str) {
        self.last_good.carry_dimension(before, after, id);
    }

    /// Rebuild the model, reusing a view's geometry and notes when their inputs
    /// did not move.
    pub fn update(
        &mut self,
        doc: &DrawingDoc,
        store: &mut ProjectionStore,
        resolutions: &ResolutionStore,
    ) {
        let angle = doc.effective_projection();
        let requests = projection_requests_recalling(doc, store, resolutions, &self.last_good);
        store.note_requests(&requests);
        let cut_depth_by_view = cut_depths(&requests);
        let key_by_view = shown_keys(requests);

        let mut projection_map: HashMap<String, &Projection> = HashMap::new();
        for (view, key) in &key_by_view {
            if let Some(slot) = store.for_view(view, key) {
                projection_map.insert(view.clone(), &slot.projection);
            }
        }
        let placements = place_views(doc, &projection_map, store);

        let mut views = Vec::with_capacity(placements.len());
        let mut groups = Vec::new();
        let mut picks: HashMap<String, PickTarget> = HashMap::new();
        let mut live_views: HashSet<String> = HashSet::new();
        let mut live_sheets: HashSet<String> = HashSet::new();
        let mut lost_sections: HashMap<String, &'static str> = HashMap::new();
        // The sections with nothing left between their ends, and their details.
        let mut emptied: HashSet<String> = HashSet::new();

        for placement in &placements {
            let key = key_by_view
                .get(&placement.projection_view)
                .cloned()
                .unwrap_or_default();
            let slot = store.for_view(&placement.projection_view, &key);
            let used_fallback = slot.map(|s| s.key != key).unwrap_or(false);
            if store
                .stored(&key)
                .is_some_and(ProjectionSlot::shows_nothing)
            {
                emptied.insert(placement.id.clone());
            }
            let generation = if used_fallback {
                None
            } else {
                slot.map(|slot| slot.generation.as_str())
            };
            let paper_height = sheet_paper_height(doc, &placement.sheet).unwrap_or(0.0);
            let input = GeometryInput {
                version: RENDER_VERSION,
                id: &placement.id,
                sheet: &placement.sheet,
                request_key: &key,
                projection_rev: slot.map(|s| s.content_rev),
                generation: slot.map(|s| s.generation.as_str()),
                used_fallback,
                frame: request_frame(placement.frame),
                at: placement.at,
                scale: placement.scale,
                origin: placement.origin_on_sheet,
                paper_height,
                hidden: placement.options.hidden_lines,
                tangent: tangent_str(placement.options.tangent_edges),
                algo: request_options(placement).algo,
                bodies: placement.bodies.clone(),
                instances: placement.instances.clone(),
                circle: placement.detail_circle(),
            };
            let geometry_rev = rev_of(&input);
            let geometry = match self.geometry.get(&placement.id) {
                Some(cached) if cached.rev == geometry_rev => cached.value.clone(),
                _ => {
                    let projection = slot.map(|slot| &slot.projection);
                    let ends = slot.and_then(|slot| slot.ends.as_ref());
                    let derived = Arc::new(detail::clipped(
                        placement,
                        derive::geometry(placement, projection, ends, used_fallback),
                    ));
                    self.geometry.insert(
                        placement.id.clone(),
                        Cached {
                            rev: geometry_rev,
                            value: derived.clone(),
                        },
                    );
                    derived
                }
            };

            let attached = attached_items(doc, false, &placement.id);
            let marks = derive::view_marks(
                doc,
                placement,
                slot.map(|s| &s.projection),
                slot.map(|s| s.generation.as_str()),
                resolutions,
                &self.last_good,
            );
            for (section, cut) in &marks.cuts {
                match cut {
                    CutLine::At(place) => {
                        let position = place / placement.scale;
                        self.last_good.record_section(doc, section, position);
                    }
                    CutLine::Lost(_) => {
                        lost_sections.extend(cut.lost_message().map(|why| (section.clone(), why)));
                    }
                    CutLine::Waiting => {}
                }
            }
            let label = crate::section::view_label(doc, placement);
            let mut note_answers: Vec<(String, Option<&crate::resolutions::ResolutionRow>)> =
                Vec::new();
            if let Some(generation) = generation {
                if let Some(table) = resolutions.table(&placement.source.doc_id, generation) {
                    for item in &attached {
                        if let Some(anchor) = item.leader.and_then(|leader| leader.anchor) {
                            note_answers.push((
                                anchor.r#ref.clone(),
                                table.row(&anchor.r#ref, anchor.instance.as_deref()),
                            ));
                        }
                    }
                }
            }
            let notes_input = NotesInput {
                version: RENDER_VERSION,
                id: &placement.id,
                origin: placement.origin_on_sheet,
                paper_height,
                projection_rev: slot.map(|s| s.content_rev),
                generation,
                used_fallback,
                at: placement.at,
                scale: placement.scale,
                line_options: placement.options,
                items: attached.clone(),
                marks: marks.marks,
                label: label.as_ref(),
                answers: note_answers,
            };
            let notes_rev = rev_of(&notes_input);
            let notes = match self.notes.get(&placement.id) {
                Some(cached) if cached.rev == notes_rev => cached.value.clone(),
                _ => {
                    let mut derived = note::view_items(
                        placement,
                        &attached,
                        slot.map(|s| &s.projection),
                        generation,
                        resolutions,
                    );
                    if !marks.borders.is_empty() {
                        let mut primitives = marks.borders;
                        primitives.append(&mut derived.primitives);
                        derived.primitives = primitives;
                    }
                    derived.primitives.extend(marks.primitives);
                    derived.picks.extend(marks.picks);
                    derived.grabs.extend(marks.grabs);
                    if let Some(label) = &label {
                        note::push_view_label(&mut derived, doc, placement, label);
                    }
                    let derived = Arc::new(derived);
                    self.notes.insert(
                        placement.id.clone(),
                        Cached {
                            rev: notes_rev,
                            value: derived.clone(),
                        },
                    );
                    derived
                }
            };

            let attached_dimensions = view_dimension_inputs(doc, &placement.id);
            let attached_centre_marks = view_centre_mark_inputs(doc, &placement.id);
            let mut answers: Vec<(String, Option<&crate::resolutions::ResolutionRow>)> = Vec::new();
            if let Some(generation) = generation {
                if let Some(table) = resolutions.table(&placement.source.doc_id, generation) {
                    for input in &attached_dimensions {
                        let mut anchors = vec![&input.dimension.a];
                        anchors.extend(input.dimension.b.iter());
                        for anchor in anchors {
                            answers.push((
                                anchor.r#ref.clone(),
                                table.row(&anchor.r#ref, anchor.instance.as_deref()),
                            ));
                        }
                    }
                    for input in &attached_centre_marks {
                        let anchor = &input.centre_mark.anchor;
                        answers.push((
                            anchor.r#ref.clone(),
                            table.row(&anchor.r#ref, anchor.instance.as_deref()),
                        ));
                    }
                }
            }
            let cut_depth = cut_depth_by_view.get(&placement.projection_view).copied();
            let dimensions_input = DimensionsInput {
                version: RENDER_VERSION,
                id: &placement.id,
                frame: request_frame(placement.frame),
                cut_depth,
                origin: placement.origin_on_sheet,
                paper_height,
                projection_rev: slot.map(|slot| slot.content_rev),
                generation,
                used_fallback,
                at: placement.at,
                scale: placement.scale,
                bodies: placement.bodies.clone(),
                instances: placement.instances.clone(),
                unit: unit_str(
                    doc.length_unit
                        .unwrap_or(crate::doc::features::LengthUnit::Mm),
                ),
                view_label: doc.label_for(&placement.id),
                dimensions: attached_dimensions,
                centre_marks: attached_centre_marks,
                answers,
            };
            let dimensions_rev = rev_of(&dimensions_input);
            let dimensions = match self.dimensions.get(&placement.id) {
                Some(cached) if cached.rev == dimensions_rev => cached.value.clone(),
                _ => {
                    let derived = Arc::new(derive::view_dimensions(
                        doc,
                        placement,
                        slot.map(|slot| &slot.projection),
                        generation,
                        cut_depth,
                        resolutions,
                        doc.length_unit
                            .unwrap_or(crate::doc::features::LengthUnit::Mm),
                        &self.last_good,
                    ));
                    self.last_good.record(doc, &derived.measured);
                    self.dimensions.insert(
                        placement.id.clone(),
                        Cached {
                            rev: dimensions_rev,
                            value: derived.clone(),
                        },
                    );
                    derived
                }
            };
            // A lost annotation shows a state the inputs above do not name, so
            // the published revision covers it too.
            let dimensions_rev = if dimensions.recalled.is_empty() {
                dimensions_rev
            } else {
                rev_of(&(dimensions_rev, &dimensions.recalled))
            };

            for (pick, target) in &geometry.picks {
                merge_pick(&mut picks, pick.clone(), target.clone());
            }
            for (pick, target) in &notes.picks {
                merge_pick(&mut picks, pick.clone(), target.clone());
            }
            for (pick, target) in &dimensions.picks {
                merge_pick(&mut picks, pick.clone(), target.clone());
            }
            live_views.insert(placement.id.clone());

            views.push(ViewModel {
                id: placement.id.clone(),
                sheet: placement.sheet.clone(),
                paper_height,
                placement: placement.clone(),
                geometry,
                notes,
                dimensions,
                geometry_rev,
                notes_rev,
                dimensions_rev,
            });
        }

        let mut sheets = Vec::new();
        for feature in &doc.features {
            let DrawingFeature::Sheet { id, sheet, .. } = feature else {
                continue;
            };
            let Some(paper) = sheet::paper_of(sheet, &crate::context::DrawingContext::standard())
            else {
                continue;
            };
            let (number, count) = sheet::sheet_number(doc, id).unwrap_or((1, 1));
            let attached = attached_items(doc, true, id);
            let input = SheetInput {
                version: RENDER_VERSION,
                id,
                sheet,
                angle,
                paper,
                number,
                count,
                items: attached.clone(),
            };
            let rev = rev_of(&input);
            let model = match self.sheets.get(id) {
                Some(cached) if cached.rev == rev => cached.value.clone(),
                _ => {
                    let context = derive::SheetContext {
                        id,
                        sheet,
                        angle,
                        paper,
                        number,
                        count,
                        rev,
                        items: &attached,
                    };
                    let model = Arc::new(derive::sheet_model(&context));
                    self.sheets.insert(
                        id.clone(),
                        Cached {
                            rev,
                            value: model.clone(),
                        },
                    );
                    model
                }
            };
            for (pick, target) in &model.picks {
                merge_pick(&mut picks, pick.clone(), target.clone());
            }
            live_sheets.insert(id.clone());
            sheets.push((*model).clone());
        }

        // Groups follow the document log: a sheet, then each of its views with
        // the view's annotation group beside it.
        let sheet_index: HashMap<&str, usize> = sheets
            .iter()
            .enumerate()
            .map(|(index, sheet)| (sheet.id.as_str(), index))
            .collect();
        let view_index: HashMap<&str, usize> = views
            .iter()
            .enumerate()
            .map(|(index, view)| (view.id.as_str(), index))
            .collect();
        for feature in &doc.features {
            match feature {
                DrawingFeature::Sheet { id, .. } => {
                    if let Some(index) = sheet_index.get(id.as_str()) {
                        groups.push(GroupRef::Sheet(*index));
                    }
                }
                DrawingFeature::BaseView { id, .. }
                | DrawingFeature::ProjectedView { id, .. }
                | DrawingFeature::SectionView { id, .. }
                | DrawingFeature::DetailView { id, .. } => {
                    if let Some(index) = view_index.get(id.as_str()) {
                        groups.push(GroupRef::Geometry(*index));
                        groups.push(GroupRef::Notes(*index));
                        groups.push(GroupRef::Dimensions(*index));
                    }
                }
                DrawingFeature::Note { .. }
                | DrawingFeature::Text { .. }
                | DrawingFeature::Dimension { .. }
                | DrawingFeature::LocalCut { .. }
                | DrawingFeature::CentreMark { .. } => {}
            }
        }

        // A group's place in document order: sheets before their views. The
        // document log puts sheets first, so the two passes above already do.
        self.geometry.retain(|key, _| live_views.contains(key));
        self.notes.retain(|key, _| live_views.contains(key));
        self.dimensions.retain(|key, _| live_views.contains(key));
        self.sheets.retain(|key, _| live_sheets.contains(key));

        let dimension_reports: Vec<DimensionReport> = views
            .iter()
            .flat_map(|view| view.dimensions.reports.iter().cloned())
            .collect();
        let centre_mark_reports: Vec<CentreMarkReport> = views
            .iter()
            .flat_map(|view| view.dimensions.centre_mark_reports.iter().cloned())
            .collect();
        let derived_note_reports: HashMap<&str, NoteReport> = views
            .iter()
            .flat_map(|view| view.notes.reports.iter())
            .map(|report| (report.id.as_str(), report.clone()))
            .collect();
        // A sheet note's tip is free and simply ok; view notes take the
        // derived report so the measure rows stay in document order.
        let note_reports: Vec<NoteReport> = doc
            .features
            .iter()
            .filter_map(|feature| match feature {
                DrawingFeature::Note { id, note, .. } => Some(
                    derived_note_reports
                        .get(id.as_str())
                        .cloned()
                        .unwrap_or(NoteReport {
                            id: id.clone(),
                            view: match &note.attach {
                                crate::doc::features::NoteAttach::View(view) => {
                                    Some(view.target().to_string())
                                }
                                crate::doc::features::NoteAttach::Sheet(_) => None,
                            },
                            status: "ok",
                            message: None,
                            styles: note.leader_styles(),
                        }),
                ),
                _ => None,
            })
            .collect();

        let mut statuses = Vec::new();
        for feature in &doc.features {
            let status = match feature {
                DrawingFeature::Sheet { id, .. } | DrawingFeature::Text { id, .. } => {
                    FeatureStatus {
                        id: id.clone(),
                        kind: feature.kind_name(),
                        status: "ok",
                        message: None,
                    }
                }
                DrawingFeature::BaseView { id, .. }
                | DrawingFeature::ProjectedView { id, .. }
                | DrawingFeature::SectionView { id, .. }
                | DrawingFeature::DetailView { id, .. } => {
                    let view_status = views
                        .iter()
                        .find(|view| view.id == *id)
                        .map(|view| view.geometry.status)
                        .unwrap_or(ViewStatus::Ok);
                    let drops = views
                        .iter()
                        .find(|view| view.id == *id)
                        .map(|view| view.geometry.drops)
                        .unwrap_or_default();
                    let lost = lost_sections
                        .get(id)
                        .copied()
                        .or(emptied.contains(id).then_some(section_ends::NOTHING_LEFT));
                    let messages: Vec<String> = lost
                        .or(view_status.message())
                        .map(|message| message.to_string())
                        .into_iter()
                        .chain(drops.messages())
                        .collect();
                    FeatureStatus {
                        id: id.clone(),
                        kind: feature.kind_name(),
                        status: if lost.is_some() {
                            "error"
                        } else {
                            view_status.status_str()
                        },
                        message: (!messages.is_empty()).then(|| messages.join("; ")),
                    }
                }
                DrawingFeature::LocalCut { id, .. } => FeatureStatus {
                    id: id.clone(),
                    kind: "local_cut",
                    status: "ok",
                    message: None,
                },
                DrawingFeature::Note { id, .. } => {
                    let report = note_reports.iter().find(|report| report.id == *id);
                    FeatureStatus {
                        id: id.clone(),
                        kind: "note",
                        status: report.map(|report| report.status).unwrap_or("ok"),
                        message: report.and_then(|report| report.message.clone()),
                    }
                }
                DrawingFeature::Dimension { id, .. } => {
                    let report = dimension_reports.iter().find(|report| report.id == *id);
                    FeatureStatus {
                        id: id.clone(),
                        kind: "dimension",
                        status: report.map(|report| report.status).unwrap_or("ok"),
                        message: report.and_then(|report| report.message.clone()),
                    }
                }
                DrawingFeature::CentreMark { id, .. } => {
                    let report = centre_mark_reports.iter().find(|report| report.id == *id);
                    FeatureStatus {
                        id: id.clone(),
                        kind: "centre_mark",
                        status: report.map(|report| report.status).unwrap_or("ok"),
                        message: report.and_then(|report| report.message.clone()),
                    }
                }
            };
            statuses.push(status);
        }

        self.last = DrawingModel {
            views,
            sheets,
            groups,
            picks,
            statuses,
            dimension_reports,
            centre_mark_reports,
            note_reports,
        };
    }

    pub fn model(&self) -> &DrawingModel {
        &self.last
    }

    /// The status JSON rows, one per feature.
    pub fn status_json(&self) -> String {
        serde_json::to_string(&self.last.statuses).expect("the status rows serialise")
    }

    /// Every render group, interactive or plain. The group cache keeps a view's
    /// SVG when its revision did not move.
    pub fn render(&mut self, mode: SvgMode) -> Vec<RenderGroup> {
        let styles = style::table();
        let mut out = Vec::new();
        for group in &self.last.groups {
            let Some((key, rev, primitives, height)) = self.group_data(*group) else {
                continue;
            };
            let cache_key = format!("{mode:?}:{key}");
            let svg = match self.groups.get(&cache_key) {
                Some(cached) if cached.rev == rev => cached.value.clone(),
                _ => {
                    let text = svg::write_group(&key, height, primitives, &styles, mode);
                    self.groups.insert(
                        cache_key.clone(),
                        CachedText {
                            rev,
                            value: text.clone(),
                        },
                    );
                    text
                }
            };
            out.push(RenderGroup {
                key,
                rev: rev.to_string(),
                svg,
            });
        }
        let live: HashSet<String> = out
            .iter()
            .map(|group| format!("{mode:?}:{}", group.key))
            .collect();
        self.groups.retain(|key, _| live.contains(key));
        out
    }

    fn group_data(&self, group: GroupRef) -> Option<(String, u64, &[Primitive], f64)> {
        match group {
            GroupRef::Sheet(index) => {
                let sheet = self.last.sheets.get(index)?;
                Some((
                    format!("sheet:{}", sheet.id),
                    sheet.rev,
                    &sheet.primitives,
                    sheet.paper[1],
                ))
            }
            GroupRef::Geometry(index) => {
                let view = self.last.views.get(index)?;
                Some((
                    format!("view:{}", view.id),
                    view.geometry_rev,
                    &view.geometry.primitives,
                    view.paper_height,
                ))
            }
            GroupRef::Notes(index) => {
                let view = self.last.views.get(index)?;
                Some((
                    format!("annotations:{}", view.id),
                    view.notes_rev,
                    &view.notes.primitives,
                    view.paper_height,
                ))
            }
            GroupRef::Dimensions(index) => {
                let view = self.last.views.get(index)?;
                Some((
                    format!("dimensions:{}", view.id),
                    view.dimensions_rev,
                    &view.dimensions.primitives,
                    view.paper_height,
                ))
            }
        }
    }

    /// Every dimension row: value, text and status, in document order.
    pub fn dimension_json(&self) -> String {
        serde_json::to_string(&self.last.dimension_reports).expect("the dimension rows serialise")
    }

    /// Every centre mark's status, in document order.
    pub fn centre_mark_json(&self) -> String {
        serde_json::to_string(&self.last.centre_mark_reports)
            .expect("the centre mark rows serialise")
    }

    /// Every note's leader status, in document order.
    pub fn note_json(&self) -> String {
        serde_json::to_string(&self.last.note_reports).expect("the note rows serialise")
    }

    /// What an export of `sheet` (every sheet when absent) says about the
    /// annotations it prints without a current measurement, keeping to `layers`
    /// when they are filtered.
    pub fn export_notes(&self, sheet: Option<&str>, layers: Option<&[String]>) -> Vec<String> {
        self.last
            .views
            .iter()
            .filter(|view| sheet.is_none_or(|sheet| view.sheet == sheet))
            .flat_map(|view| &view.dimensions.export_notes)
            .filter(|note| {
                layers.is_none_or(|names| {
                    note.layers
                        .iter()
                        .any(|layer| names.iter().any(|name| name.eq_ignore_ascii_case(layer)))
                })
            })
            .map(|note| note.text.clone())
            .collect()
    }

    /// One sheet as a complete standalone SVG.
    pub fn export_sheet(&self, sheet_id: &str) -> Option<String> {
        let styles = style::table();
        let sheet = self.last.sheets.iter().find(|sheet| sheet.id == sheet_id)?;
        let mut groups = Vec::new();
        groups.push(svg::Group {
            key: "sheet",
            primitives: &sheet.primitives,
        });
        for view in self.last.views.iter().filter(|view| view.sheet == sheet_id) {
            groups.push(svg::Group {
                key: "view",
                primitives: &view.geometry.primitives,
            });
            groups.push(svg::Group {
                key: "annotations",
                primitives: &view.notes.primitives,
            });
            if !view.dimensions.primitives.is_empty() {
                groups.push(svg::Group {
                    key: "dimensions",
                    primitives: &view.dimensions.primitives,
                });
            }
        }
        Some(svg::write_svg(
            sheet.paper,
            &groups,
            &styles,
            SvgMode::Export,
        ))
    }

    /// Every sheet as a PDF page in document order, None without a sheet.
    /// `title` goes to the info dictionary; the engine reads it from the first
    /// sheet's title block.
    pub fn export_pdf(&self, title: &str) -> Option<PdfExport> {
        if self.last.sheets.is_empty() {
            return None;
        }
        let styles = style::table();
        let pages: Vec<pdf::Page> = self
            .last
            .sheets
            .iter()
            .map(|sheet| pdf::Page {
                label: sheet.id.clone(),
                size_mm: sheet.paper,
                primitives: sheet_primitives(&self.last, sheet),
            })
            .collect();
        Some(pdf::write_pdf(&pages, &styles, title))
    }

    /// One sheet as AC1015 DXF in paper millimetres. `layers` keeps only the
    /// named layers when a caller needs a profile importable round trip.
    pub fn export_dxf(&self, sheet_id: &str, layers: Option<&[String]>) -> Option<Vec<u8>> {
        let styles = style::table();
        let sheet = self.last.sheets.iter().find(|sheet| sheet.id == sheet_id)?;
        let drawing = Drawing::with_layers(
            Unit::Millimetre,
            sheet_primitives(&self.last, sheet),
            style::LAYERS,
        )
        .with_styles(styles)
        .with_paper(sheet.paper);
        Some(dxf::write_dxf_filtered(&drawing, layers).into_bytes())
    }
}

/// Every primitive of one sheet in draw order: the sheet frame and title block,
/// then each view's geometry, notes and dimensions.
fn sheet_primitives(model: &DrawingModel, sheet: &SheetModel) -> Vec<Primitive> {
    let mut out = Vec::new();
    out.extend(sheet.primitives.iter().cloned());
    for view in model.views.iter().filter(|view| view.sheet == sheet.id) {
        out.extend(view.geometry.primitives.iter().cloned());
        out.extend(view.notes.primitives.iter().cloned());
        out.extend(view.dimensions.primitives.iter().cloned());
    }
    out
}

fn merge_pick(picks: &mut HashMap<String, PickTarget>, key: String, target: PickTarget) {
    match (picks.get_mut(&key), target) {
        (Some(PickTarget::Outline { bbox, .. }), PickTarget::Outline { bbox: extra, .. }) => {
            bbox.include(extra.min);
            bbox.include(extra.max);
        }
        (_, target) => {
            picks.insert(key, target);
        }
    }
}

fn sheet_paper_height(doc: &DrawingDoc, sheet_id: &str) -> Option<f64> {
    let Some(DrawingFeature::Sheet { sheet, .. }) = doc.feature(sheet_id) else {
        return None;
    };
    sheet::paper_of(sheet, &crate::context::DrawingContext::standard()).map(|paper| paper[1])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{
        Anchor, AnchorRole, BaseViewDef, DrawingFeature, NamedView, SectionLine, SectionViewDef,
        Side, SourceKind, SourceRef, ViewOrientation,
    };
    use crate::doc::refs::Ref;
    use crate::projection::{Body, Curve2d, FaceRow, Frame, Projection, Segment, SurfaceFacts};
    use crate::resolutions::{ResolutionRow, ResolutionStatus};

    fn projection(axis_origin: [f64; 3]) -> Projection {
        Projection {
            version: crate::projection::DVP_VERSION,
            unit_to_mm: 1.0,
            frame: Frame {
                origin: [0.0, 0.0, 0.0],
                dir: [0.0, 0.0, -1.0],
                x_dir: [1.0, 0.0, 0.0],
            },
            strings: vec!["body".to_string(), "q-axis".to_string()],
            bodies: vec![Body {
                id: 0,
                instance_path: None,
            }],
            edges: Vec::new(),
            vertices: Vec::new(),
            faces: vec![FaceRow {
                body: 0,
                query: 1,
                facts: SurfaceFacts::Cylinder {
                    origin: axis_origin,
                    axis: [0.0, 0.0, 1.0],
                    radius: 4.0,
                },
            }],
            segments: vec![
                Segment {
                    class: 1,
                    source_kind: 1,
                    source: 0,
                    curve: Curve2d::Line {
                        p0: [0.0, 0.0],
                        p1: [40.0, 0.0],
                    },
                },
                Segment {
                    class: 1,
                    source_kind: 1,
                    source: 0,
                    curve: Curve2d::Line {
                        p0: [40.0, 0.0],
                        p1: [40.0, 30.0],
                    },
                },
                Segment {
                    class: 1,
                    source_kind: 1,
                    source: 0,
                    curve: Curve2d::Line {
                        p0: [40.0, 30.0],
                        p1: [0.0, 30.0],
                    },
                },
                Segment {
                    class: 1,
                    source_kind: 1,
                    source: 0,
                    curve: Curve2d::Line {
                        p0: [0.0, 30.0],
                        p1: [0.0, 0.0],
                    },
                },
            ],
            regions: Vec::new(),
            threads: Vec::new(),
            depth_extent: None,
            hlr_ms: 0.0,
        }
    }

    fn drawing(line: SectionLine) -> DrawingDoc {
        let mut doc = DrawingDoc::new_default();
        doc.features.push(DrawingFeature::BaseView {
            id: "v1".to_string(),
            label: None,
            visible: None,
            base_view: BaseViewDef {
                sheet: Ref::new("s1"),
                source: SourceRef {
                    doc_id: "part-demo".to_string(),
                    kind: SourceKind::Part,
                },
                orientation: ViewOrientation::Named {
                    named: NamedView::Front,
                },
                scale: None,
                at: [100.0, 100.0],
                label_offset: None,
                hidden_lines: None,
                tangent_edges: None,
                algo: None,
                bodies: None,
                _legacy_centre_marks: None,
                instances: None,
            },
        });
        doc.features.push(DrawingFeature::SectionView {
            id: "v2".to_string(),
            label: None,
            visible: None,
            section_view: SectionViewDef {
                parent: Ref::new("v1"),
                line,
                from: Side::Right,
                offset: 60.0,
                letter: Some("A".to_string()),
                hidden_lines: None,
                uncut: None,
                ends: None,
                at: None,
                label_offset: None,
                line_labels: None,
                last: None,
            },
        });
        doc
    }

    fn through() -> SectionLine {
        SectionLine::Through {
            orientation: crate::doc::features::LineOrientation::Vertical,
            anchor: Anchor {
                r#ref: "q-axis".to_string(),
                role: AnchorRole::Axis,
                instance: None,
            },
        }
    }

    fn resolutions() -> ResolutionStore {
        let mut store = ResolutionStore::default();
        store.merge(
            "part-demo",
            "g1",
            [ResolutionRow {
                query: "q-axis".to_string(),
                status: ResolutionStatus::Resolved,
                minted: Some("q-axis".to_string()),
                instance: None,
                message: None,
            }],
        );
        store
    }

    fn section_origin(doc: &DrawingDoc, projection: Projection) -> [f64; 3] {
        let resolutions = resolutions();
        let mut store = ProjectionStore::default();
        store.insert_decoded("v1", "parent-key", "g1", projection);
        let requests = projection_requests_with_store(doc, &store, &resolutions);
        requests
            .into_iter()
            .find(|request| request.view == "v2")
            .and_then(|request| request.section)
            .expect("the section request")
            .origin
    }

    #[test]
    fn a_through_line_follows_its_anchor_and_an_at_line_stays() {
        let doc = drawing(through());
        let first = section_origin(&doc, projection([20.0, 15.0, 0.0]));
        assert!((first[0] - 20.0).abs() <= 1e-9, "{first:?}");
        let moved = section_origin(&doc, projection([24.0, 18.0, 0.0]));
        assert!(
            (moved[0] - 24.0).abs() <= 1e-9,
            "the plane follows: {moved:?}"
        );

        let fixed = SectionLine::At {
            orientation: crate::doc::features::LineOrientation::Vertical,
            position: 0.0,
        };
        let doc = drawing(fixed);
        let first = section_origin(&doc, projection([20.0, 15.0, 0.0]));
        let moved = section_origin(&doc, projection([24.0, 18.0, 0.0]));
        assert!((first[0] - 20.0).abs() <= 1e-9, "{first:?}");
        assert!(
            (moved[0] - 20.0).abs() <= 1e-9,
            "the plane stays: {moved:?}"
        );
    }

    #[test]
    fn a_section_request_carries_the_viewer_normal_and_no_detail_request() {
        let mut doc = drawing(through());
        let resolutions = resolutions();
        let mut store = ProjectionStore::default();
        store.insert_decoded("v1", "parent-key", "g1", projection([20.0, 15.0, 0.0]));
        doc.features.push(DrawingFeature::DetailView {
            id: "d1".to_string(),
            label: None,
            visible: None,
            detail_view: crate::doc::features::DetailViewDef {
                parent: Ref::new("v1"),
                center: [0.0, 0.0],
                radius: 10.0,
                scale: crate::doc::features::Ratio(5, 1),
                sheet: Ref::new("s1"),
                at: [300.0, 100.0],
                label_offset: None,
                circle_label: None,
                letter: Some("B".to_string()),
            },
        });
        let requests = projection_requests_with_store(&doc, &store, &resolutions);
        assert!(!requests.iter().any(|request| request.view == "d1"));
        let section = requests
            .iter()
            .find(|request| request.view == "v2")
            .expect("the section");
        assert_eq!(
            section.section.as_ref().expect("a cut plane").normal,
            [1.0, 0.0, 0.0]
        );
        assert!(section.anchors.contains(&RequestAnchor {
            query: "q-axis".to_string(),
            instance: None,
        }));
    }

    #[test]
    fn a_section_key_hashes_its_wave() {
        let doc = drawing(through());
        let placement = plan_views(&doc, &HashMap::new())
            .into_iter()
            .find(|placement| placement.id == "v2")
            .expect("the section is placed");
        let piece = [[0.0, 0.5], [1.0, 0.5], [2.0, -0.5], [3.0, -0.5]];
        let mut section = SectionRequest {
            origin: [0.0, 0.0, 0.0],
            normal: [1.0, 0.0, 0.0],
            uncut: Vec::new(),
            ends: Some(EndsRequest {
                axis: 1,
                start: Some(0.0),
                end: None,
                wave: vec![piece],
            }),
        };
        let key = view_key(&placement, Some(&section), false, &[]);
        let mut changed = piece;
        changed[0][1] += 0.1;
        section.ends.as_mut().expect("ends").wave[0] = changed;
        let changed_key = view_key(&placement, Some(&section), false, &[]);
        assert_ne!(key, changed_key, "the key hashes the wave");
    }

    #[test]
    fn the_drop_message_names_the_lost_lines_and_the_reason() {
        let three = RenderDrops {
            style: 2,
            pick: 1,
            body: 3,
            unhatched: 0,
        };
        assert_eq!(
            three.lost(),
            3,
            "the body filter is the author's own choice"
        );
        assert_eq!(
            dropped_message(three),
            "3 visible lines not drawn (2 by line style, 1 with no pick)"
        );
        let one = RenderDrops {
            style: 1,
            pick: 0,
            body: 0,
            unhatched: 0,
        };
        assert_eq!(
            dropped_message(one),
            "1 visible line not drawn (1 by line style, 0 with no pick)"
        );
        assert!(RenderDrops::default().is_empty());
        assert!(RenderDrops::default().messages().is_empty());
    }

    #[test]
    fn an_open_cut_face_is_named_beside_the_lost_lines() {
        let open = RenderDrops {
            unhatched: 1,
            ..Default::default()
        };
        assert!(!open.is_empty());
        assert_eq!(
            open.messages(),
            ["1 cut face not hatched, the outline is open"]
        );
        let both = RenderDrops {
            pick: 1,
            unhatched: 2,
            ..Default::default()
        };
        assert_eq!(
            both.messages(),
            [
                "1 visible line not drawn (0 by line style, 1 with no pick)",
                "2 cut faces not hatched, the outline is open"
            ]
        );
    }
}
