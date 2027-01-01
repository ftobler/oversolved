//! The drawing engine boundary: one live `DrawingDoc` session behind JSON.
//!
//! The host keeps no second copy of the document. `doc_json` is a read-only
//! snapshot the TypeScript side parses once per version, and every change goes
//! through `execute` or the transaction methods here. The wasm exports in
//! `wasm.rs` are a thin delegate over this module so native `cargo test`
//! exercises the same parse, refusal and version behaviour.

use serde::Serialize;
use serde_json::Value;

use doc_core::document::{Applied, Diagnostic, SkippedFeature};
use doc_core::load;
use doc_core::refusal::{Refusal, RefusalCode};
use doc_core::session::{BeginOptions, Session, TransactionKind};

use drawing_core::annotate::{self, AnchorPredicate};
use drawing_core::context::DrawingContext;
use drawing_core::doc::features::{Anchor, AnchorRole, DrawingFeature};
use drawing_core::doc::DrawingDoc;
use drawing_core::last_good::LastGood;
use drawing_core::mutations::{DimensionField, DrawingMutation};
use drawing_core::render::{Deriver, PickTarget, ProjectionStore, SnapCache, SvgMode};
use drawing_core::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

mod detail_tool;
mod local_cut_tool;
mod section_tool;

type DrawingSession = Session<DrawingDoc, DrawingMutation>;

pub struct DrawingEngine {
    session: DrawingSession,
    /// Decoded projections, keyed by the host's request key.
    projections: ProjectionStore,
    resolutions: ResolutionStore,
    deriver: Deriver,
    /// Cached view layout and measured geometry for dimension text snapping.
    /// Text moves and adds reuse it; anything that can move anchors or views
    /// clears it.
    snap_cache: SnapCache,
    /// The notes of the last vector export: the annotations it printed without
    /// a current measurement and a PDF's outside-WinAnsi substitutions. The
    /// bytes and the notes cross the boundary separately because wasm returns a byte array, not a record.
    export_notes: Vec<String>,
    /// Feature entries a lenient open dropped so the document could open.
    skipped: Vec<SkippedFeature>,
}

/// The thrown open report. A caller can show `message` and inspect `diagnostics`
/// without parsing prose.
#[derive(Serialize)]
struct LoadReport<'a> {
    ok: bool,
    stage: &'a str,
    code: &'a str,
    message: String,
    diagnostics: &'a [Diagnostic],
}

#[derive(Serialize)]
struct AppliedOut<'a> {
    ok: bool,
    created: &'a [String],
    touched: &'a [String],
}

#[derive(Serialize)]
struct FailureOut<'a> {
    ok: bool,
    code: RefusalCode,
    message: &'a str,
}

#[derive(Serialize)]
struct AckOut {
    ok: bool,
}

#[derive(Serialize)]
struct HistoryOut {
    undo: Vec<String>,
    redo: Vec<String>,
}

#[derive(Serialize)]
struct MergedOut {
    ok: bool,
    merged: usize,
}

/// What a canvas click anchors to. `shape` and `point` are absent for an
/// element that projects to no geometry, matching the host's optional fields.
#[derive(Serialize)]
struct AnchorAtOut<'a> {
    anchor: &'a Anchor,
    /// The drawn element the anchor is on, when it is not the one asked about: a
    /// cut edge answers for a line that runs on behind it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pick: Option<String>,
    view: &'a str,
    source: &'a str,
    generation: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    shape: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point: Option<[f64; 2]>,
    /// A face-on circle or arc's radius in sheet millimetres, so the tool can
    /// judge the cursor against the circle's box; `point` is then its centre.
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    /// A whole line's, a straight outline's or cut edge's or a drawn centre
    /// line's two ends in sheet millimetres. All but the centre line and a
    /// `trimmed` cut edge are a one-anchor extent.
    #[serde(skip_serializing_if = "Option::is_none")]
    span: Option<[[f64; 2]; 2]>,
    /// True when `span` is only what the border of a local cut or an end of the
    /// section left of a cut edge: its direction is real and its length is not.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    trimmed: bool,
    /// The anchor a centre-mark tool would store for this click, when the pick
    /// is a face-on circle edge or a side-on cylinder or cone face.
    #[serde(skip_serializing_if = "Option::is_none")]
    centre_mark: Option<Anchor>,
    /// The view's default measuring space, deciding whether a radial tool can
    /// arm from an oblique circle or ellipse arc.
    space_default: &'static str,
    origin: [f64; 2],
}

/// What a note's leader dropped on a pick stores, and where its tip draws.
#[derive(Serialize)]
struct LeaderAtOut<'a> {
    anchor: &'a Anchor,
    view: &'a str,
    source: &'a str,
    generation: &'a str,
    /// The tip in sheet millimetres.
    tip: [f64; 2],
    origin: [f64; 2],
}

/// A picked view element with everything an anchor is read against.
struct PickedElement {
    target: PickTarget,
    view: String,
    placement: drawing_core::layout::Placement,
    source_doc_id: String,
    generation: String,
    projection: drawing_core::projection::Projection,
}

impl DrawingEngine {
    /// Open a drawing from its JSON text. A parse, ladder or validation problem
    /// is an error carrying the `LoadReport` JSON the host shows.
    pub fn open(doc_json: &str, seed: u32) -> Result<Self, String> {
        Self::open_with(doc_json, seed, false)
    }

    /// Open a drawing that refuses strictly by dropping the feature entries the
    /// typed reader cannot accept; `skipped_json` names what was dropped.
    pub fn open_skipping(doc_json: &str, seed: u32) -> Result<Self, String> {
        Self::open_with(doc_json, seed, true)
    }

