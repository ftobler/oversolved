//! Deriving the render model: placement, styled primitives, picks and groups.
//!
//! Nothing derived is stored in the document (architecture R2). One model feeds
//! the canvas groups and the SVG export (R6). The engine that owns the document
//! holds a [`Deriver`] and calls [`Deriver::update`] after every version change;
//! per-view geometry and annotation groups are reused when their inputs and
//! projection bytes did not move.

mod derive;

pub use export_2d::svg::Mode as SvgMode;

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Arc;

use export_2d::{svg, Primitive};
use serde::Serialize;
use serde_json::Value;

use crate::doc::features::{DrawingFeature, ProjectionAngle, SourceRef, Standard, TangentEdges};
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::{plan_views, Placement};
use crate::projection::{decode, DecodeError, Frame as DvpFrame, Projection};
use crate::resolutions::ResolutionStore;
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
    /// Opaque anchor queries; empty until step 8.
    pub anchors: Vec<String>,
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
}

fn request_key(source: &SourceRef, frame: RequestFrameOut, options: RequestOptions) -> String {
    doc_core::hash::doc_hash_of(&KeyInput {
        source,
        frame,
        options,
    })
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

/// Every visible view's request, in document order.
pub fn projection_requests(doc: &DrawingDoc) -> Vec<ProjectionRequest> {
    let empty: HashMap<String, &Projection> = HashMap::new();
    plan_views(doc, &empty)
        .into_iter()
        .map(|placement| {
            let frame = request_frame(placement.frame);
            let options = request_options(&placement);
            ProjectionRequest {
                key: request_key(&placement.source, frame, options),
                view: placement.id.clone(),
                source: placement.source.clone(),
                frame,
                options,
                anchors: Vec::new(),
            }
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
}

/// The projections the engine holds. A view may keep drawing its last
/// projection while a newer request is pending, so a slot's key need not be the
/// view's current one.
#[derive(Clone, Debug, Default)]
pub struct ProjectionStore {
    slots: Vec<ProjectionSlot>,
    key_view: HashMap<String, String>,
    latest: HashMap<String, usize>,
}

impl ProjectionStore {
    /// Record the key of every request, so `set_projection` can name the view.
    pub fn note_requests(&mut self, requests: &[ProjectionRequest]) {
        for request in requests {
            self.key_view
                .insert(request.key.clone(), request.view.clone());
        }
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
        };
        match self.slots.iter().position(|s| s.key == key) {
            Some(index) => {
                self.slots[index] = slot;
                self.latest.insert(view, index);
            }
            None => {
                self.slots.push(slot);
                let index = self.slots.len() - 1;
                self.latest.insert(view, index);
            }
        }
        Ok(())
    }

    pub fn forget(&mut self, key: &str) {
        if let Some(index) = self.slots.iter().position(|s| s.key == key) {
            self.slots.remove(index);
            self.latest.clear();
            for (slot_index, slot) in self.slots.iter().enumerate() {
                self.latest.insert(slot.view.clone(), slot_index);
            }
        }
    }

    /// The view's current-key projection, else the last one it had.
    pub fn for_view(&self, view: &str, current_key: &str) -> Option<&ProjectionSlot> {
        if let Some(slot) = self.slots.iter().find(|s| s.key == current_key) {
            return Some(slot);
        }
        self.latest
            .get(view)
            .and_then(|index| self.slots.get(*index))
    }

    /// The generation of the view's current-key projection only; a fallback's
    /// older generation never resolves an anchor.
    pub fn current_generation<'a>(&'a self, current_key: &str) -> Option<&'a str> {
        self.slots
            .iter()
            .find(|s| s.key == current_key)
            .map(|s| s.generation.as_str())
    }

    pub fn slots(&self) -> &[ProjectionSlot] {
        &self.slots
    }
}

