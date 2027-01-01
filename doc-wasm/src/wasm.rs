//! wasm-bindgen exports. Kept thin: the engine and the hash live in `doc-core`,
//! which native tests exercise directly.

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// The host's id source, `{ mint(bytes) => string }`. The part editor binds
    /// it to `randomId`, so a Rust reducer mints through the same seeded drive
    /// source and per-apply id scope as the TypeScript appliers did. A plain
    /// structural method call keeps `js-sys` out of the build.
    #[wasm_bindgen(typescript_type = "{ mint(bytes: number): string }")]
    pub type IdMintObject;

    #[wasm_bindgen(method, structural)]
    fn mint(this: &IdMintObject, bytes: u32) -> String;
}

/// The live drawing document. Rust owns it; the host only reads snapshots and
/// sends mutations. Every method delegates to `crate::drawing::DrawingEngine`,
/// which native tests exercise directly.
#[wasm_bindgen]
pub struct DrawingEngine {
    inner: crate::drawing::DrawingEngine,
}

#[wasm_bindgen]
impl DrawingEngine {
    #[wasm_bindgen(js_name = open)]
    pub fn open(doc_json: &str, id_seed: &[u8]) -> Result<DrawingEngine, JsValue> {
        let seed = crate::drawing::seed_from_bytes(id_seed);
        crate::drawing::DrawingEngine::open(doc_json, seed)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    /// Open a drawing that refuses strictly by dropping unreadable features.
    #[wasm_bindgen(js_name = open_skipping)]
    pub fn open_skipping(doc_json: &str, id_seed: &[u8]) -> Result<DrawingEngine, JsValue> {
        let seed = crate::drawing::seed_from_bytes(id_seed);
        crate::drawing::DrawingEngine::open_skipping(doc_json, seed)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    /// The feature entries a lenient open dropped, as JSON.
    #[wasm_bindgen(js_name = skipped_json)]
    pub fn skipped_json(&self) -> String {
        self.inner.skipped_json()
    }

    #[wasm_bindgen(js_name = new_default)]
    pub fn new_default(id_seed: &[u8]) -> DrawingEngine {
        let seed = crate::drawing::seed_from_bytes(id_seed);
        Self {
            inner: crate::drawing::DrawingEngine::new_default(seed),
        }
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        self.inner.execute(mutation_json)
    }

    pub fn preview(&mut self, mutation_json: &str) -> String {
        self.inner.preview(mutation_json)
    }

    pub fn execute_group(&mut self, mutations_json: &str) -> String {
        self.inner.execute_group(mutations_json)
    }

    pub fn undo(&mut self) -> bool {
        self.inner.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.inner.redo()
    }

    pub fn can_undo(&self) -> bool {
        self.inner.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.inner.can_redo()
    }

    pub fn begin(&mut self, kind: &str) -> Result<String, JsValue> {
        self.inner
            .begin(kind)
            .map_err(|report| JsValue::from_str(&report))
    }

    pub fn commit(&mut self, id: &str, label: Option<String>) -> String {
        self.inner.commit(id, label.as_deref())
    }

    pub fn cancel(&mut self, id: &str) -> String {
        self.inner.cancel(id)
    }

    pub fn version(&self) -> f64 {
        self.inner.version()
    }

    pub fn doc_json(&self) -> String {
        self.inner.doc_json()
    }

    pub fn saved_json(&mut self) -> String {
        self.inner.saved_json()
    }

    pub fn doc_hash(&self) -> String {
        self.inner.doc_hash()
    }

    pub fn history_json(&self) -> String {
        self.inner.history_json()
    }

    pub fn id_cursor(&self) -> f64 {
        self.inner.id_cursor()
    }

    pub fn reseed(&mut self, seed: u32) {
        self.inner.reseed(seed);
    }

    pub fn projection_requests(&mut self) -> String {
        self.inner.projection_requests()
    }

    pub fn set_projection(&mut self, key: &str, generation: &str, bytes: &[u8]) -> String {
        self.inner.set_projection(key, generation, bytes)
    }

    pub fn set_resolutions(
        &mut self,
        source_doc_id: &str,
        generation: &str,
        table_json: &str,
    ) -> String {
        self.inner
            .set_resolutions(source_doc_id, generation, table_json)
    }

    pub fn forget_projection(&mut self, key: &str) -> String {
        self.inner.forget_projection(key)
    }

    pub fn derive(&mut self) -> String {
        self.inner.derive()
    }

    pub fn render(&mut self, mode: &str) -> Result<String, JsValue> {
        self.inner
            .render(mode)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn export_svg(&mut self, sheet: &str) -> Result<String, JsValue> {
        self.inner
            .export_svg(sheet)
            .map_err(|error| JsValue::from_str(&error))
    }

    #[wasm_bindgen(js_name = export_pdf)]
    pub fn export_pdf(&mut self) -> Result<Vec<u8>, JsValue> {
        self.inner
            .export_pdf()
            .map_err(|error| JsValue::from_str(&error))
    }

    #[wasm_bindgen(js_name = export_dxf)]
    pub fn export_dxf(
        &mut self,
        sheet: &str,
        layers_json: Option<String>,
    ) -> Result<Vec<u8>, JsValue> {
        self.inner
            .export_dxf(sheet, layers_json.as_deref())
            .map_err(|error| JsValue::from_str(&error))
    }

    #[wasm_bindgen(js_name = export_notes)]
    pub fn export_notes(&self) -> String {
        self.inner.export_notes()
    }

    pub fn pick_info(&mut self, pick: &str) -> String {
        self.inner.pick_info(pick)
    }

    pub fn dimensions(&mut self) -> String {
        self.inner.dimensions()
    }

    #[wasm_bindgen(js_name = view_line_options)]
    pub fn view_line_options(&self) -> String {
        self.inner.view_line_options()
    }

    #[wasm_bindgen(js_name = centre_marks)]
    pub fn centre_marks(&mut self) -> String {
        self.inner.centre_marks()
    }

    #[wasm_bindgen(js_name = notes)]
    pub fn notes(&mut self) -> String {
        self.inner.notes()
    }

    #[wasm_bindgen(js_name = view_at)]
    pub fn view_at(&mut self, sheet: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.inner.view_at(sheet, sheet_x, sheet_y)
    }

    #[wasm_bindgen(js_name = anchor_at)]
    pub fn anchor_at(&mut self, pick: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.inner.anchor_at(pick, sheet_x, sheet_y)
    }

    #[wasm_bindgen(js_name = leader_at)]
    pub fn leader_at(&mut self, pick: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.inner.leader_at(pick, sheet_x, sheet_y)
    }

    #[wasm_bindgen(js_name = snap_dimension_text)]
    pub fn snap_dimension_text(
        &mut self,
        id: &str,
        sheet_x: f64,
        sheet_y: f64,
        tol_mm: f64,
    ) -> String {
        self.inner.snap_dimension_text(id, sheet_x, sheet_y, tol_mm)
    }

    #[wasm_bindgen(js_name = dimension_kind_at)]
    pub fn dimension_kind_at(
        &mut self,
        view: &str,
        a_json: &str,
        b_json: &str,
        sheet_x: f64,
        sheet_y: f64,
    ) -> String {
        self.inner
            .dimension_kind_at(view, a_json, b_json, sheet_x, sheet_y)
    }

    #[wasm_bindgen(js_name = detail_spot_at)]
    pub fn detail_spot_at(&mut self, view: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.inner.detail_spot_at(view, sheet_x, sheet_y)
    }

    #[wasm_bindgen(js_name = section_line_at)]
    pub fn section_line_at(
        &mut self,
        view: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
        free: bool,
    ) -> String {
        self.inner
            .section_line_at(view, sheet_x, sheet_y, mm_per_pixel, free)
    }

    #[wasm_bindgen(js_name = section_line_preview)]
    pub fn section_line_preview(
        &mut self,
        parent: &str,
        section: &str,
        orientation: &str,
        coordinate: f64,
        from: &str,
    ) -> String {
        self.inner
            .section_line_preview(parent, section, orientation, coordinate, from)
    }

    #[wasm_bindgen(js_name = section_grips)]
    pub fn section_grips(&mut self, section: &str) -> String {
        self.inner.section_grips(section)
    }

    #[wasm_bindgen(js_name = section_end_drag)]
    pub fn section_end_drag(
        &mut self,
        section: &str,
        which: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
        free: bool,
    ) -> String {
        self.inner
            .section_end_drag(section, which, sheet_x, sheet_y, mm_per_pixel, free)
    }

    #[wasm_bindgen(js_name = section_place)]
    pub fn section_place(&mut self, section: &str) -> String {
        self.inner.section_place(section)
    }

    #[wasm_bindgen(js_name = section_move)]
    pub fn section_move(&mut self, section: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.inner.section_move(section, sheet_x, sheet_y)
    }

    #[wasm_bindgen(js_name = section_bodies)]
    pub fn section_bodies(&mut self, section: &str) -> String {
        self.inner.section_bodies(section)
    }

    #[wasm_bindgen(js_name = section_body_at)]
    pub fn section_body_at(&mut self, section: &str, pick: &str) -> String {
        self.inner.section_body_at(section, pick)
    }

    #[wasm_bindgen(js_name = local_cut_border)]
    pub fn local_cut_border(&mut self, view: &str, boundary: &str) -> String {
        self.inner.local_cut_border(view, boundary)
    }

    #[wasm_bindgen(js_name = local_cut_border_of)]
    pub fn local_cut_border_of(&mut self, cut: &str) -> String {
        self.inner.local_cut_border_of(cut)
    }

    #[wasm_bindgen(js_name = local_cut_grab)]
    pub fn local_cut_grab(
        &self,
        boundary: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
    ) -> String {
        self.inner
            .local_cut_grab(boundary, sheet_x, sheet_y, mm_per_pixel)
    }

    #[wasm_bindgen(js_name = local_cut_drag)]
    pub fn local_cut_drag(
        &mut self,
        view: &str,
        boundary: &str,
        grab: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
    ) -> String {
        self.inner
            .local_cut_drag(view, boundary, grab, sheet_x, sheet_y, mm_per_pixel)
    }

    #[wasm_bindgen(js_name = local_cut_view)]
    pub fn local_cut_view(
        &mut self,
        sheet: &str,
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
    ) -> String {
        self.inner.local_cut_view(sheet, from_x, from_y, to_x, to_y)
    }

    #[wasm_bindgen(js_name = local_cut_thickness)]
    pub fn local_cut_thickness(&self, view: &str) -> String {
        self.inner.local_cut_thickness(view)
    }

    #[wasm_bindgen(js_name = local_cut_unit_scale)]
    pub fn local_cut_unit_scale(&self, view: &str) -> String {
        self.inner.local_cut_unit_scale(view)
    }

    #[wasm_bindgen(js_name = grab_shapes)]
    pub fn grab_shapes(&mut self, id: &str) -> String {
        self.inner.grab_shapes(id)
    }

    #[wasm_bindgen(js_name = angle_rays)]
    pub fn angle_rays(&mut self, id: &str) -> String {
        self.inner.angle_rays(id)
    }

    #[wasm_bindgen(js_name = view_origin)]
    pub fn view_origin(&mut self, view: &str) -> String {
        self.inner.view_origin(view)
    }

    #[wasm_bindgen(js_name = select_anchors)]
    pub fn select_anchors(&mut self, view: &str, predicate_json: &str) -> String {
        self.inner.select_anchors(view, predicate_json)
    }
}

/// The live assembly document. Rust owns it and its history; the host only
/// reads snapshots and sends mutations. Every method delegates to
/// `crate::assembly::AssemblyEngine`, which native tests exercise directly.
#[wasm_bindgen]
pub struct AssemblyEngine {
    inner: crate::assembly::AssemblyEngine,
}

#[wasm_bindgen]
impl AssemblyEngine {
    /// `cap` is the undo depth; `0` selects the production default (50). The
    /// drive passes its own 200 so the headless undo depth does not move.
    #[wasm_bindgen(js_name = open)]
    pub fn open(doc_json: &str, id_seed: &[u8], cap: u32) -> Result<AssemblyEngine, JsValue> {
        let seed = crate::drawing::seed_from_bytes(id_seed);
        crate::assembly::AssemblyEngine::open_capped(doc_json, seed, cap)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        self.inner.execute(mutation_json)
    }

    pub fn preview(&mut self, mutation_json: &str) -> String {
        self.inner.preview(mutation_json)
    }

    pub fn execute_group(&mut self, mutations_json: &str) -> String {
        self.inner.execute_group(mutations_json)
    }

    pub fn undo(&mut self) -> bool {
        self.inner.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.inner.redo()
    }

    pub fn can_undo(&self) -> bool {
        self.inner.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.inner.can_redo()
    }

    pub fn begin(&mut self, kind: &str) -> Result<String, JsValue> {
        self.inner
            .begin(kind)
            .map_err(|report| JsValue::from_str(&report))
    }

    pub fn commit(&mut self, id: &str, label: Option<String>) -> String {
        self.inner.commit(id, label.as_deref())
    }

    pub fn cancel(&mut self, id: &str) -> String {
        self.inner.cancel(id)
    }

    pub fn version(&self) -> f64 {
        self.inner.version()
    }

    pub fn doc_json(&self) -> String {
        self.inner.doc_json()
    }

    pub fn doc_hash(&self) -> String {
        self.inner.doc_hash()
    }

    #[wasm_bindgen(js_name = authored_hash)]
    pub fn authored_hash(&self) -> String {
        self.inner.authored_hash()
    }

    pub fn history_json(&self) -> String {
        self.inner.history_json()
    }

    pub fn id_cursor(&self) -> f64 {
        self.inner.id_cursor()
    }

    #[wasm_bindgen(js_name = seek_id)]
    pub fn seek_id(&mut self, index: f64) {
        self.inner.seek_id(index);
    }

    pub fn reseed(&mut self, seed: u32) {
        self.inner.reseed(seed);
    }

    pub fn clear_history(&mut self) {
        self.inner.clear_history();
    }
}

/// The live part or assembly document, opened through the load gate. Phase 2
/// owns no mutations yet: the handle exposes the migrated snapshot, its hash and
/// what the ladder healed.
#[wasm_bindgen]
pub struct PartEngine {
    inner: crate::part::PartEngine,
}

#[wasm_bindgen]
impl PartEngine {
    /// `kind` is `"part"` or `"assembly"`. A parse or validation problem throws
    /// the `LoadReport` JSON the host shows.
    #[wasm_bindgen(js_name = open)]
    pub fn open(doc_json: &str, kind: &str) -> Result<PartEngine, JsValue> {
        crate::part::PartEngine::open(doc_json, kind)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    /// Open a document that refuses strictly by dropping unreadable features.
    #[wasm_bindgen(js_name = open_skipping)]
    pub fn open_skipping(doc_json: &str, kind: &str) -> Result<PartEngine, JsValue> {
        crate::part::PartEngine::open_skipping(doc_json, kind)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    /// The feature entries a lenient open dropped, as JSON.
    #[wasm_bindgen(js_name = skipped_json)]
    pub fn skipped_json(&self) -> String {
        self.inner.skipped_json()
    }

    /// Open a live part session. `id_seed` is the four little-endian seed bytes
    /// the TS source draws from; the host syncs it before every apply.
    #[wasm_bindgen(js_name = open_live)]
    pub fn open_live(
        doc_json: &str,
        kind: &str,
        id_seed: &[u8],
        history_cap: u32,
    ) -> Result<PartEngine, JsValue> {
        let seed = crate::part::seed_from_bytes(id_seed);
        crate::part::PartEngine::open_live(doc_json, kind, seed, history_cap.max(1) as usize)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    #[wasm_bindgen(js_name = set_context)]
    pub fn set_context(&mut self, context_json: &str) -> String {
        self.inner.set_context(context_json)
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        self.inner.execute(mutation_json)
    }

    pub fn preview(&mut self, mutation_json: &str) -> String {
        self.inner.preview(mutation_json)
    }

    pub fn execute_group(&mut self, mutations_json: &str) -> String {
        self.inner.execute_group(mutations_json)
    }

    pub fn undo(&mut self) -> bool {
        self.inner.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.inner.redo()
    }

    pub fn can_undo(&self) -> bool {
        self.inner.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.inner.can_redo()
    }

    #[wasm_bindgen(js_name = last_move_json)]
    pub fn last_move_json(&self) -> String {
        self.inner.last_move_json()
    }

    pub fn begin(&mut self, kind: &str, options_json: Option<String>) -> Result<String, JsValue> {
        self.inner
            .begin(kind, options_json.as_deref())
            .map_err(|report| JsValue::from_str(&report))
    }

    pub fn commit(&mut self, id: &str, label: Option<String>, meta_json: Option<String>) -> String {
        self.inner
            .commit(id, label.as_deref(), meta_json.as_deref())
    }

    pub fn cancel(&mut self, id: &str) -> String {
        self.inner.cancel(id)
    }

    pub fn version(&self) -> f64 {
        self.inner.version()
    }

    #[wasm_bindgen(js_name = history_json)]
    pub fn history_json(&self) -> String {
        self.inner.history_json()
    }

    #[wasm_bindgen(js_name = history_entries_json)]
    pub fn history_entries_json(&self) -> String {
        self.inner.history_entries_json()
    }

    #[wasm_bindgen(js_name = transactions_json)]
    pub fn transactions_json(&self) -> String {
        self.inner.transactions_json()
    }

    #[wasm_bindgen(js_name = id_cursor)]
    pub fn id_cursor(&self) -> f64 {
        self.inner.id_cursor()
    }

    #[wasm_bindgen(js_name = seek_id)]
    pub fn seek_id(&mut self, index: f64) {
        self.inner.seek_id(index);
    }

    pub fn reseed(&mut self, seed: u32) {
        self.inner.reseed(seed);
    }

    #[wasm_bindgen(js_name = apply_derived)]
    pub fn apply_derived(
        &mut self,
        doc_json: &str,
        base_version: f64,
        prune_style: bool,
    ) -> String {
        self.inner
            .apply_derived(doc_json, base_version, prune_style)
    }

    #[wasm_bindgen(js_name = push_undo)]
    pub fn push_undo(&mut self, label: &str, doc_json: &str, meta_json: Option<String>) -> String {
        self.inner.push_undo(label, doc_json, meta_json.as_deref())
    }

    #[wasm_bindgen(js_name = doc_json)]
    pub fn doc_json(&self) -> String {
        self.inner.doc_json()
    }

    #[wasm_bindgen(js_name = doc_hash)]
    pub fn doc_hash(&self) -> String {
        self.inner.doc_hash()
    }

    /// The authored projection's hash, the engine side of the drive journal.
    #[wasm_bindgen(js_name = authored_hash)]
    pub fn authored_hash(&self) -> String {
        self.inner.authored_hash()
    }

    /// The rung ids that changed something, as a JSON array of strings.
    #[wasm_bindgen(js_name = migrations_json)]
    pub fn migrations_json(&self) -> String {
        self.inner.migrations_json()
    }

    /// The migration warnings the TypeScript loader printed, as a JSON array.
    #[wasm_bindgen(js_name = logs_json)]
    pub fn logs_json(&self) -> String {
        self.inner.logs_json()
    }

    pub fn kind(&self) -> String {
        self.inner.kind()
    }

    /// Run the ladder alone from a caller-supplied version. Returns a handle
    /// whose `migrations_json` names the rungs that changed something.
    pub fn migrate(doc_json: &str, from_version: f64) -> Result<PartEngine, JsValue> {
        crate::part::PartEngine::migrate(doc_json, from_version)
            .map(|inner| Self { inner })
            .map_err(|report| JsValue::from_str(&report))
    }

    /// Apply one typed part mutation and return the `{ doc, result }` envelope
    /// text. `ids.mint(bytes)` is called for every new id a reducer draws.
    #[wasm_bindgen(js_name = apply)]
    pub fn apply(
        doc_json: &str,
        mutation_json: &str,
        context_json: &str,
        ids: &IdMintObject,
    ) -> Result<String, JsValue> {
        let mut mint = |bytes: usize| ids.mint(bytes as u32);
        crate::part::PartEngine::apply(doc_json, mutation_json, context_json, &mut mint)
            .map_err(|report| JsValue::from_str(&report))
    }

    /// The Rust `idempotent()` answer: `true`, `false` or `unported`.
    #[wasm_bindgen(js_name = mutation_idempotent)]
    pub fn mutation_idempotent(mutation_json: &str) -> String {
        crate::part::PartEngine::mutation_idempotent(mutation_json)
    }

    /// The undo label for one mutation, pinned against `describeMutation`.
    #[wasm_bindgen(js_name = mutation_label)]
    pub fn mutation_label(mutation_json: &str) -> String {
        crate::part::PartEngine::mutation_label(mutation_json)
    }

    /// The constraint kind to display word table refusal texts name rows
    /// with, as a JSON object; pinned against the TypeScript registry labels.
    #[wasm_bindgen(js_name = constraint_kind_words)]
    pub fn constraint_kind_words() -> String {
        crate::part::PartEngine::constraint_kind_words()
    }

    /// The constraint registry facts (label, arity, kind groups) the
    /// `add_constraint` shape rules read; pinned against the TypeScript registry.
    #[wasm_bindgen(js_name = constraint_registry)]
    pub fn constraint_registry() -> String {
        crate::part::PartEngine::constraint_registry()
    }

    /// Which duplicate elements of one sketch the cleanup would merge, as a JSON
    /// list of booleans that lines up with the pairs.
    #[wasm_bindgen(js_name = mergeable_duplicates)]
    pub fn mergeable_duplicates(
        doc_json: &str,
        sketch: &str,
        pairs_json: &str,
    ) -> Result<String, JsValue> {
        crate::part::PartEngine::mergeable_duplicates(doc_json, sketch, pairs_json)
            .map_err(|error| JsValue::from_str(&error))
    }

    /// The closed pick-field key set, as a JSON array.
    #[wasm_bindgen(js_name = pick_field_names)]
    pub fn pick_field_names() -> String {
        crate::part::PartEngine::pick_field_names()
    }
}

/// A parsed JSON document held across calls by the phase-0 crossing bench.
/// `clone_value` is the Rust counterpart of `structuredClone(doc)`; no product
/// path uses this class.
#[wasm_bindgen]
pub struct JsonSnapshot {
    inner: crate::JsonSnapshot,
}
#[wasm_bindgen]
impl JsonSnapshot {
    #[wasm_bindgen(js_name = from_json)]
    pub fn from_json(json: &str) -> Result<JsonSnapshot, JsValue> {
        crate::JsonSnapshot::from_json(json)
            .map(|inner| Self { inner })
            .map_err(|error| JsValue::from_str(&error))
    }

    #[wasm_bindgen(js_name = clone_value)]
    pub fn clone_value(&mut self) {
        self.inner.clone_value();
    }

    #[wasm_bindgen(js_name = has_snapshot)]
    pub fn has_snapshot(&self) -> bool {
        self.inner.has_snapshot()
    }

    #[wasm_bindgen(js_name = snapshot_json)]
    pub fn snapshot_json(&self) -> Result<String, JsValue> {
        self.inner
            .snapshot_json()
            .map_err(|error| JsValue::from_str(&error))
    }
}

/// The document package's version.
#[wasm_bindgen]
pub fn doc_wasm_version() -> String {
    crate::version()
}

/// Parse and re-serialise JSON text. The phase-0 crossing bench's Rust side,
/// exported so the measurement crosses the same wasm boundary the product will.
#[wasm_bindgen]
pub fn json_roundtrip(json: &str) -> Result<String, JsValue> {
    crate::json_roundtrip(json).map_err(|error| JsValue::from_str(&error))
}

/// The canonical document hash of a JSON text. A parse failure is a thrown JS
/// error naming the JSON problem, never a silent hash of an empty document.
#[wasm_bindgen]
pub fn doc_hash_json(json: &str) -> Result<String, JsValue> {
    crate::hash_json(json).map_err(|error| JsValue::from_str(&error))
}

/// Deserialise a part document and return its stable JSON. The parity gate
/// compares this with `stableJson` over the same document in TypeScript.
#[wasm_bindgen]
pub fn part_round_trip(json: &str) -> Result<String, JsValue> {
    crate::part::round_trip(json).map_err(|error| JsValue::from_str(&error))
}

/// The canonical content hash of a part document.
#[wasm_bindgen]
pub fn part_doc_hash(json: &str) -> Result<String, JsValue> {
    crate::part::doc_hash(json).map_err(|error| JsValue::from_str(&error))
}

/// The authored hash of a part document, the Rust twin of `authoredHashOf`.
#[wasm_bindgen]
pub fn part_authored_hash(json: &str) -> Result<String, JsValue> {
    crate::part::authored_hash(json).map_err(|error| JsValue::from_str(&error))
}

/// Deserialise an assembly document and return its stable JSON.
#[wasm_bindgen]
pub fn assembly_round_trip(json: &str) -> Result<String, JsValue> {
    crate::part::assembly_round_trip(json).map_err(|error| JsValue::from_str(&error))
}

/// The canonical content hash of an assembly document.
#[wasm_bindgen]
pub fn assembly_doc_hash(json: &str) -> Result<String, JsValue> {
    crate::part::assembly_doc_hash(json).map_err(|error| JsValue::from_str(&error))
}

/// The authored hash of an assembly document.
#[wasm_bindgen]
pub fn assembly_authored_hash(json: &str) -> Result<String, JsValue> {
    crate::part::assembly_authored_hash(json).map_err(|error| JsValue::from_str(&error))
}