    fn open_with(doc_json: &str, seed: u32, skip_unreadable: bool) -> Result<Self, String> {
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            load_report(
                "parse",
                "refused",
                format!("the drawing cannot be read: {error}"),
                &[],
            )
        })?;
        let context = DrawingContext::standard();
        let loaded = if skip_unreadable {
            load::load_skipping::<DrawingDoc>(value, &context)
        } else {
            load::load::<DrawingDoc>(value, &context)
        }
        .map_err(|refusal| load_report("ladder", refusal.code.as_str(), refusal.message, &[]))?;
        let mut loaded = loaded;
        if !loaded.diagnostics.is_empty() {
            let message = loaded
                .diagnostics
                .iter()
                .map(|diagnostic| diagnostic.message.clone())
                .collect::<Vec<_>>()
                .join("; ");
            return Err(load_report(
                "validate",
                RefusalCode::Refused.as_str(),
                format!("the drawing cannot be opened: {message}"),
                &loaded.diagnostics,
            ));
        }
        // The session owns the authored document only.
        let last_good = LastGood::take_from(&mut loaded.doc);
        Ok(Self {
            session: Session::new(loaded.doc, context, seed),
            projections: ProjectionStore::default(),
            resolutions: ResolutionStore::default(),
            deriver: Deriver::with_last_good(last_good),
            snap_cache: SnapCache::default(),
            export_notes: Vec::new(),
            skipped: loaded.skipped,
        })
    }

    /// The feature entries a lenient open dropped, as JSON.
    pub fn skipped_json(&self) -> String {
        serde_json::to_string(&self.skipped).expect("a skipped-feature list always serialises")
    }

    pub fn new_default(seed: u32) -> Self {
        Self {
            session: Session::new(DrawingDoc::new_default(), DrawingContext::standard(), seed),
            projections: ProjectionStore::default(),
            resolutions: ResolutionStore::default(),
            deriver: Deriver::new(),
            snap_cache: SnapCache::default(),
            export_notes: Vec::new(),
            skipped: Vec::new(),
        }
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(result) => return result,
        };
        if !keeps_snap_cache(&mutation) {
            self.snap_cache.clear();
        }
        // An ordinary execute is the escape hatch: `Session::execute` commits
        // an open preview first, exactly as `DocSession` does. A gesture uses
        // `preview` instead.
        self.apply(std::slice::from_ref(&mutation), |session| {
            session.execute(&mutation)
        })
    }

    /// Run one change of the session. A dimension that gets a new anchor keeps
    /// the state it was last drawn from.
    fn apply(
        &mut self,
        mutations: &[DrawingMutation],
        change: impl FnOnce(&mut DrawingSession) -> Result<Applied, Refusal>,
    ) -> String {
        let mut repicked: Vec<&str> = mutations.iter().filter_map(repicked_target).collect();
        repicked.sort_unstable();
        repicked.dedup();
        let before = (!repicked.is_empty()).then(|| self.session.doc().clone());
        match change(&mut self.session) {
            Ok(applied) => {
                for id in repicked {
                    if let Some(before) = &before {
                        self.deriver.carry_last_good(before, self.session.doc(), id);
                    }
                }
                applied_json(&applied.created, &applied.touched)
            }
            Err(refusal) => refusal_json(&refusal),
        }
    }

    /// One apply inside the open preview gesture. It records nothing; the
    /// preview's commit banks the whole gesture as one entry, and cancel
    /// rewinds it.
    pub fn preview(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(result) => return result,
        };
        if !keeps_snap_cache(&mutation) {
            self.snap_cache.clear();
        }
        self.apply(std::slice::from_ref(&mutation), |session| {
            session.apply_preview(&mutation)
        })
    }

    pub fn execute_group(&mut self, mutations_json: &str) -> String {
        let mutations: Vec<DrawingMutation> = match serde_json::from_str(mutations_json) {
            Ok(mutations) => mutations,
            Err(error) => {
                return failure(
                    RefusalCode::UnknownMutation,
                    format!("the mutation group cannot be read: {error}"),
                );
            }
        };
        self.snap_cache.clear();
        self.apply(&mutations, |session| session.execute_group(&mutations))
    }

    pub fn undo(&mut self) -> bool {
        self.snap_cache.clear();
        self.session.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.snap_cache.clear();
        self.session.redo()
    }

    pub fn can_undo(&self) -> bool {
        self.session.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.session.can_redo()
    }

    /// Open a transaction and return its id. An unknown kind is a refusal
    /// report rather than a panic.
    pub fn begin(&mut self, kind: &str) -> Result<String, String> {
        let id = match kind {
            "preview" => self.session.begin(TransactionKind::Preview),
            // An edit card folds its field edits into one aggregate entry on
            // commit; Cancel rewinds to the baseline.
            "edit" => self.session.begin_with(
                TransactionKind::Edit,
                BeginOptions {
                    suppressed: true,
                    baseline: None,
                    ..Default::default()
                },
            ),
            other => {
                return Err(failure(
                    RefusalCode::Refused,
                    format!("unknown transaction kind \"{other}\""),
                ));
            }
        };
        id.map_err(|refusal| refusal_json(&refusal))
    }

    pub fn commit(&mut self, id: &str, label: Option<&str>) -> String {
        match self.session.commit(id, label, None) {
            Ok(_) => ack_json(),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn cancel(&mut self, id: &str) -> String {
        self.snap_cache.clear();
        match self.session.cancel(id) {
            Ok(_) => ack_json(),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn version(&self) -> f64 {
        self.session.version() as f64
    }

    pub fn doc_json(&self) -> String {
        serde_json::to_string(self.session.doc()).expect("a drawing document always serialises")
    }

    /// The document as it is saved: the authored one plus what each dimension
    /// and centre mark last measured. Every save path writes this; nothing in
    /// it moves the version or the hash.
    pub fn saved_json(&mut self) -> String {
        self.update_deriver();
        let saved = self.deriver.last_good().merged(self.session.doc());
        serde_json::to_string(&saved).expect("a drawing document always serialises")
    }

    pub fn doc_hash(&self) -> String {
        doc_core::hash::doc_hash_of(self.session.doc())
    }

    pub fn history_json(&self) -> String {
        serde_json::to_string(&HistoryOut {
            undo: self.session.undo_labels(),
            redo: self.session.redo_labels(),
        })
        .expect("the history labels serialise")
    }

    pub fn id_cursor(&self) -> f64 {
        self.session.id_index() as f64
    }

    pub fn reseed(&mut self, seed: u32) {
        self.session.reseed(seed);
    }

    /// Every visible view's projection request, in document order. The engine
    /// learns each key's view here, so `set_projection` can name it.
    pub fn projection_requests(&mut self) -> String {
        let requests = drawing_core::render::projection_requests_recalling(
            self.session.doc(),
            &self.projections,
            &self.resolutions,
            self.deriver.last_good(),
        );
        self.projections.note_requests(&requests);
        serde_json::to_string(&requests).expect("the requests serialise")
    }

    /// Decode and store one projection. A decode error stores nothing; the
    /// previous projection under that key stays in place.
    pub fn set_projection(&mut self, key: &str, generation: &str, bytes: &[u8]) -> String {
        if generation.is_empty() {
            return failure(
                RefusalCode::Refused,
                "the projection needs a generation".to_string(),
            );
        }
        self.snap_cache.clear();
        match self.projections.insert(key, generation, bytes) {
            Ok(()) => ack_json(),
            Err(error) => failure(
                RefusalCode::Refused,
                format!("the projection cannot be read: {error}"),
            ),
        }
    }

    /// Merge a source build's anchor answers into its generation's table.
    pub fn set_resolutions(
        &mut self,
        source_doc_id: &str,
        generation: &str,
        table_json: &str,
    ) -> String {
        if source_doc_id.is_empty() || generation.is_empty() {
            return failure(
                RefusalCode::Refused,
                "the resolution table needs a source and a generation".to_string(),
            );
        }
        let rows: Vec<ResolutionRow> = match serde_json::from_str(table_json) {
            Ok(rows) => rows,
            Err(error) => {
                return failure(
                    RefusalCode::Refused,
                    format!("the resolution table cannot be read: {error}"),
                );
            }
        };
        for row in &rows {
            if row.status == ResolutionStatus::Resolved && row.minted.is_none() {
                return failure(
                    RefusalCode::Refused,
                    "a resolved row needs its minted query".to_string(),
                );
            }
        }
        let merged = self.resolutions.merge(source_doc_id, generation, rows);
        self.snap_cache.clear();
        serde_json::to_string(&MergedOut { ok: true, merged }).expect("the merge result serialises")
    }

    pub fn forget_projection(&mut self, key: &str) -> String {
        self.projections.forget(key);
        self.snap_cache.clear();
        ack_json()
    }

    /// Re-derive the status rows, reusing every view whose inputs did not move.
    pub fn derive(&mut self) -> String {
        self.update_deriver();
        self.deriver.status_json()
    }

    /// The render groups for the current document. `mode` is `export` or
    /// `interactive`; an unknown mode is an error, never a silent fallback.
    pub fn render(&mut self, mode: &str) -> Result<String, String> {
        let mode = parse_mode(mode)?;
        self.update_deriver();
        let groups = self.deriver.render(mode);
        serde_json::to_string(&groups).map_err(|error| error.to_string())
    }

    /// One sheet as a complete standalone SVG.
    pub fn export_svg(&mut self, sheet: &str) -> Result<String, String> {
        self.update_deriver();
        self.export_notes = self.deriver.export_notes(Some(sheet), None);
        self.deriver
            .export_sheet(sheet)
            .ok_or_else(|| format!("unknown sheet \"{sheet}\""))
    }

    /// Every sheet as PDF pages, in sheet order.
    pub fn export_pdf(&mut self) -> Result<Vec<u8>, String> {
        self.update_deriver();
        let title = pdf_title(self.session.doc());
        let export = self
            .deriver
            .export_pdf(&title)
            .ok_or_else(|| "the drawing has no sheet to export".to_string())?;
        self.export_notes = self.deriver.export_notes(None, None);
        self.export_notes.extend(export.notes);
        Ok(export.bytes)
    }

    /// One sheet as AC1015 DXF. `layers_json` is an optional JSON array of
    /// layer names, so a round trip through the profile importer can ask for
    /// just the layer it understands.
    pub fn export_dxf(
        &mut self,
        sheet: &str,
        layers_json: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        self.update_deriver();
        let layers: Option<Vec<String>> = match layers_json {
            Some(text) if !text.is_empty() => Some(
                serde_json::from_str(text)
                    .map_err(|error| format!("the export layer filter cannot be read: {error}"))?,
            ),
            _ => None,
        };
        let bytes = self
            .deriver
            .export_dxf(sheet, layers.as_deref())
            .ok_or_else(|| format!("unknown sheet \"{sheet}\""))?;
        self.export_notes = self.deriver.export_notes(Some(sheet), layers.as_deref());
        Ok(bytes)
    }

    /// The notes of the last vector export, as a JSON array.
    pub fn export_notes(&self) -> String {
        serde_json::to_string(&self.export_notes).expect("the export notes serialise")
    }

    /// The engine's answer for one opaque pick id. An unknown id is JSON null.
    pub fn pick_info(&mut self, pick: &str) -> String {
        self.update_deriver();
        match self.deriver.model().pick_info(pick) {
            Some(info) => info.to_string(),
            None => "null".to_string(),
        }
    }

    /// The hidden and tangent line options each view draws with, after
    /// inheritance and the defaults, so a card shows what is drawn.
    pub fn view_line_options(&self) -> String {
        serde_json::to_string(&drawing_core::layout::view_line_options(self.session.doc()))
            .expect("line options always serialise")
    }

    /// Every dimension row: its value, text and status.
    pub fn dimensions(&mut self) -> String {
        self.update_deriver();
        self.deriver.dimension_json()
    }

    /// Every centre mark row: its view and status.
    pub fn centre_marks(&mut self) -> String {
        self.update_deriver();
        self.deriver.centre_mark_json()
    }

    /// Every note row: its view and leader status.
    pub fn notes(&mut self) -> String {
        self.update_deriver();
        self.deriver.note_json()
    }

    /// The topmost placed view on `sheet` whose sheet box contains the point,
    /// with its annotation origin, or null outside every view on that sheet.
    pub fn view_at(&mut self, sheet: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.update_deriver();
        let found = self
            .deriver
            .model()
            .views
            .iter()
            .rev()
            .filter(|view| view.sheet == sheet)
            .find(|view| {
                let placement = &view.placement;
                let mut half = [
                    placement.box_size[0] * placement.scale * 0.5,
                    placement.box_size[1] * placement.scale * 0.5,
                ];
                // A pending view draws the 40 x 25 mm placeholder box.
                if !half[0].is_finite() || half[0] <= 0.0 {
                    half[0] = 20.0;
                }
                if !half[1].is_finite() || half[1] <= 0.0 {
                    half[1] = 12.5;
                }
                (sheet_x - placement.at[0]).abs() <= half[0]
                    && (sheet_y - placement.at[1]).abs() <= half[1]
            });
        match found {
            Some(view) => serde_json::json!({
                "view": view.id,
                "origin": view.placement.origin_on_sheet,
            })
            .to_string(),
            None => "null".to_string(),
        }
    }

    /// What a canvas click on `pick` anchors to. The answer also names the
    /// view, source and generation a fresh pick resolves against, so the host
    /// can seed its table and skip a resolve-only Worker trip.
    pub fn anchor_at(&mut self, pick: &str, sheet_x: f64, sheet_y: f64) -> String {
        let Some(element) = self.picked_element(pick) else {
            return "null".to_string();
        };
        let PickedElement {
            target,
            placement,
            projection,
            ..
        } = &element;
        let click = [sheet_x, sheet_y];
        let (picked, centre_mark) = if let PickTarget::CentreMark { feature, .. } = target {
            // Not seeded as a fresh pick: a mark's stored reference can be
            // older than this projection and already has its answer.
            (self.marked_anchor(&element, feature), None)
        } else {
            let picked = annotate::anchor_at(target, placement, projection, click);
            if let Some(picked) = &picked {
                self.seed_fresh_pick(&element, &picked.anchor);
            }
            (
                picked,
                annotate::centre_mark_anchor_at(target, placement, projection, click),
            )
        };
        let Some(picked) = picked else {
            return "null".to_string();
        };
        let anchor = picked.anchor;
        let geometry = picked.geometry;
        let shape = geometry.as_ref().map(|geometry| geometry.class.as_str());
        let radius = geometry
            .as_ref()
            .and_then(|geometry| geometry.circle)
            .map(|circle| circle.radius * placement.scale);
        let drawn_on = match (target, &anchor.role) {
            (PickTarget::Edge { .. } | PickTarget::Outline { .. }, AnchorRole::SectionEdge(_)) => {
                Some(drawing_core::section::section_edge_pick(
                    &element.view,
                    anchor.instance.as_deref(),
                    &anchor.r#ref,
                ))
            }
            _ => None,
        };
        // An axis is a line and names no point of its own.
        let point = geometry
            .filter(|_| anchor.role != AnchorRole::Axis)
            .map(|geometry| placement.model_to_sheet(geometry.point));
        serde_json::to_string(&AnchorAtOut {
            anchor: &anchor,
            pick: drawn_on,
            view: &element.view,
            source: &element.source_doc_id,
            generation: &element.generation,
            shape,
            point,
            radius,
            span: picked.span,
            trimmed: picked.trimmed,
            centre_mark,
            space_default: annotate::view_space(placement.frame).as_str(),
            origin: placement.origin_on_sheet,
        })
        .expect("the anchor answer serialises")
    }

    /// What the picked centre mark `feature` anchors to, or `None` for one that
    /// is lost or pending and drawn from what it last measured.
    fn marked_anchor(&self, element: &PickedElement, feature: &str) -> Option<annotate::AnchorAt> {
        let current = self
            .deriver
            .model()
            .centre_mark_reports
            .iter()
            .any(|report| report.id == feature && report.status == "ok");
        if !current {
            return None;
        }
        let DrawingFeature::CentreMark { centre_mark, .. } = self.session.doc().feature(feature)?
        else {
            return None;
        };
        annotate::marked_anchor(
            &centre_mark.anchor,
            &element.placement,
            &element.projection,
            &element.generation,
            &self.resolutions,
        )
    }

    /// What a note's leader dropped on `pick` anchors to: the element itself,
    /// never one of its points, and the `tip` the leader will be drawn at.
    pub fn leader_at(&mut self, pick: &str, sheet_x: f64, sheet_y: f64) -> String {
        let Some(element) = self.picked_element(pick) else {
            return "null".to_string();
        };
        let Some(leader) = annotate::leader_anchor_at(
            &element.target,
            &element.placement,
            &element.projection,
            [sheet_x, sheet_y],
        ) else {
            return "null".to_string();
        };
        self.seed_fresh_pick(&element, &leader.anchor);
        serde_json::to_string(&LeaderAtOut {
            anchor: &leader.anchor,
            view: &element.view,
            source: &element.source_doc_id,
            generation: &element.generation,
            tip: leader.tip,
            origin: element.placement.origin_on_sheet,
        })
        .expect("the leader answer serialises")
    }

    /// The view element under a pick, or `None` for a pick that is no element
    /// or whose view has no current projection.
    fn picked_element(&mut self, pick: &str) -> Option<PickedElement> {
        self.update_deriver();
        let model = self.deriver.model();
        let target = model.picks.get(pick)?.clone();
        let view = pick_view(&target)?;
        let placement = model
            .views
            .iter()
            .find(|view_model| view_model.id == view)?
            .placement
            .clone();
        let (source_doc_id, generation, projection) = self.current_projection(&view)?;
        Some(PickedElement {
            target,
            view,
            placement,
            source_doc_id,
            generation,
            projection,
        })
    }

    /// A fresh pick's minted query is current for its projection, so it
    /// resolves without asking the Worker.
    fn seed_fresh_pick(&mut self, element: &PickedElement, anchor: &Anchor) {
        self.resolutions.merge(
            &element.source_doc_id,
            &element.generation,
            [resolved_row(anchor)],
        );
    }

    /// Snap a proposed sheet point for dimension `id` before the editor writes
    /// its text move. The document already includes any open preview add;
    /// pending, errored or hidden dimensions return the request point free.
    pub fn snap_dimension_text(
        &mut self,
        id: &str,
        sheet_x: f64,
        sheet_y: f64,
        tol_mm: f64,
    ) -> String {
        let result = self.snap_cache.snap_dimension_text(
            self.session.doc(),
            id,
            &self.projections,
            &self.resolutions,
            self.deriver.last_good(),
            annotate::SnapRequest {
                at: [sheet_x, sheet_y],
                tol_mm,
            },
        );
        serde_json::to_string(&result).expect("a snap result serialises")
    }

    /// The kind (and a linear dimension's model direction) a text point at a
    /// sheet point names for anchors `a` and optional `b` (JSON, `null` for
    /// none) in `view`: the dimension tool's placement rule. `null` when the
    /// view is not placed, has no current projection, or an anchor cannot be
    /// read or does not resolve yet; the host then judges by the sheet rule.
    pub fn dimension_kind_at(
        &mut self,
        view: &str,
        a_json: &str,
        b_json: &str,
        sheet_x: f64,
        sheet_y: f64,
    ) -> String {
        self.update_deriver();
        let Ok(a) = serde_json::from_str::<Anchor>(a_json) else {
            return "null".to_string();
        };
        let Ok(b) = serde_json::from_str::<Option<Anchor>>(b_json) else {
            return "null".to_string();
        };
        let Some(placement) = self
            .deriver
            .model()
            .views
            .iter()
            .find(|view_model| view_model.id == view)
            .map(|view_model| view_model.placement.clone())
        else {
            return "null".to_string();
        };
        let Some((source_doc_id, generation, projection)) = self.current_projection(view) else {
            return "null".to_string();
        };
        let inferred = annotate::infer_kind(
            &projection,
            &placement,
            Some(generation.as_str()),
            &source_doc_id,
            &self.resolutions,
            &a,
            b.as_ref(),
            [sheet_x, sheet_y],
        );
        serde_json::to_string(&inferred).expect("an inferred kind serialises")
    }

    /// The sheet point a view's annotation origin sits at, so a text drag can
    /// convert a sheet point into the view-local position the document stores.
    pub fn view_origin(&mut self, view: &str) -> String {
        self.update_deriver();
        match self
            .deriver
            .model()
            .views
            .iter()
            .find(|view_model| view_model.id == view)
        {
            Some(view_model) => serde_json::to_string(&view_model.placement.origin_on_sheet)
                .expect("a point serialises"),
            None => "null".to_string(),
        }
    }

    /// The box around the words of a dimension, note, text or view name, and
    /// its draggable points with the slot each one re-picks, in sheet
    /// millimetres. `null` for anything else.
    pub fn grab_shapes(&mut self, id: &str) -> String {
        self.update_deriver();
        serde_json::to_string(&self.deriver.model().grab_shapes(id))
            .expect("the grab shapes serialise")
    }

    /// The model directions of the two rays an angle dimension measures now,
    /// ready to be stored as its `rays`. `null` for any other feature and for
    /// an angle that is not `ok`.
    pub fn angle_rays(&mut self, id: &str) -> String {
        self.update_deriver();
        serde_json::to_string(&self.deriver.model().angle_rays(id)).expect("the rays serialise")
    }

    /// The anchors a predicate matches in one view, ready for `add_dimension`.
    /// An array is the match (possibly empty); null means the view is not
    /// placed or has no current projection; an `{"error"}` object means the
    /// predicate itself cannot be read. The three are distinct failures.
    pub fn select_anchors(&mut self, view: &str, predicate_json: &str) -> String {
        self.update_deriver();
        let Ok(predicate) = serde_json::from_str::<AnchorPredicate>(predicate_json) else {
            return serde_json::json!({"error": "the anchor predicate cannot be read"}).to_string();
        };
        let Some(placement) = self
            .deriver
            .model()
            .views
            .iter()
            .find(|view_model| view_model.id == view)
            .map(|view_model| view_model.placement.clone())
        else {
            return "null".to_string();
        };
        let Some((_source, _generation, projection)) = self.current_projection(view) else {
            return "null".to_string();
        };
        let anchors = annotate::select_anchors(&projection, placement.frame, &predicate);
        serde_json::to_string(&anchors).expect("the anchors serialise")
    }

    /// The view's current-key projection and the generation its resolution
    /// table would carry. A fallback slot is not current, so it is not offered.
    fn current_projection(
        &self,
        view: &str,
    ) -> Option<(String, String, drawing_core::projection::Projection)> {
        // A detail has no projection of its own; it draws its parent's through
        // its own placement.
        let source_view = match self.session.doc().feature(view) {
            Some(DrawingFeature::DetailView { detail_view, .. }) => {
                detail_view.parent.target().to_string()
            }
            _ => view.to_string(),
        };
        let request = drawing_core::render::projection_requests_recalling(
            self.session.doc(),
            &self.projections,
            &self.resolutions,
            self.deriver.last_good(),
        )
        .into_iter()
        .find(|request| request.view == source_view)?;
        let slot = self.projections.for_view(view, &request.key)?;
        if slot.key != request.key {
            return None;
        }
        Some((
            request.source.doc_id.clone(),
            slot.generation.clone(),
            slot.projection.clone(),
        ))
    }

    fn update_deriver(&mut self) {
        self.deriver
            .update(self.session.doc(), &mut self.projections, &self.resolutions);
    }

    pub fn doc(&self) -> &DrawingDoc {
        self.session.doc()
    }
}

/// The answer a query minted from the current projection has by construction.
fn resolved_row(anchor: &Anchor) -> ResolutionRow {
    ResolutionRow {
        query: anchor.r#ref.clone(),
        status: ResolutionStatus::Resolved,
        minted: Some(anchor.r#ref.clone()),
        instance: anchor.instance.clone(),
        message: None,
    }
}

/// The view a pick belongs to, when the pick is an edge or an outline. A view,
/// note, title or dimension pick names no anchor of its own.
fn pick_view(target: &PickTarget) -> Option<String> {
    match target {
        // A mark names the anchor it stands on.
        PickTarget::CentreMark { view, .. }
        | PickTarget::Edge { view, .. }
        | PickTarget::Outline { view, .. }
        | PickTarget::SectionEdge { view, .. }
        | PickTarget::Thread { view, .. } => Some(view.clone()),
        _ => None,
    }
}

/// The first sheet's title block title, the PDF info dictionary's Title.
fn pdf_title(doc: &DrawingDoc) -> String {
    doc.features
        .iter()
        .find_map(|feature| match feature {
            drawing_core::doc::features::DrawingFeature::Sheet { sheet, .. } => {
                Some(sheet.title_block.title.clone())
            }
            _ => None,
        })
        .unwrap_or_default()
}

/// The four-byte little-endian seed the JS side sends as a `Uint8Array`. A
/// shorter array pads with zero bytes; an empty one seeds at zero.
pub fn seed_from_bytes(bytes: &[u8]) -> u32 {
    let mut seed = 0u32;
    for (index, byte) in bytes.iter().take(4).enumerate() {
        seed |= u32::from(*byte) << (8 * index);
    }
    seed
}

/// Text moves, added dimensions and dimension field text/precision/tolerance
/// writes leave every view placement and measured anchor in place, so the snap
/// layout and measured geometry stay valid across a gesture. Every other
/// mutation clears the cache, a dimension's `rays` too: they are part of what
/// was measured.
fn keeps_snap_cache(mutation: &DrawingMutation) -> bool {
    matches!(
        mutation,
        DrawingMutation::MoveDimensionText { .. }
            | DrawingMutation::AddDimension { .. }
            | DrawingMutation::SetDimensionField {
                field: DimensionField::Text | DimensionField::Precision | DimensionField::Tolerance,
                ..
            }
    )
}

/// The feature a mutation gives a new anchor.
fn repicked_target(mutation: &DrawingMutation) -> Option<&str> {
    match mutation {
        DrawingMutation::ReattachAnchor { target, .. } => {
            Some(target.strip_prefix('@').unwrap_or(target))
        }
        _ => None,
    }
}

/// Parse one mutation, or return the failure JSON the caller sends back.
fn parse_mutation(mutation_json: &str) -> Result<DrawingMutation, String> {
    serde_json::from_str(mutation_json).map_err(|error| {
        failure(
            RefusalCode::UnknownMutation,
            format!("the mutation cannot be read: {error}"),
        )
    })
}

fn load_report(stage: &str, code: &str, message: String, diagnostics: &[Diagnostic]) -> String {
    serde_json::to_string(&LoadReport {
        ok: false,
        stage,
        code,
        message,
        diagnostics,
    })
    .expect("the load report serialises")
}

fn applied_json(created: &[String], touched: &[String]) -> String {
    serde_json::to_string(&AppliedOut {
        ok: true,
        created,
        touched,
    })
    .expect("an applied result serialises")
}

fn refusal_json(refusal: &Refusal) -> String {
    failure(refusal.code, refusal.message.clone())
}

fn failure(code: RefusalCode, message: String) -> String {
    serde_json::to_string(&FailureOut {
        ok: false,
        code,
        message: &message,
    })
    .expect("a failure result serialises")
}

fn ack_json() -> String {
    serde_json::to_string(&AckOut { ok: true }).expect("an acknowledgement serialises")
}

fn parse_mode(mode: &str) -> Result<SvgMode, String> {
    match mode {
        "export" => Ok(SvgMode::Export),
        "interactive" => Ok(SvgMode::Interactive),
        other => Err(format!("unknown render mode \"{other}\"")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine() -> DrawingEngine {
        DrawingEngine::new_default(7)
    }

    fn execute(engine: &mut DrawingEngine, mutation: Value) -> Value {
        let text = engine.execute(&mutation.to_string());
        serde_json::from_str(&text).expect("the result is JSON")
    }

    fn preview(engine: &mut DrawingEngine, mutation: Value) -> Value {
        let text = engine.preview(&mutation.to_string());
        serde_json::from_str(&text).expect("the result is JSON")
    }

    #[test]
    fn a_drawing_without_a_sheet_refuses_the_pdf() {
        let mut engine = engine();
        let deleted = execute(
            &mut engine,
            serde_json::json!({"type": "delete_feature", "target": "@s1", "cascade": false}),
        );
        assert_eq!(deleted["ok"], true, "{deleted}");
        let error = engine.export_pdf().expect_err("there is no sheet");
        assert_eq!(error, "the drawing has no sheet to export");
    }

    fn add_base_view() -> Value {
        serde_json::json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        })
    }

    #[test]
    fn opens_the_default_drawing_and_reports_its_hash() {
        let engine = engine();
        assert_eq!(engine.version(), 0.0);
        assert_eq!(engine.doc_hash().len(), 64);
        assert!(engine.doc_json().contains("\"kind\":\"drawing\""));
    }

    #[test]
    fn view_at_only_matches_views_on_the_named_sheet() {
        let mut engine = engine();
        let added = execute(
            &mut engine,
            serde_json::json!({
                "type": "add_sheet", "id": "s2", "size": "A4",
                "orientation": "portrait", "scale": [1, 1]
            }),
        );
        assert_eq!(added["ok"], true, "{added}");
        assert_eq!(execute(&mut engine, add_base_view())["ok"], true);
        let second = execute(
            &mut engine,
            serde_json::json!({
                "type": "add_base_view", "id": "v2", "sheet": "@s2",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [300, 100]
            }),
        );
        assert_eq!(second["ok"], true, "{second}");

        let first: Value =
            serde_json::from_str(&engine.view_at("s1", 100.0, 100.0)).expect("view JSON");
        assert_eq!(first["view"], "v1");
        assert_eq!(engine.view_at("s2", 100.0, 100.0), "null");
        let other: Value =
            serde_json::from_str(&engine.view_at("s2", 300.0, 100.0)).expect("view JSON");
        assert_eq!(other["view"], "v2");
        assert_eq!(engine.view_at("s1", 300.0, 100.0), "null");
        assert_eq!(engine.view_at("missing", 100.0, 100.0), "null");
    }

    #[test]
    fn executes_and_undoes_through_the_boundary() {
        let mut engine = engine();
        let result = execute(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        assert_eq!(result["created"], serde_json::json!(["v1"]));
        assert_eq!(engine.version(), 1.0);
        assert!(engine.undo());
        assert_eq!(engine.doc().features.len(), 1);
        assert!(engine.redo());
        assert_eq!(engine.doc().features.len(), 2);
    }

    #[test]
    fn a_refused_step_does_not_move_the_version_or_hash() {
        let mut engine = engine();
        let before = engine.doc_hash();
        let version = engine.version();
        let result = execute(
            &mut engine,
            serde_json::json!({"type": "set_sheet_field", "target": "@v1", "field": "size", "value": "A4"}),
        );
        assert_eq!(result["ok"], false);
        assert_eq!(result["code"], "refused");
        assert_eq!(engine.version(), version);
        assert_eq!(engine.doc_hash(), before);
    }

    #[test]
    fn an_unreadable_mutation_is_an_unknown_mutation() {
        let mut engine = engine();
        let text = engine.execute("{\"type\":\"bogus\"}");
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], false);
        assert_eq!(result["code"], "unknown-mutation");
    }

    #[test]
    fn opens_a_saved_document_and_reports_the_same_hash() {
        let engine = engine();
        let json = engine.doc_json();
        let reopened = DrawingEngine::open(&json, 7).expect("the drawing reopens");
        assert_eq!(reopened.doc_hash(), engine.doc_hash());
        assert_eq!(reopened.doc_json(), json, "open and save keep the bytes");
        assert_eq!(
            engine.doc_hash(),
            crate::hash_json(&json).expect("the snapshot hashes"),
            "the engine hash is the generic document hash"
        );
    }

    #[test]
    fn an_unknown_field_is_refused_by_name() {
        let doc = DrawingDoc::new_default();
        let mut value: Value = serde_json::to_value(&doc).expect("the document serialises");
        value["bogus"] = serde_json::json!(1);
        let error = DrawingEngine::open(&value.to_string(), 7)
            .err()
            .expect("the field refuses");
        assert!(error.contains("bogus"), "{error}");
    }

    #[test]
    fn a_future_format_is_refused_by_number() {
        let doc = DrawingDoc::new_default();
        let mut value: Value = serde_json::to_value(&doc).expect("the document serialises");
        value["oversolved"] = serde_json::json!(2);
        let error = DrawingEngine::open(&value.to_string(), 7)
            .err()
            .expect("the format refuses");
        assert!(error.contains("newer"), "{error}");
    }

    #[test]
    fn an_invalid_document_names_each_problem() {
        let mut doc = DrawingDoc::new_default();
        doc.features.clear();
        doc.features
            .push(drawing_core::doc::features::DrawingFeature::BaseView {
                id: "v1".to_string(),
                label: None,
                visible: None,
                base_view: drawing_core::doc::features::BaseViewDef {
                    sheet: drawing_core::doc::refs::Ref::new("missing"),
                    source: drawing_core::doc::features::SourceRef {
                        doc_id: "part-demo".to_string(),
                        kind: drawing_core::doc::features::SourceKind::Part,
                    },
                    orientation: drawing_core::doc::features::ViewOrientation::Named {
                        named: drawing_core::doc::features::NamedView::Front,
                    },
                    scale: None,
                    at: [0.0, 0.0],
                    label_offset: None,
                    hidden_lines: None,
                    tangent_edges: None,
                    algo: None,
                    bodies: None,
                    instances: None,
                    _legacy_centre_marks: None,
                },
            });
        let json = serde_json::to_string(&doc).expect("the document serialises");
        let error = DrawingEngine::open(&json, 7)
            .err()
            .expect("the validator refuses");
        assert!(error.contains("validate"), "{error}");
        assert!(error.contains("references a sheet"), "{error}");
    }

    #[test]
    fn a_preview_commit_lands_one_entry() {
        let mut engine = engine();
        let id = engine.begin("preview").expect("the preview opens");
        let result = preview(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        let text = engine.commit(&id, Some("place view"));
        let ack: Value = serde_json::from_str(&text).expect("the ack is JSON");
        assert_eq!(ack["ok"], true);
        let history: Value =
            serde_json::from_str(&engine.history_json()).expect("the history is JSON");
        assert_eq!(history["undo"], serde_json::json!(["place view"]));
    }

    #[test]
    fn a_cancelled_edit_rewinds() {
        let mut engine = engine();
        let before = engine.doc_hash();
        let id = engine.begin("edit").expect("the edit session opens");
        let result = execute(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        let text = engine.cancel(&id);
        let ack: Value = serde_json::from_str(&text).expect("the ack is JSON");
        assert_eq!(ack["ok"], true);
        assert_eq!(engine.doc_hash(), before);
    }

    #[test]
    fn execute_escapes_an_open_preview() {
        let mut engine = engine();
        let id = engine.begin("preview").expect("the preview opens");
        let result = execute(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        let history: Value =
            serde_json::from_str(&engine.history_json()).expect("the history is JSON");
        assert_eq!(
            history["undo"],
            serde_json::json!(["add base view"]),
            "the execute committed the preview and recorded its own entry"
        );
        let cancel: Value =
            serde_json::from_str(&engine.cancel(&id)).expect("the cancel result is JSON");
        assert_eq!(
            cancel["ok"], false,
            "the preview was committed, not left open"
        );
    }

    #[test]
    fn execute_group_escapes_an_open_preview() {
        let mut engine = engine();
        let id = engine.begin("preview").expect("the preview opens");
        let text = engine.execute_group(&serde_json::json!([add_base_view()]).to_string());
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], true);
        let history: Value =
            serde_json::from_str(&engine.history_json()).expect("the history is JSON");
        assert_eq!(history["undo"], serde_json::json!(["add base view"]));
        let cancel: Value =
            serde_json::from_str(&engine.cancel(&id)).expect("the cancel result is JSON");
        assert_eq!(cancel["ok"], false);
    }

    #[test]
    fn reseed_and_id_cursor_drive_the_journal() {
        let mut engine = engine();
        engine.reseed(11);
        assert_eq!(engine.id_cursor(), 0.0);
        let result = execute(
            &mut engine,
            serde_json::json!({"type": "add_sheet", "size": "A4", "orientation": "portrait", "scale": [1, 1]}),
        );
        assert_eq!(result["ok"], true);
        assert_eq!(engine.id_cursor(), 12.0);
    }

    #[test]
    fn a_group_is_all_or_nothing() {
        let mut engine = engine();
        let before = engine.doc_hash();
        let text = engine.execute_group(
            &serde_json::json!([
                add_base_view(),
                {"type": "add_base_view", "id": "v2", "sheet": "@missing",
                 "source": {"doc_id": "p", "kind": "part"},
                 "orientation": {"named": "front"}, "at": [0, 0]}
            ])
            .to_string(),
        );
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], false);
        assert_eq!(engine.doc_hash(), before);
    }

    #[test]
    fn the_seed_is_the_first_four_little_endian_bytes() {
        assert_eq!(seed_from_bytes(&[]), 0);
        assert_eq!(seed_from_bytes(&[0x01]), 1);
        assert_eq!(
            seed_from_bytes(&[0x01, 0x02, 0x03, 0x04, 0x05]),
            0x0403_0201
        );
    }

    fn fixture(name: &str) -> Vec<u8> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../drawing-core/tests/fixtures")
            .join(format!("{name}.dvp"));
        std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
    }

    fn requests(engine: &mut DrawingEngine) -> Value {
        serde_json::from_str(&engine.projection_requests()).expect("the requests are JSON")
    }

    fn set_fixture(engine: &mut DrawingEngine, view: &str, name: &str, generation: &str) -> String {
        let requests = requests(engine);
        let key = requests
            .as_array()
            .expect("an array of requests")
            .iter()
            .find(|request| request["view"] == view)
            .map(|request| request["key"].as_str().expect("a key").to_string())
            .unwrap_or_else(|| panic!("no request for {view}"));
        let result: Value =
            serde_json::from_str(&engine.set_projection(&key, generation, &fixture(name)))
                .expect("the set result is JSON");
        assert_eq!(result["ok"], true, "{result}");
        key
    }

    #[test]
    fn projection_requests_are_stable_and_carry_the_worker_frame() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        let first = engine.projection_requests();
        let second = engine.projection_requests();
        assert_eq!(first, second, "the key is stable across calls");
        let requests: Value = serde_json::from_str(&first).expect("JSON");
        let request = &requests[0];
        assert_eq!(request["view"], "v1");
        assert_eq!(
            request["frame"]["origin"],
            serde_json::json!([0.0, 0.0, 0.0])
        );
        assert_eq!(request["frame"]["dir"], serde_json::json!([0.0, 0.0, -1.0]));
        assert_eq!(
            request["frame"]["x_dir"],
            serde_json::json!([1.0, 0.0, 0.0])
        );
        assert_eq!(request["options"]["hidden"], false);
        assert_eq!(request["options"]["algo"], "exact");
        assert_eq!(request["anchors"], serde_json::json!([]));
    }

    #[test]
    fn a_fixture_projection_derives_renders_and_exports() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        set_fixture(&mut engine, "v1", "box-front", "g1");
        let status: Value = serde_json::from_str(&engine.derive()).expect("status JSON");
        let view = status
            .as_array()
            .expect("rows")
            .iter()
            .find(|row| row["id"] == "v1")
            .expect("the view row");
        assert_eq!(view["status"], "ok");

        let groups: Value =
            serde_json::from_str(&engine.render("interactive").expect("render")).expect("JSON");
        let groups = groups.as_array().expect("groups");
        assert!(groups.len() >= 3);
        for group in groups {
            let rev = group["rev"].as_str().expect("a rev");
            assert!(!rev.is_empty() && rev.chars().all(|c| c.is_ascii_digit()));
            assert!(group["svg"].as_str().is_some_and(|svg| !svg.is_empty()));
        }
        let svg = engine.export_svg("s1").expect("the sheet exports");
        assert!(svg.starts_with("<svg"));
        assert!(svg.contains("stroke-width=\"0.5\""));
        assert!(!svg.contains("data-pick"), "export mode carries no picks");
    }

    #[test]
    fn an_unknown_sheet_is_an_error_not_empty_svg() {
        let mut engine = engine();
        let error = engine.export_svg("nope").expect_err("the sheet is unknown");
        assert!(error.contains("unknown sheet"));
        assert!(engine.render("glow").is_err());
    }

    #[test]
    fn a_fixture_sheet_exports_pdf_and_dxf() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        set_fixture(&mut engine, "v1", "box-front", "g1");
        let pdf = engine.export_pdf().expect("the PDF exports");
        assert!(pdf.starts_with(b"%PDF-1.4"));
        let notes: Value = serde_json::from_str(&engine.export_notes()).expect("notes JSON");
        assert_eq!(notes, serde_json::json!([]));

        let dxf = engine.export_dxf("s1", None).expect("the DXF exports");
        let text = String::from_utf8(dxf).expect("the DXF is UTF-8");
        assert!(text.contains("$ACADVER\n1\nAC1015\n"));
        assert!(text.contains("2\nVISIBLE\n"));

        let filtered = engine
            .export_dxf("s1", Some("[\"VISIBLE\"]"))
            .expect("the filtered DXF exports");
        let filtered = String::from_utf8(filtered).expect("the DXF is UTF-8");
        assert!(!filtered.contains("2\nHIDDEN\n"));

        let error = engine
            .export_dxf("nope", None)
            .expect_err("the sheet is unknown");
        assert!(error.contains("unknown sheet"));
    }

    #[test]
    fn a_pdf_text_outside_winansi_is_named_in_the_export_notes() {
        let mut engine = engine();
        let result: Value = serde_json::from_str(
            &engine.execute(
                &serde_json::json!({
                    "type": "add_note",
                    "id": "n1",
                    "attach": { "sheet": "@s1" },
                    "at": [10.0, 10.0],
                    "text": "DIA \u{2300}",
                    "leader": {"at": [0, 0]}
                })
                .to_string(),
            ),
        )
        .expect("the result is JSON");
        assert_eq!(result["ok"], true, "{result}");
        let pdf = engine.export_pdf().expect("the PDF exports");
        assert!(pdf.starts_with(b"%PDF-1.4"));
        let notes: Value = serde_json::from_str(&engine.export_notes()).expect("notes JSON");
        let notes = notes.as_array().expect("an array of notes");
        assert!(
            notes
                .iter()
                .any(|note| note.as_str().is_some_and(|text| text.contains("U+2300"))),
            "{notes:?}"
        );
    }

    #[test]
    fn a_truncated_projection_is_refused_and_leaves_the_previous_one() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        let key = set_fixture(&mut engine, "v1", "box-front", "g1");
        let before = engine.export_svg("s1").expect("exports");
        let bytes = fixture("box-front");
        let refused: Value = serde_json::from_str(&engine.set_projection(&key, "g2", &bytes[..20]))
            .expect("refusal JSON");
        assert_eq!(refused["ok"], false);
        assert_eq!(refused["code"], "refused");
        let after = engine.export_svg("s1").expect("exports");
        assert_eq!(before, after, "the previous projection is still drawn");
    }

    #[test]
    fn a_pending_view_renders_the_placeholder_and_reads_pending() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        let status: Value = serde_json::from_str(&engine.derive()).expect("status JSON");
        let view = status
            .as_array()
            .expect("rows")
            .iter()
            .find(|row| row["id"] == "v1")
            .expect("the view row");
        assert_eq!(view["status"], "pending");
        let groups: Value =
            serde_json::from_str(&engine.render("interactive").expect("render")).expect("JSON");
        let group = groups
            .as_array()
            .expect("groups")
            .iter()
            .find(|group| group["key"] == "view:v1")
            .expect("the view group");
        assert!(group["svg"]
            .as_str()
            .is_some_and(|svg| svg.contains("PENDING")));
        assert!(group["svg"]
            .as_str()
            .is_some_and(|svg| svg.contains("data-pick=\"v:v1\"")));
    }

    #[test]
    fn forgetting_a_projection_returns_the_view_to_pending() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        let key = set_fixture(&mut engine, "v1", "box-front", "g1");
        assert!(engine
            .export_svg("s1")
            .expect("exports")
            .contains("x1=\"95\""));
        engine.forget_projection(&key);
        let status: Value = serde_json::from_str(&engine.derive()).expect("status JSON");
        let view = status
            .as_array()
            .expect("rows")
            .iter()
            .find(|row| row["id"] == "v1")
            .expect("the view row");
        assert_eq!(view["status"], "pending");
    }

    #[test]
    fn resolution_tables_merge_per_source_and_generation() {
        let mut engine = engine();
        let first: Value = serde_json::from_str(
            &engine.set_resolutions(
                "part-1",
                "g1",
                &serde_json::json!([
                    {"query": "a", "status": "resolved", "minted": "m-a"}
                ])
                .to_string(),
            ),
        )
        .expect("JSON");
        assert_eq!(first["merged"], 1);
        let second: Value = serde_json::from_str(
            &engine.set_resolutions(
                "part-1",
                "g1",
                &serde_json::json!([
                    {"query": "a", "status": "resolved", "minted": "m-a2"},
                    {"query": "b", "status": "ambiguous"}
                ])
                .to_string(),
            ),
        )
        .expect("JSON");
        assert_eq!(second["merged"], 2);
        let invalid: Value = serde_json::from_str(&engine.set_resolutions(
            "part-1",
            "g1",
            &serde_json::json!([{"query": "c", "status": "resolved"}]).to_string(),
        ))
        .expect("JSON");
        assert_eq!(invalid["ok"], false);
    }

    #[test]
    fn pick_info_answers_view_and_title_picks() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        set_fixture(&mut engine, "v1", "box-front", "g1");
        let view: Value = serde_json::from_str(&engine.pick_info("v:v1")).expect("JSON");
        assert_eq!(view["kind"], "view");
        assert_eq!(view["view"], "v1");
        let title: Value = serde_json::from_str(&engine.pick_info("t:s1:scale")).expect("JSON");
        assert_eq!(title["kind"], "title");
        assert_eq!(title["field"], "scale");
        let unknown: Value = serde_json::from_str(&engine.pick_info("e:no:such")).expect("JSON");
        assert_eq!(unknown, Value::Null);
    }

    fn render_groups(engine: &mut DrawingEngine) -> Vec<Value> {
        let groups: Value =
            serde_json::from_str(&engine.render("interactive").expect("render")).expect("JSON");
        groups.as_array().expect("groups").clone()
    }

    fn group<'a>(groups: &'a [Value], key: &str) -> &'a Value {
        groups
            .iter()
            .find(|group| group["key"] == key)
            .unwrap_or_else(|| panic!("no group {key}"))
    }

    #[test]
    fn a_title_block_edit_moves_the_sheet_rev_and_svg() {
        let mut engine = engine();
        execute(
            &mut engine,
            serde_json::json!({
                "type": "set_title_block_field", "target": "@s1", "field": "title", "value": "First"
            }),
        );
        let before = render_groups(&mut engine);
        let before_sheet = group(&before, "sheet:s1").clone();
        assert!(before_sheet["svg"]
            .as_str()
            .is_some_and(|svg| svg.contains("First")));

        execute(
            &mut engine,
            serde_json::json!({
                "type": "set_title_block_field", "target": "@s1", "field": "title", "value": "Second"
            }),
        );
        let after = render_groups(&mut engine);
        let after_sheet = group(&after, "sheet:s1");
        assert_ne!(
            after_sheet["rev"], before_sheet["rev"],
            "the sheet rev follows the title block"
        );
        assert!(after_sheet["svg"]
            .as_str()
            .is_some_and(|svg| svg.contains("Second")));
    }

    #[test]
    fn a_paper_height_change_moves_the_view_and_annotation_revs() {
        let mut engine = engine();
        execute(&mut engine, add_base_view());
        let before = render_groups(&mut engine);
        let view_before = group(&before, "view:v1")["rev"].clone();
        let notes_before = group(&before, "annotations:v1")["rev"].clone();

        execute(
            &mut engine,
            serde_json::json!({
                "type": "set_sheet_field", "target": "@s1", "field": "orientation", "value": "portrait"
            }),
        );
        let after = render_groups(&mut engine);
        assert_ne!(
            group(&after, "view:v1")["rev"].clone(),
            view_before,
            "the view group's y-flip moved"
        );
        assert_ne!(
            group(&after, "annotations:v1")["rev"].clone(),
            notes_before,
            "the annotation group's y-flip moved"
        );
    }
}