/// What a pick id means. The id itself is opaque to TS; this is the engine's
/// answer.
#[derive(Clone, Debug, PartialEq)]
pub enum PickTarget {
    Edge {
        view: String,
        minted: String,
    },
    Outline {
        view: String,
        face: String,
        index: u32,
        bbox: crate::layout::Bbox,
    },
    View {
        view: String,
    },
    Note {
        feature: String,
    },
    Title {
        sheet: String,
        field: String,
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

/// One feature's status row.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FeatureStatus {
    pub id: String,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<&'static str>,
}

#[derive(Clone, Debug)]
pub struct DerivedGeometry {
    pub primitives: Vec<Primitive>,
    pub status: ViewStatus,
    pub picks: Vec<(String, PickTarget)>,
}

#[derive(Clone, Debug, Default)]
pub struct DerivedNotes {
    pub primitives: Vec<Primitive>,
    pub picks: Vec<(String, PickTarget)>,
}

#[derive(Clone, Debug)]
pub struct SheetModel {
    pub id: String,
    pub layout: SheetLayout,
    pub paper: [f64; 2],
    pub primitives: Vec<Primitive>,
    pub picks: Vec<(String, PickTarget)>,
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
    pub geometry_rev: u64,
    pub notes_rev: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroupRef {
    Sheet(usize),
    Geometry(usize),
    Notes(usize),
}

/// The whole derived drawing: views, sheets, the pick registry and statuses.
#[derive(Clone, Debug, Default)]
pub struct DrawingModel {
    pub standard: Option<Standard>,
    pub views: Vec<ViewModel>,
    pub sheets: Vec<SheetModel>,
    pub groups: Vec<GroupRef>,
    pub picks: HashMap<String, PickTarget>,
    pub statuses: Vec<FeatureStatus>,
}

impl DrawingModel {
    /// The JSON answer for one pick id, or `None` when the id is not a current
    /// render's pick.
    pub fn pick_info(&self, pick: &str) -> Option<Value> {
        let target = self.picks.get(pick)?;
        let info = match target {
            PickTarget::Edge { view, minted } => PickInfo::new("edge")
                .view(view.clone())
                .minted(minted.clone()),
            PickTarget::Outline {
                view, face, bbox, ..
            } => {
                let extreme = self.outline_extreme(view, face, *bbox);
                PickInfo::new("outline")
                    .view(view.clone())
                    .minted(face.clone())
                    .face(face.clone())
                    .extreme(extreme)
            }
            PickTarget::View { view } => PickInfo::new("view").view(view.clone()),
            PickTarget::Note { feature } => PickInfo::new("note").feature(feature.clone()),
            PickTarget::Title { sheet, field } => PickInfo::new("title")
                .feature(sheet.clone())
                .field(field.clone()),
        };
        serde_json::to_value(info).ok()
    }

    /// Which side of the face's outline pieces this piece is extreme on, if
    /// any. A lone piece is extreme on all four; the first axis wins.
    fn outline_extreme(&self, view: &str, face: &str, bbox: crate::layout::Bbox) -> Option<String> {
        let siblings: Vec<crate::layout::Bbox> = self
            .picks
            .values()
            .filter_map(|target| match target {
                PickTarget::Outline {
                    view: other_view,
                    face: other_face,
                    bbox,
                    ..
                } if other_view == view && other_face == face => Some(*bbox),
                _ => None,
            })
            .collect();
        let min_x = siblings
            .iter()
            .map(|b| b.min[0])
            .fold(f64::INFINITY, f64::min);
        let max_x = siblings
            .iter()
            .map(|b| b.max[0])
            .fold(f64::NEG_INFINITY, f64::max);
        let min_y = siblings
            .iter()
            .map(|b| b.min[1])
            .fold(f64::INFINITY, f64::min);
        let max_y = siblings
            .iter()
            .map(|b| b.max[1])
            .fold(f64::NEG_INFINITY, f64::max);
        if (bbox.min[0] - min_x).abs() <= 1e-9 {
            Some("x_min".to_string())
        } else if (bbox.max[0] - max_x).abs() <= 1e-9 {
            Some("x_max".to_string())
        } else if (bbox.min[1] - min_y).abs() <= 1e-9 {
            Some("y_min".to_string())
        } else if (bbox.max[1] - max_y).abs() <= 1e-9 {
            Some("y_max".to_string())
        } else {
            None
        }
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
        }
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