#[cfg(test)]
mod dimension_tests {
    use super::*;
    use serde_json::{json, Value};

    fn engine() -> DrawingEngine {
        DrawingEngine::new_default(7)
    }

    fn add_view(engine: &mut DrawingEngine) {
        let text = engine.execute(
            &json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [200, 150]
            })
            .to_string(),
        );
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], true, "{result}");
    }

    fn set_fixture(engine: &mut DrawingEngine, name: &str) {
        set_view_fixture(engine, "v1", name);
    }

    fn set_view_fixture(engine: &mut DrawingEngine, view: &str, name: &str) {
        let requests: Value =
            serde_json::from_str(&engine.projection_requests()).expect("requests JSON");
        let key = requests
            .as_array()
            .expect("an array")
            .iter()
            .find(|request| request["view"] == view)
            .map(|request| request["key"].as_str().expect("a key").to_string())
            .unwrap_or_else(|| panic!("no request for {view}"));
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../drawing-core/tests/fixtures")
            .join(format!("{name}.dvp"));
        let bytes = std::fs::read(&path).expect("the fixture reads");
        let result: Value = serde_json::from_str(&engine.set_projection(&key, "g1", &bytes))
            .expect("the result is JSON");
        assert_eq!(result["ok"], true, "{result}");
    }

    /// Every rendered interactive pick whose id starts with `prefix`, in
    /// render order and without duplicates.
    fn rendered_picks(engine: &mut DrawingEngine, prefix: &str) -> Vec<String> {
        let groups: Value =
            serde_json::from_str(&engine.render("interactive").expect("render")).expect("JSON");
        let mut picks = Vec::new();
        for group in groups.as_array().expect("groups") {
            let Some(svg) = group["svg"].as_str() else {
                continue;
            };
            for part in svg.split("data-pick=\"").skip(1) {
                let value = part.split('"').next().unwrap_or_default();
                if value.starts_with(prefix) && !picks.contains(&value.to_string()) {
                    picks.push(value.to_string());
                }
            }
        }
        picks
    }

    fn assert_no_null(value: &Value, path: &str) {
        match value {
            Value::Null => panic!("a null answer at {path}"),
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    assert_no_null(item, &format!("{path}[{index}]"));
                }
            }
            Value::Object(map) => {
                for (key, item) in map {
                    assert_no_null(item, &format!("{path}.{key}"));
                }
            }
            _ => {}
        }
    }

    #[test]
    fn outline_picks_choose_their_side_and_measure_the_cylinder_diameter() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "cylinder-front");
        let picks = rendered_picks(&mut engine, "o:v1:");
        assert_eq!(picks.len(), 2, "{picks:?}");
        let mut answers = Vec::new();
        for pick in &picks {
            // Near the line's top end: the old click rule picked YMax here.
            let answer: Value =
                serde_json::from_str(&engine.anchor_at(pick, 200.0, 159.0)).expect("JSON");
            assert_no_null(&answer, "anchor_at");
            assert_eq!(answer["shape"], "outline", "{answer}");
            assert_eq!(answer["span"].as_array().map(Vec::len), Some(2), "{answer}");
            let point = answer["point"].as_array().expect("a numeric point");
            assert_eq!(point.len(), 2);
            assert!(
                point.iter().all(|value| value.as_f64().is_some()),
                "{answer}"
            );
            answers.push(answer);
        }
        let left = answers
            .iter()
            .find(|answer| answer["point"][0].as_f64().is_some_and(|x| x < 200.0))
            .expect("the left silhouette");
        let right = answers
            .iter()
            .find(|answer| answer["point"][0].as_f64().is_some_and(|x| x > 200.0))
            .expect("the right silhouette");
        assert_eq!(left["anchor"]["role"]["outline"]["extreme"], "x_min");
        assert_eq!(right["anchor"]["role"]["outline"]["extreme"], "x_max");

        let added: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "add_dimension", "id": "d1", "view": "@v1",
                    "kind": "linear", "along": "view_x", "a": left["anchor"].clone(), "b": right["anchor"].clone(),
                    "text_at": [0, -20]
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(added["ok"], true, "{added}");
        let rows: Value = serde_json::from_str(&engine.dimensions()).expect("rows JSON");
        assert_eq!(rows[0]["status"], "ok", "{rows}");
        assert_eq!(rows[0]["value"], 10.0, "{rows}");
    }

    #[test]
    fn a_sphere_outline_answers_its_circle_in_sheet_millimetres() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "revolve-sphere-front");
        let picks = rendered_picks(&mut engine, "o:v1:");
        assert!(!picks.is_empty());
        for pick in picks {
            let answer: Value =
                serde_json::from_str(&engine.anchor_at(&pick, 200.0, 150.0)).expect("JSON");
            assert_eq!(answer["shape"], "outline", "{answer}");
            assert!(answer.get("span").is_none(), "{answer}");
            assert!(answer.get("centre_mark").is_none(), "{answer}");
            // Radius 5 at 1:1.
            let radius = answer["radius"].as_f64().expect("a radius");
            assert!((radius - 5.0).abs() <= 1e-6, "{answer}");
        }
    }

    #[test]
    fn an_iso_view_circle_answers_an_ellipse_and_no_centre_mark() {
        let mut engine = engine();
        let text = engine.execute(
            &json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "iso"}, "at": [200, 150]
            })
            .to_string(),
        );
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], true, "{result}");
        set_view_fixture(&mut engine, "v1", "box-hole-iso");
        let mut found = false;
        for pick in rendered_picks(&mut engine, "e:v1:") {
            let answer: Value =
                serde_json::from_str(&engine.anchor_at(&pick, 0.0, 0.0)).expect("JSON");
            if answer["shape"] != "ellipse" {
                continue;
            }
            found = true;
            assert_eq!(answer["space_default"], "3d", "{answer}");
            assert!(answer.get("centre_mark").is_none(), "{answer}");
            assert!(answer.get("span").is_none(), "{answer}");
        }
        assert!(found, "an iso circle edge answers shape ellipse");
    }

    #[test]
    fn anchor_answers_omit_absent_fields_instead_of_null() {
        let mut edge_engine = engine();
        add_view(&mut edge_engine);
        set_fixture(&mut edge_engine, "box-hole-front");
        let edge = rendered_picks(&mut edge_engine, "e:v1:")
            .into_iter()
            .next()
            .expect("a rendered edge");
        for click in [[180.0, 150.0], [180.0, 165.0]] {
            let answer: Value =
                serde_json::from_str(&edge_engine.anchor_at(&edge, click[0], click[1]))
                    .expect("edge anchor JSON");
            assert_eq!(answer["space_default"], "2d", "{answer}");
            assert_no_null(&answer, "edge");
        }
        let vertices: Value = serde_json::from_str(
            &edge_engine.select_anchors("v1", &json!({"source": "vertex"}).to_string()),
        )
        .expect("vertex anchors JSON");
        assert!(
            vertices.as_array().is_some_and(|rows| !rows.is_empty()),
            "{vertices}"
        );
        assert_no_null(&vertices, "vertex");

        let mut outline_engine = engine();
        add_view(&mut outline_engine);
        set_fixture(&mut outline_engine, "cylinder-front");
        let outline = rendered_picks(&mut outline_engine, "o:v1:")
            .into_iter()
            .next()
            .expect("a rendered outline");
        let answer: Value = serde_json::from_str(&outline_engine.anchor_at(&outline, 200.0, 159.0))
            .expect("outline anchor JSON");
        assert_no_null(&answer, "outline");

        let mut section_engine = engine();
        add_view(&mut section_engine);
        let section: Value = serde_json::from_str(
            &section_engine.execute(
                &json!({
                    "type": "add_section_view", "id": "v2", "parent": "@v1",
                    "line": {"type": "at", "orientation": "vertical", "position": 0},
                    "from": "right", "offset": 90
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(section["ok"], true, "{section}");
        set_view_fixture(&mut section_engine, "v1", "box-hole-front");
        set_view_fixture(&mut section_engine, "v2", "box-hole-section");
        let cut = rendered_picks(&mut section_engine, "s:v2:")
            .into_iter()
            .next()
            .expect("a rendered section cut");
        let answer: Value =
            serde_json::from_str(&section_engine.anchor_at(&cut, 200.0, 150.0)).expect("JSON");
        assert_no_null(&answer, "section_edge");

        let mut spline_engine = engine();
        add_view(&mut spline_engine);
        set_fixture(&mut spline_engine, "spline-block-front");
        let mut omitted = false;
        for pick in rendered_picks(&mut spline_engine, "e:v1:") {
            let answer: Value = serde_json::from_str(&spline_engine.anchor_at(&pick, 200.0, 150.0))
                .expect("edge anchor JSON");
            assert_no_null(&answer, "spline");
            if let Some(object) = answer.as_object() {
                if !object.contains_key("shape") {
                    assert!(!object.contains_key("point"), "{answer}");
                    omitted = true;
                }
            }
        }
        assert!(omitted, "an unresolved spline edge omits shape and point");
    }

    #[test]
    fn anchor_at_reports_a_whole_line_span_and_omits_it_for_point_roles() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-front");
        let pick = rendered_picks(&mut engine, "e:v1:")
            .into_iter()
            .next()
            .expect("a rendered edge");
        let whole: Value =
            serde_json::from_str(&engine.anchor_at(&pick, 0.0, 0.0)).expect("whole JSON");
        assert_eq!(whole["anchor"]["role"], "whole", "{whole}");
        let span = whole["span"].as_array().expect("a sheet span");
        assert_eq!(span.len(), 2, "{whole}");
        let a = [
            span[0][0].as_f64().expect("x"),
            span[0][1].as_f64().expect("y"),
        ];
        let b = [
            span[1][0].as_f64().expect("x"),
            span[1][1].as_f64().expect("y"),
        ];
        let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        for (label, click, role) in [
            ("start", a, "start"),
            ("end", b, "end"),
            ("mid", mid, "mid"),
        ] {
            let point: Value = serde_json::from_str(&engine.anchor_at(&pick, click[0], click[1]))
                .expect("point JSON");
            assert_eq!(point["anchor"]["role"], role, "{label}: {point}");
            assert!(point.get("span").is_none(), "{label}: {point}");
            assert_no_null(&point, label);
        }
    }

    #[test]
    fn leader_at_keeps_an_edge_whole_and_draws_the_note_at_its_tip() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-front");
        let pick = first_edge_pick(&mut engine);
        let whole: Value =
            serde_json::from_str(&engine.anchor_at(&pick, 0.0, 0.0)).expect("whole JSON");
        let coordinate = |value: &Value| value.as_f64().expect("a coordinate");
        let point = |value: &Value| [0, 1].map(|axis| coordinate(&value[axis]));
        let (a, b) = (point(&whole["span"][0]), point(&whole["span"][1]));
        // One millimetre along, where the dimension tool would name the start.
        let length = (b[0] - a[0]).hypot(b[1] - a[1]);
        let click = [0, 1].map(|axis| a[axis] + (b[axis] - a[axis]) / length);
        let answer: Value =
            serde_json::from_str(&engine.leader_at(&pick, click[0], click[1])).expect("JSON");
        assert_eq!(answer["anchor"]["role"], "whole", "{answer}");
        let tip = point(&answer["tip"]);
        assert!(
            (tip[0] - click[0]).hypot(tip[1] - click[1]) <= 1e-9,
            "{answer}"
        );

        // The pick seeded the table, so the note is healthy at once.
        let origin = point(&answer["origin"]);
        let added: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "add_note", "id": "n1", "attach": {"view": "@v1"},
                    "at": [30, 30], "text": "NOTE",
                    "leader": {
                        "anchor": answer["anchor"].clone(),
                        "at": [click[0] - origin[0], click[1] - origin[1]]
                    }
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(added["ok"], true, "{added}");
        let notes: Value = serde_json::from_str(&engine.notes()).expect("rows JSON");
        assert_eq!(notes[0]["status"], "ok", "{notes}");

        assert_eq!(engine.leader_at("n:n1", click[0], click[1]), "null");
    }

    #[test]
    fn anchor_at_reports_a_face_on_circle_radius_in_sheet_millimetres() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let circle = rendered_picks(&mut engine, "e:v1:")
            .into_iter()
            .map(|pick| {
                serde_json::from_str::<Value>(&engine.anchor_at(&pick, 0.0, 0.0)).expect("JSON")
            })
            .find(|answer| answer["shape"] == "circle")
            .expect("the hole draws a face-on circle");
        let radius = circle["radius"].as_f64().expect("a sheet radius");
        assert!(radius > 0.0, "{circle}");
        assert!(circle["point"].is_array(), "the centre: {circle}");
        // A line answer carries no radius.
        let line = rendered_picks(&mut engine, "e:v1:")
            .into_iter()
            .map(|pick| {
                serde_json::from_str::<Value>(&engine.anchor_at(&pick, 0.0, 0.0)).expect("JSON")
            })
            .find(|answer| answer["shape"] == "line")
            .expect("a box edge");
        assert!(line.get("radius").is_none(), "{line}");
    }

    #[test]
    fn pick_info_names_an_assembly_instance() {
        let mut engine = engine();
        let text = engine.execute(
            &json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "asm-demo", "kind": "assembly"},
                "orientation": {"named": "front"}, "at": [200, 150]
            })
            .to_string(),
        );
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], true, "{result}");
        set_fixture(&mut engine, "two-boxes-assembly-front");
        let pick = first_edge_pick(&mut engine);
        let info: Value = serde_json::from_str(&engine.pick_info(&pick)).expect("pick JSON");
        assert_eq!(info["kind"], "edge");
        assert!(matches!(
            info["instance"].as_str(),
            Some("near") | Some("far")
        ));
    }

    #[test]
    fn select_anchors_answers_ready_made_anchors() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let anchors: Value = serde_json::from_str(&engine.select_anchors(
            "v1",
            &json!({"source": "edge", "orientation": "horizontal", "longest": true}).to_string(),
        ))
        .expect("the anchors are JSON");
        let rows = anchors.as_array().expect("a list");
        assert!(!rows.is_empty());
        let reference = rows[0]["ref"].as_str().expect("a ref");
        assert!(reference.starts_with('?'), "the minted query, not a guess");
        assert_eq!(rows[0]["role"], "whole");
    }

    #[test]
    fn select_anchors_refuses_a_view_with_no_projection() {
        let mut engine = engine();
        assert_eq!(engine.select_anchors("missing", "{}"), "null");
        add_view(&mut engine);
        assert_eq!(engine.select_anchors("v1", "{}"), "null");
        set_fixture(&mut engine, "box-hole-front");
        let anchors = engine.select_anchors("v1", &json!({"source": "edge"}).to_string());
        assert!(anchors.starts_with('['), "{anchors}");
        let malformed: Value =
            serde_json::from_str(&engine.select_anchors("v1", "{bad")).expect("the error is JSON");
        assert_eq!(malformed["error"], "the anchor predicate cannot be read");
    }

    #[test]
    fn a_fresh_pick_resolves_without_a_resolution_table() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let pick = first_edge_pick(&mut engine);
        let info: Value = serde_json::from_str(&engine.pick_info(&pick)).expect("pick JSON");
        assert_eq!(info["kind"], "edge");
        let picked: Value =
            serde_json::from_str(&engine.anchor_at(&pick, 200.0, 135.0)).expect("anchor JSON");
        assert_eq!(picked["view"], "v1");
        assert_eq!(picked["generation"], "g1");

        // The pick seeded the table, so the dimension derives without another
        // answer arriving from the host.
        let result: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "add_dimension", "id": "d1", "view": "@v1",
                    "kind": "linear", "along": "view_x", "a": picked["anchor"].clone(), "text_at": [20, -20]
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(result["ok"], true, "{result}");
        let rows: Value = serde_json::from_str(&engine.dimensions()).expect("rows JSON");
        assert_eq!(rows[0]["status"], "ok");
        assert!(rows[0]["value"].as_f64().is_some(), "{rows}");
        assert!(rows[0]["text"].as_str().is_some(), "{rows}");
        assert_eq!(rows[0]["main_text"], rows[0]["text"], "no tolerance yet");

        // The tolerance joins the full label only: the main text stays what
        // the Text field alone evaluates to.
        let main = rows[0]["main_text"].as_str().expect("a main text");
        let result: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "set_dimension_field", "target": "@d1", "field": "tolerance",
                    "value": {"symmetric": {"value": 0.1}}
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(result["ok"], true, "{result}");
        let toleranced: Value = serde_json::from_str(&engine.dimensions()).expect("rows JSON");
        assert_eq!(toleranced[0]["main_text"], main);
        assert_eq!(toleranced[0]["text"], format!("{main} \u{00b1}0.10"));
    }

    #[test]
    fn a_centre_mark_pick_answers_its_anchor_and_reports_its_status() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let mut answer = Value::Null;
        for pick in rendered_picks(&mut engine, "e:v1:") {
            let candidate: Value =
                serde_json::from_str(&engine.anchor_at(&pick, 200.0, 150.0)).expect("JSON");
            if candidate["shape"] == "circle" {
                answer = candidate;
                break;
            }
        }
        assert_eq!(answer["shape"], "circle", "a circle pick answers: {answer}");
        assert_eq!(answer["centre_mark"]["role"], "center", "{answer}");
        let added: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "add_centre_mark", "id": "m1", "view": "@v1",
                    "anchor": answer["centre_mark"].clone()
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(added["ok"], true, "{added}");
        let rows: Value = serde_json::from_str(&engine.centre_marks()).expect("rows JSON");
        assert_eq!(rows[0]["id"], "m1", "{rows}");
        assert_eq!(rows[0]["status"], "ok", "{rows}");
        assert_eq!(rows[0]["view"], "v1", "{rows}");
    }

    /// Mark the first element whose pick starts with `prefix` and offers a
    /// centre mark, storing `query` as its reference and resolving that to the
    /// element. Returns the element's current query.
    fn add_mark(engine: &mut DrawingEngine, prefix: &str, query: &str) -> String {
        let offered = rendered_picks(engine, prefix)
            .iter()
            .map(|pick| {
                serde_json::from_str::<Value>(&engine.anchor_at(pick, 0.0, 0.0)).expect("JSON")
            })
            .find(|answer| answer["centre_mark"].is_object())
            .expect("an element that takes a mark");
        let mut anchor = offered["centre_mark"].clone();
        let minted = anchor["ref"].as_str().expect("a query").to_string();
        anchor["ref"] = json!(query);
        let added: Value = serde_json::from_str(
            &engine.execute(
                &json!({"type": "add_centre_mark", "id": "m1", "view": "@v1", "anchor": anchor})
                    .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(added["ok"], true, "{added}");
        answer_query(
            engine,
            json!({"query": query, "status": "resolved", "minted": minted}),
        );
        minted
    }

    fn answer_query(engine: &mut DrawingEngine, row: Value) {
        let merged: Value = serde_json::from_str(&engine.set_resolutions(
            "part-demo",
            "g1",
            &json!([row]).to_string(),
        ))
        .expect("JSON");
        assert_eq!(merged["ok"], true, "{merged}");
    }

    fn mark_answer(engine: &mut DrawingEngine) -> Value {
        let picks = rendered_picks(engine, "m:");
        assert_eq!(picks, ["m:m1"]);
        serde_json::from_str(&engine.anchor_at(&picks[0], 200.0, 150.0)).expect("JSON")
    }

    #[test]
    fn a_cross_pick_answers_its_own_anchor_at_the_circle_centre() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let minted = add_mark(&mut engine, "e:v1:", "?older");
        let answer = mark_answer(&mut engine);
        assert_no_null(&answer, "anchor_at");
        assert_eq!(answer["anchor"], json!({"ref": "?older", "role": "center"}));
        assert_eq!(answer["shape"], "point", "{answer}");
        let circle = edge_picks(&mut engine)
            .iter()
            .map(|pick| {
                serde_json::from_str::<Value>(&engine.anchor_at(pick, 0.0, 0.0)).expect("JSON")
            })
            .find(|answer| answer["anchor"]["ref"] == minted.as_str())
            .expect("the marked circle");
        assert_eq!(answer["point"], circle["point"]);
        // The centre mark tool offers no second mark on it.
        assert!(answer.get("centre_mark").is_none(), "{answer}");

        // The stored reference still resolves to the element: the pick did not
        // record it as this projection's own query.
        let rows: Value = serde_json::from_str(&engine.centre_marks()).expect("JSON");
        assert_eq!(rows[0]["status"], "ok", "{rows}");
        // A note's leader finds elements, not marks.
        assert_eq!(engine.leader_at("m:m1", 200.0, 150.0), "null");
    }

    #[test]
    fn a_centre_line_pick_answers_its_axis_with_the_drawn_span() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "cylinder-front");
        add_mark(&mut engine, "o:v1:", "?older");
        let answer = mark_answer(&mut engine);
        assert_no_null(&answer, "anchor_at");
        assert_eq!(answer["anchor"], json!({"ref": "?older", "role": "axis"}));
        assert_eq!(answer["shape"], "axis", "{answer}");
        // An axis names no point of its own.
        assert!(answer.get("point").is_none(), "{answer}");
        let end = |index: usize| -> [f64; 2] {
            serde_json::from_value(answer["span"][index].clone()).expect("a sheet point")
        };
        let (a, b) = (end(0), end(1));
        assert!((a[0] - b[0]).abs() < 1e-9, "upright: {answer}");
        assert!((a[1] - b[1]).abs() > 10.0, "{answer}");
    }

    #[test]
    fn a_lost_or_pending_mark_answers_null() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let minted = add_mark(&mut engine, "e:v1:", "?older");
        assert!(mark_answer(&mut engine).is_object());
        answer_query(
            &mut engine,
            json!({"query": "?older", "status": "unresolved"}),
        );
        assert_eq!(mark_answer(&mut engine), Value::Null);
        // Found, but no longer something a cross can stand on.
        let line = edge_picks(&mut engine)
            .into_iter()
            .map(|pick| {
                serde_json::from_str::<Value>(&engine.anchor_at(&pick, 0.0, 0.0)).expect("JSON")
            })
            .find(|answer| answer["shape"] == "line")
            .expect("a straight edge");
        answer_query(
            &mut engine,
            json!({"query": "?older", "status": "resolved", "minted": line["anchor"]["ref"]}),
        );
        assert_eq!(mark_answer(&mut engine), Value::Null);
        answer_query(
            &mut engine,
            json!({"query": "?older", "status": "resolved", "minted": minted}),
        );
        assert!(mark_answer(&mut engine).is_object());
        // No current projection: the mark is drawn from what it last measured.
        let moved: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "set_view_field", "target": "@v1", "field": "orientation",
                    "value": {"named": "back"}
                })
                .to_string(),
            ),
        )
        .expect("JSON");
        assert_eq!(moved["ok"], true, "{moved}");
        assert_eq!(engine.anchor_at("m:m1", 200.0, 150.0), "null");
    }

    #[test]
    fn a_fillet_arc_answers_arc_and_still_takes_a_centre_mark() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "fillet-block-front");
        let mut arcs = Vec::new();
        for pick in rendered_picks(&mut engine, "e:v1:") {
            let answer: Value =
                serde_json::from_str(&engine.anchor_at(&pick, 0.0, 0.0)).expect("JSON");
            if answer["shape"] == "arc" {
                arcs.push(answer);
            }
        }
        assert!(!arcs.is_empty(), "a fillet arc pick answers shape arc");
        for answer in &arcs {
            assert_eq!(answer["shape"], "arc", "{answer}");
            assert_eq!(answer["centre_mark"]["role"], "center", "{answer}");
            assert_eq!(
                answer["centre_mark"]["ref"], answer["anchor"]["ref"],
                "{answer}"
            );
        }
        let selected: Value = serde_json::from_str(
            &engine.select_anchors("v1", &json!({"source": "circle"}).to_string()),
        )
        .expect("the anchors are JSON");
        let rows = selected.as_array().expect("a list");
        assert_eq!(
            rows.len(),
            2,
            "the select predicate still finds arcs: {selected}"
        );
    }

    #[test]
    fn the_retired_centre_marks_view_field_is_an_unknown_mutation() {
        let mut engine = engine();
        add_view(&mut engine);
        let text = engine.execute(
            &json!({
                "type": "set_view_field", "target": "@v1",
                "field": "centre_marks", "value": "none"
            })
            .to_string(),
        );
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], false);
        assert_eq!(result["code"], "unknown-mutation");
        assert!(
            result["message"]
                .as_str()
                .is_some_and(|message| message.contains("centre_marks")),
            "{result}"
        );
    }

    #[test]
    fn a_dimension_with_no_projection_is_grey_and_named() {
        let mut engine = engine();
        add_view(&mut engine);
        let result: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "add_dimension", "id": "d1", "view": "@v1",
                    "kind": "linear", "along": "view_x",
                    "a": {"ref": "q1", "role": "whole"},
                    "b": {"ref": "q2", "role": "whole"},
                    "text_at": [20, -20]
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(result["ok"], true);
        let rows: Value = serde_json::from_str(&engine.dimensions()).expect("rows JSON");
        assert_eq!(rows[0]["status"], "pending");
        let status: Value = serde_json::from_str(&engine.derive()).expect("status JSON");
        let row = status
            .as_array()
            .expect("rows")
            .iter()
            .find(|row| row["id"] == "d1")
            .expect("the dimension row");
        assert_eq!(row["kind"], "dimension");
        assert_eq!(row["status"], "pending");
        assert!(row["message"]
            .as_str()
            .is_some_and(|message| message.contains("waits for the projection")));
    }

    #[test]
    fn reattaching_an_anchor_uses_a_fresh_pick() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let picks = edge_picks(&mut engine);
        let left = picks
            .iter()
            .find(|pick| pick.contains("/left@"))
            .expect("the left edge is drawn")
            .clone();
        let right = picks
            .iter()
            .find(|pick| pick.contains("/right@"))
            .expect("the right edge is drawn")
            .clone();
        let a: Value = serde_json::from_str(&engine.anchor_at(&left, 180.0, 150.0)).expect("JSON");
        let b: Value = serde_json::from_str(&engine.anchor_at(&right, 220.0, 150.0)).expect("JSON");
        let added: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "add_dimension", "id": "d1", "view": "@v1",
                    "kind": "linear", "along": "view_x", "a": a["anchor"].clone(), "b": b["anchor"].clone(),
                    "text_at": [20, -20]
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(added["ok"], true, "{added}");
        let before: Value = serde_json::from_str(&engine.dimensions()).expect("rows JSON");
        assert_eq!(before[0]["value"], 40.0);

        // Re-pick B onto the bottom edge: the dimension keeps a value and its
        // anchors are the new picks, both resolved.
        let bottom = picks
            .iter()
            .find(|pick| pick.contains("/bottom@"))
            .expect("the bottom edge is drawn")
            .clone();
        let replacement: Value =
            serde_json::from_str(&engine.anchor_at(&bottom, 200.0, 150.0)).expect("JSON");
        let result: Value = serde_json::from_str(
            &engine.execute(
                &json!({
                    "type": "reattach_anchor", "target": "@d1", "which": "b",
                    "anchor": replacement["anchor"].clone()
                })
                .to_string(),
            ),
        )
        .expect("result JSON");
        assert_eq!(result["ok"], true, "{result}");
        let after: Value = serde_json::from_str(&engine.dimensions()).expect("rows JSON");
        assert_eq!(after[0]["status"], "ok");
        assert!(after[0]["value"].as_f64().is_some(), "{after}");
    }

    #[test]
    fn an_angle_answers_its_rays_and_holds_them_once_stored() {
        let mut engine = engine();
        add_view(&mut engine);
        set_fixture(&mut engine, "box-hole-front");
        let picks = edge_picks(&mut engine);
        let mut whole = |name: &str, at: [f64; 2]| {
            let pick = picks
                .iter()
                .find(|pick| pick.contains(&format!("/{name}@")))
                .expect("the edge is drawn");
            let answer: Value =
                serde_json::from_str(&engine.anchor_at(pick, at[0], at[1])).expect("JSON");
            json!({"ref": answer["anchor"]["ref"], "role": "whole"})
        };
        let bottom = whole("bottom", [200.0, 135.0]);
        let left = whole("left", [180.0, 150.0]);
        let run = |engine: &mut DrawingEngine, mutation: Value| {
            let result: Value =
                serde_json::from_str(&engine.preview(&mutation.to_string())).expect("result JSON");
            assert_eq!(result["ok"], true, "{result}");
        };
        let txn = engine.begin("preview").expect("a preview");
        run(
            &mut engine,
            json!({
                "type": "add_dimension", "id": "d1", "view": "@v1", "kind": "angle",
                "a": bottom.clone(), "b": left, "text_at": [-10, 10]
            }),
        );
        run(
            &mut engine,
            json!({
                "type": "add_dimension", "id": "d2", "view": "@v1", "kind": "aligned",
                "a": bottom, "text_at": [20, -20]
            }),
        );
        let rays = |engine: &mut DrawingEngine, id: &str| -> Value {
            serde_json::from_str(&engine.angle_rays(id)).expect("rays JSON")
        };
        assert_eq!(
            rays(&mut engine, "d1"),
            json!([[-1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
        );
        assert_eq!(rays(&mut engine, "d2"), Value::Null);
        assert_eq!(rays(&mut engine, "gone"), Value::Null);

        // Whether the text centres at a direction about the corner.
        let centres = |engine: &mut DrawingEngine, degrees: f64| {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let snapped: Value = serde_json::from_str(&engine.snap_dimension_text(
                "d1",
                180.0 + 15.3 * cos,
                135.0 + 15.3 * sin,
                1.0,
            ))
            .expect("snap JSON");
            !snapped["centre_guide"].is_null()
        };
        for degrees in [43.0, 133.0, 223.0, 313.0] {
            assert!(centres(&mut engine, degrees), "free at {degrees}");
        }
        // Holding the wedge must reach the measured geometry the gesture's
        // snaps already cached.
        let held = rays(&mut engine, "d1");
        run(
            &mut engine,
            json!({"type": "set_dimension_field", "target": "@d1", "field": "rays", "value": held}),
        );
        for (degrees, centred) in [(43.0, false), (133.0, true), (223.0, false), (313.0, true)] {
            assert_eq!(centres(&mut engine, degrees), centred, "held at {degrees}");
        }
        run(
            &mut engine,
            json!({"type": "move_dimension_text", "target": "@d1", "to": [10, 10]}),
        );
        let moved = rays(&mut engine, "d1");
        let opposite = json!([[1.0, 0.0, 0.0], [0.0, -1.0, 0.0]]);
        let same = |rays: &Value, expected: &Value| {
            (0..2).all(|side| {
                (0..3).all(|axis| rays[side][axis].as_f64() == expected[side][axis].as_f64())
            })
        };
        assert!(same(&moved, &held) || same(&moved, &opposite), "{moved}");
        engine.commit(&txn, None);

        // An angle that is not measured has none to answer.
        engine.execute(
            &json!({
                "type": "reattach_anchor", "target": "@d1", "which": "a",
                "anchor": {"ref": "gone", "role": "whole"}
            })
            .to_string(),
        );
        assert_eq!(rays(&mut engine, "d1"), Value::Null);
    }

    /// Every rendered edge pick id, in render order.
    fn edge_picks(engine: &mut DrawingEngine) -> Vec<String> {
        let groups: Value = serde_json::from_str(&engine.render("interactive").expect("render"))
            .expect("render JSON");
        let mut picks = Vec::new();
        for group in groups.as_array().expect("groups") {
            let Some(svg) = group["svg"].as_str() else {
                continue;
            };
            for part in svg.split("data-pick=\"").skip(1) {
                let value = part.split('"').next().unwrap_or_default();
                if value.starts_with("e:v1:") && !picks.contains(&value.to_string()) {
                    picks.push(value.to_string());
                }
            }
        }
        picks
    }

    fn first_edge_pick(engine: &mut DrawingEngine) -> String {
        edge_picks(engine)
            .into_iter()
            .next()
            .expect("a rendered edge")
    }
}