    fn extreme(mut self, value: Option<String>) -> Self {
        self.extreme = value;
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
    sheets: HashMap<String, Cached<SheetModel>>,
    groups: HashMap<String, CachedText>,
    last: DrawingModel,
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
    hidden: bool,
    tangent: &'static str,
    algo: &'static str,
    bodies: Option<Vec<String>>,
    standard: &'static str,
}

#[derive(Serialize)]
struct NotesInput<'a> {
    version: &'static str,
    id: &'a str,
    origin: [f64; 2],
    notes: Vec<(&'a str, &'a crate::doc::features::NoteDef)>,
}

#[derive(Serialize)]
struct SheetInput<'a> {
    version: &'static str,
    id: &'a str,
    sheet: &'a crate::doc::features::SheetDef,
    standard: &'static str,
    angle: ProjectionAngle,
    paper: [f64; 2],
    number: usize,
    count: usize,
    notes: Vec<(&'a str, &'a crate::doc::features::NoteDef)>,
}

fn standard_str(standard: Standard) -> &'static str {
    match standard {
        Standard::Iso => "iso",
        Standard::Ansi => "ansi",
    }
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

    /// Rebuild the model, reusing a view's geometry and notes when their inputs
    /// did not move.
    pub fn update(
        &mut self,
        doc: &DrawingDoc,
        store: &mut ProjectionStore,
        _resolutions: &ResolutionStore,
    ) {
        let standard = doc.standard;
        let angle = doc.effective_projection();
        let requests = projection_requests(doc);
        store.note_requests(&requests);
        let key_by_view: HashMap<String, String> = requests
            .into_iter()
            .map(|request| (request.view, request.key))
            .collect();

        let mut projection_map: HashMap<String, &Projection> = HashMap::new();
        for (view, key) in &key_by_view {
            if let Some(slot) = store.for_view(view, key) {
                projection_map.insert(view.clone(), &slot.projection);
            }
        }
        let placements = plan_views(doc, &projection_map);

        let mut views = Vec::with_capacity(placements.len());
        let mut groups = Vec::new();
        let mut picks: HashMap<String, PickTarget> = HashMap::new();
        let mut live_views: HashSet<String> = HashSet::new();
        let mut live_sheets: HashSet<String> = HashSet::new();

        for placement in placements {
            let key = key_by_view.get(&placement.id).cloned().unwrap_or_default();
            let slot = store.for_view(&placement.id, &key);
            let used_fallback = slot.map(|s| s.key != key).unwrap_or(false);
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
                hidden: placement.options.hidden_lines,
                tangent: tangent_str(placement.options.tangent_edges),
                algo: request_options(&placement).algo,
                bodies: placement.bodies.clone(),
                standard: standard_str(standard),
            };
            let geometry_rev = rev_of(&input);
            let geometry = match self.geometry.get(&placement.id) {
                Some(cached) if cached.rev == geometry_rev => cached.value.clone(),
                _ => {
                    let derived = Arc::new(derive::geometry(
                        &placement,
                        slot.map(|s| &s.projection),
                        used_fallback,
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

            let attached: Vec<(&str, &crate::doc::features::NoteDef)> = doc
                .features
                .iter()
                .filter_map(|feature| match feature {
                    DrawingFeature::Note {
                        id, note, visible, ..
                    } if !matches!(visible, Some(false))
                        && !note.attach.is_sheet()
                        && note.attach.target().target() == placement.id =>
                    {
                        Some((id.as_str(), note))
                    }
                    _ => None,
                })
                .collect();
            let notes_input = NotesInput {
                version: RENDER_VERSION,
                id: &placement.id,
                origin: placement.origin_on_sheet,
                notes: attached.clone(),
            };
            let notes_rev = rev_of(&notes_input);
            let notes = match self.notes.get(&placement.id) {
                Some(cached) if cached.rev == notes_rev => cached.value.clone(),
                _ => {
                    let derived = Arc::new(derive::view_notes(&placement, &attached));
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

            for (pick, target) in &geometry.picks {
                merge_pick(&mut picks, pick.clone(), target.clone());
            }
            for (pick, target) in &notes.picks {
                merge_pick(&mut picks, pick.clone(), target.clone());
            }
            live_views.insert(placement.id.clone());

            let paper_height = sheet_paper_height(doc, &placement.sheet).unwrap_or(0.0);
            views.push(ViewModel {
                id: placement.id.clone(),
                sheet: placement.sheet.clone(),
                paper_height,
                placement,
                geometry,
                notes,
                geometry_rev,
                notes_rev,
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
            let attached: Vec<(&str, &crate::doc::features::NoteDef)> = doc
                .features
                .iter()
                .filter_map(|other| match other {
                    DrawingFeature::Note {
                        id: note_id,
                        note,
                        visible,
                        ..
                    } if !matches!(visible, Some(false))
                        && note.attach.is_sheet()
                        && note.attach.target().target() == id =>
                    {
                        Some((note_id.as_str(), note))
                    }
                    _ => None,
                })
                .collect();
            let input = SheetInput {
                version: RENDER_VERSION,
                id,
                sheet,
                standard: standard_str(standard),
                angle,
                paper,
                number,
                count,
                notes: attached.clone(),
            };
            let rev = rev_of(&input);
            let model = match self.sheets.get(id) {
                Some(cached) if cached.rev == rev => cached.value.clone(),
                _ => {
                    let context = derive::SheetContext {
                        id,
                        sheet,
                        standard,
                        angle,
                        paper,
                        number,
                        count,
                        notes: &attached,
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
                DrawingFeature::BaseView { id, .. } | DrawingFeature::ProjectedView { id, .. } => {
                    if let Some(index) = view_index.get(id.as_str()) {
                        groups.push(GroupRef::Geometry(*index));
                        groups.push(GroupRef::Notes(*index));
                    }
                }
                DrawingFeature::Note { .. } => {}
            }
        }

        // A group's place in document order: sheets before their views. The
        // document log puts sheets first, so the two passes above already do.
        self.geometry.retain(|key, _| live_views.contains(key));
        self.notes.retain(|key, _| live_views.contains(key));
        self.sheets.retain(|key, _| live_sheets.contains(key));

        let mut statuses = Vec::new();
        for feature in &doc.features {
            let status = match feature {
                DrawingFeature::Sheet { id, .. } => FeatureStatus {
                    id: id.clone(),
                    status: "ok",
                    message: None,
                },
                DrawingFeature::BaseView { id, .. } | DrawingFeature::ProjectedView { id, .. } => {
                    let view_status = views
                        .iter()
                        .find(|view| view.id == *id)
                        .map(|view| view.geometry.status)
                        .unwrap_or(ViewStatus::Ok);
                    FeatureStatus {
                        id: id.clone(),
                        status: view_status.status_str(),
                        message: view_status.message(),
                    }
                }
                DrawingFeature::Note { id, .. } => FeatureStatus {
                    id: id.clone(),
                    status: "ok",
                    message: None,
                },
            };
            statuses.push(status);
        }

        self.last = DrawingModel {
            standard: Some(standard),
            views,
            sheets,
            groups,
            picks,
            statuses,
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
        let Some(standard) = self.last.standard else {
            return Vec::new();
        };
        let styles = style::table(standard);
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
        }
    }

    /// One sheet as a complete standalone SVG.
    pub fn export_sheet(&self, sheet_id: &str) -> Option<String> {
        let standard = self.last.standard?;
        let styles = style::table(standard);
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
        }
        Some(svg::write_svg(
            sheet.paper,
            &groups,
            &styles,
            SvgMode::Export,
        ))
    }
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
