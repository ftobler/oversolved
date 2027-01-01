//! The part engine boundary: the load gate and the live part session.
//!
//! `open` is the phase-2 load gate: it owns the migrated snapshot, its hash and
//! what the ladder healed. `open_live` is the live session the editor drives:
//! the document, history, transactions and floor live in `part_core::session`
//! behind `doc_core::Session`, and `doc_json` is a read-only snapshot the host
//! reconciles into its own object once per version. The static helpers keep the
//! per-mutation parity queries the shrinking TypeScript tables use.

use serde::Serialize;
use serde_json::{json, Value};

use doc_core::document::{Diagnostic, SkippedFeature};
use doc_core::refusal::{Refusal, RefusalCode};
use doc_core::session::{BeginOptions, Session, TransactionKind};
use part_core::mutations::{parse_mutation, PartContext, PartMutation};
use part_core::session::PartDocument;
use part_core::{load, DocKind};

type PartSession = Session<PartDocument, PartMutation>;

/// The thrown open report. A caller can show `message` (and `field`, when the
/// gate named one) without parsing prose.
#[derive(Serialize)]
pub struct LoadReport {
    pub ok: bool,
    pub stage: &'static str,
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
    /// The migration warnings the rungs printed before the refusal.
    pub logs: Vec<String>,
}

fn report(
    stage: &'static str,
    message: String,
    field: Option<String>,
    diagnostics: Vec<Diagnostic>,
    logs: Vec<String>,
) -> String {
    let report = LoadReport {
        ok: false,
        stage,
        code: "refused",
        message: message.clone(),
        field,
        diagnostics,
        logs,
    };
    serde_json::to_string(&report).expect("a load report always serialises")
}

/// One opened part or assembly document. A live part carries a session; the
/// load-gate handle (and every assembly) carries only the opened snapshot.
pub struct PartEngine {
    doc: Value,
    kind: DocKind,
    migrations: Vec<String>,
    logs: Vec<String>,
    skipped: Vec<SkippedFeature>,
    session: Option<PartSession>,
}

impl std::fmt::Debug for PartEngine {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PartEngine")
            .field("kind", &self.kind)
            .field("live", &self.session.is_some())
            .finish()
    }
}

/// The seed a drawing or part engine reads from four little-endian bytes,
/// matching `drive/seededIds.ts`'s uint32 seed.
pub fn seed_from_bytes(bytes: &[u8]) -> u32 {
    let mut seed = [0u8; 4];
    for (slot, byte) in seed.iter_mut().zip(bytes.iter().copied()) {
        *slot = byte;
    }
    u32::from_le_bytes(seed)
}

#[derive(Serialize)]
struct AppliedOut {
    ok: bool,
    created: Vec<String>,
    touched: Vec<String>,
    no_op: bool,
    // The factor a reducer scaled the document by, when it did: the placement
    // value box's camera follows it. Omitted from every other reply.
    #[serde(skip_serializing_if = "Option::is_none")]
    scaled: Option<f64>,
}

#[derive(Serialize)]
struct AckOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pushed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rewound: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trimmed: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prune_style: Option<bool>,
}

#[derive(Serialize)]
struct FailureOut<'a> {
    ok: bool,
    code: RefusalCode,
    message: &'a str,
}

#[derive(Serialize)]
struct HistoryOut {
    undo: Vec<String>,
    redo: Vec<String>,
}

#[derive(Serialize)]
struct EntryOut {
    label: String,
    doc: Value,
    meta: Option<PartMutation>,
}

#[derive(Serialize)]
struct HistoryEntriesOut {
    undo: Vec<EntryOut>,
    redo: Vec<EntryOut>,
}

#[derive(Serialize)]
struct MoveOut {
    direction: &'static str,
    entry: EntryOut,
    in_session: bool,
}

fn applied_json(
    created: &[String],
    touched: &[String],
    no_op: bool,
    scaled: Option<f64>,
) -> String {
    serde_json::to_string(&AppliedOut {
        ok: true,
        created: created.to_vec(),
        touched: touched.to_vec(),
        no_op,
        scaled,
    })
    .expect("an applied report serialises")
}

fn refusal_json(refusal: &Refusal) -> String {
    serde_json::to_string(&FailureOut {
        ok: false,
        code: refusal.code,
        message: &refusal.message,
    })
    .expect("a refusal report serialises")
}

fn ack_json() -> String {
    serde_json::to_string(&AckOut {
        ok: true,
        pushed: None,
        rewound: None,
        trimmed: None,
        prune_style: None,
    })
    .expect("an ack serialises")
}

impl PartEngine {
    /// Open a document from JSON text. A parse or validation problem is an error
    /// carrying the `LoadReport` JSON the host shows. No session is created:
    /// this handle is the load gate the loader and the tree read.
    pub fn open(doc_json: &str, kind: &str) -> Result<Self, String> {
        Self::open_with(doc_json, kind, false)
    }

    /// Open a document that refuses strictly by dropping the feature entries
    /// the per-kind feature check refuses.
    pub fn open_skipping(doc_json: &str, kind: &str) -> Result<Self, String> {
        Self::open_with(doc_json, kind, true)
    }

    fn open_with(doc_json: &str, kind: &str, skip_unreadable: bool) -> Result<Self, String> {
        let doc_kind = parse_kind(kind)?;
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            report(
                "parse",
                format!("the document cannot be read: {error}"),
                None,
                Vec::new(),
                Vec::new(),
            )
        })?;
        let loaded = if skip_unreadable {
            load::load_skipping(value, doc_kind)
        } else {
            load::load(value, doc_kind)
        }
        .map_err(|refusal| {
            let message = refusal.message.clone();
            report(
                "validate",
                message.clone(),
                Some(refusal.field),
                vec![Diagnostic::new("refused", message)],
                refusal.logs,
            )
        })?;
        Ok(Self {
            doc: loaded.doc,
            kind: doc_kind,
            migrations: loaded.migrations,
            logs: loaded.logs,
            skipped: loaded.skipped,
            session: None,
        })
    }

    /// The feature entries a lenient open dropped, as JSON.
    pub fn skipped_json(&self) -> String {
        serde_json::to_string(&self.skipped).expect("a skipped-feature list always serialises")
    }

    /// Open a live part session. The document is the editor's own object, not a
    /// ladder result: it already passed the gate before the editor saw it, and a
    /// fixture carries partial rows a typed re-read would refuse.
    pub fn open_live(
        doc_json: &str,
        kind: &str,
        seed: u32,
        history_cap: usize,
    ) -> Result<Self, String> {
        let doc_kind = parse_kind(kind)?;
        if doc_kind != DocKind::Part {
            return Err(report(
                "parse",
                "only a part document opens a live session".to_string(),
                None,
                Vec::new(),
                Vec::new(),
            ));
        }
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            report(
                "parse",
                format!("the document cannot be read: {error}"),
                None,
                Vec::new(),
                Vec::new(),
            )
        })?;
        if !value.is_object() {
            return Err(report(
                "parse",
                "the part document must be an object".to_string(),
                None,
                Vec::new(),
                Vec::new(),
            ));
        }
        Ok(Self {
            doc: value.clone(),
            kind: doc_kind,
            migrations: Vec::new(),
            logs: Vec::new(),
            skipped: Vec::new(),
            session: Some(Session::with_cap(
                PartDocument::new(value),
                PartContext::default(),
                seed,
                history_cap,
            )),
        })
    }

    pub fn doc_json(&self) -> String {
        match &self.session {
            Some(session) => serde_json::to_string(session.doc().as_value())
                .expect("a live document always serialises"),
            None => serde_json::to_string(&self.doc).expect("a loaded document always serialises"),
        }
    }

    pub fn doc_hash(&self) -> String {
        match &self.session {
            Some(session) => doc_core::hash::doc_hash_of(session.doc().as_value()),
            None => doc_core::hash::doc_hash(&self.doc),
        }
    }

    /// The authored projection's hash, invariant under the solver write-back.
    /// The live session holds the document the drive journals, so this is the
    /// engine side of `drive/docHash.ts` `authoredHashOf`.
    pub fn authored_hash(&self) -> String {
        match &self.session {
            Some(session) => part_core::hash::authored_hash_value(session.doc().as_value()),
            None => part_core::hash::authored_hash_value(&self.doc),
        }
    }

    /// The ids of the rungs that changed something, in run order.
    pub fn migrations_json(&self) -> String {
        serde_json::to_string(&self.migrations).expect("a string list always serialises")
    }
    /// The migration warnings the TypeScript loader used to print.
    pub fn logs_json(&self) -> String {
        serde_json::to_string(&self.logs).expect("a string list always serialises")
    }

    pub fn kind(&self) -> String {
        self.kind.as_str().to_string()
    }

    /// Run the ladder alone from a caller-supplied version, for the TypeScript
    /// `migrate(doc, fromVersion)` seam. No validation and no every-load cleanup.
    pub fn migrate(doc_json: &str, from_version: f64) -> Result<Self, String> {
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            report(
                "parse",
                format!("the document cannot be read: {error}"),
                None,
                Vec::new(),
                Vec::new(),
            )
        })?;
        let (doc, migrations, logs) = part_core::load::migrate_only(value, from_version);
        Ok(Self {
            doc,
            kind: DocKind::Part,
            migrations,
            logs,
            skipped: Vec::new(),
            session: None,
        })
    }

    /// Apply one typed mutation and return the `{ doc, result }` envelope: the
    /// changed document and the reducer's report. Every new id is drawn from
    /// `mint`, which the browser binds to its own `randomId`. A refused step is
    /// the `{ok:false, code, message}` error the host turns back into a
    /// `MutationRefusal`; a malformed document or payload is an error.
    pub fn apply(
        doc_json: &str,
        mutation_json: &str,
        context_json: &str,
        mint: &mut part_core::mutations::IdMint,
    ) -> Result<String, String> {
        part_core::mutations::apply_envelope_json(doc_json, mutation_json, context_json, mint)
    }

    /// The Rust `idempotent()` answer for one mutation. Every part type is
    /// classified here now; `unported` remains for a payload this build cannot
    /// read, which a direct caller sends as broken input.
    pub fn mutation_idempotent(mutation_json: &str) -> String {
        match parse_mutation(mutation_json) {
            Ok(mutation) => {
                if mutation.idempotent() {
                    "true".to_string()
                } else {
                    "false".to_string()
                }
            }
            Err(_) => "unported".to_string(),
        }
    }

    /// The label one mutation's undo entry lands, for the TS/Rust parity test.
    pub fn mutation_label(mutation_json: &str) -> String {
        match parse_mutation(mutation_json) {
            Ok(mutation) => mutation.label(),
            Err(_) => "unknown mutation".to_string(),
        }
    }

    /// The constraint kind words refusals name rows with, as a JSON object.
    /// A test pins them to the TypeScript constraint registry.
    pub fn constraint_kind_words() -> String {
        part_core::mutations::constraint_kind_words_json()
    }

    /// The constraint registry facts `add_constraint` judges a pick by, as a
    /// JSON object. A test pins them to the TypeScript constraint registry.
    pub fn constraint_registry() -> String {
        part_core::mutations::constraint_registry_json()
    }

    /// Which duplicate elements of one sketch the cleanup would merge, as a JSON
    /// list of booleans that lines up with the pairs.
    pub fn mergeable_duplicates(
        doc_json: &str,
        sketch: &str,
        pairs_json: &str,
    ) -> Result<String, String> {
        part_core::mutations::mergeable_duplicates_json(doc_json, sketch, pairs_json)
    }

    /// The closed pick-field key set, as a JSON array. The drive's value rule
    /// reads the TypeScript copy; a test pins the two to each other.
    pub fn pick_field_names() -> String {
        serde_json::to_string(&part_core::mutations::PICK_FIELD_NAMES)
            .expect("a list of strings always serialises")
    }

    fn session(&self) -> Result<&PartSession, String> {
        self.session.as_ref().ok_or_else(|| {
            ack_json_with(FailureOut {
                ok: false,
                code: RefusalCode::NoDocument,
                message: "this handle has no live session",
            })
        })
    }

    fn session_mut(&mut self) -> Result<&mut PartSession, String> {
        self.session.as_mut().ok_or_else(|| {
            ack_json_with(FailureOut {
                ok: false,
                code: RefusalCode::NoDocument,
                message: "this handle has no live session",
            })
        })
    }

    /// Replace the read-only facts the reducers consult (consumed sketches,
    /// derived visibility, the open editor and the parked rollback position).
    pub fn set_context(&mut self, context_json: &str) -> String {
        let ctx: PartContext = match serde_json::from_str(context_json) {
            Ok(ctx) => ctx,
            Err(error) => {
                return format!(
                    "{{\"ok\":false,\"code\":\"refused\",\"message\":{}}}",
                    json!(format!("the part context cannot be read: {error}"))
                )
            }
        };
        match self.session_mut() {
            Ok(session) => {
                session.set_context(ctx);
                ack_json()
            }
            Err(error) => error,
        }
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(error) => {
                return failure(RefusalCode::UnknownMutation, error);
            }
        };
        let before = match self.session() {
            Ok(session) => session.version(),
            Err(error) => return error,
        };
        match self.session_mut() {
            Ok(session) => match session.execute(&mutation) {
                Ok(applied) => applied_json(
                    &applied.created,
                    &applied.touched,
                    session.version() == before,
                    applied.scaled,
                ),
                Err(refusal) => refusal_json(&refusal),
            },
            Err(error) => error,
        }
    }

    /// One apply inside the open preview gesture. It records nothing; the
    /// preview's commit banks the whole gesture and cancel rewinds it.
    pub fn preview(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(error) => return failure(RefusalCode::UnknownMutation, error),
        };
        let before = match self.session() {
            Ok(session) => session.version(),
            Err(error) => return error,
        };
        match self.session_mut() {
            Ok(session) => match session.apply_preview(&mutation) {
                Ok(applied) => applied_json(
                    &applied.created,
                    &applied.touched,
                    session.version() == before,
                    applied.scaled,
                ),
                Err(refusal) => refusal_json(&refusal),
            },
            Err(error) => error,
        }
    }

    pub fn execute_group(&mut self, mutations_json: &str) -> String {
        let mutations: Vec<PartMutation> = match serde_json::from_str(mutations_json) {
            Ok(mutations) => mutations,
            Err(error) => {
                return failure(
                    RefusalCode::UnknownMutation,
                    format!("the mutation group cannot be read: {error}"),
                );
            }
        };
        let before = match self.session() {
            Ok(session) => session.version(),
            Err(error) => return error,
        };
        match self.session_mut() {
            Ok(session) => match session.execute_group(&mutations) {
                Ok(applied) => applied_json(
                    &applied.created,
                    &applied.touched,
                    session.version() == before,
                    applied.scaled,
                ),
                Err(refusal) => refusal_json(&refusal),
            },
            Err(error) => error,
        }
    }

    /// Open a transaction and return its id. An unknown kind is a refusal
    /// report rather than a panic.
    pub fn begin(&mut self, kind: &str, options_json: Option<&str>) -> Result<String, String> {
        #[derive(serde::Deserialize, Default)]
        #[serde(default, deny_unknown_fields)]
        struct Options {
            baseline: Option<Value>,
            suppressed: bool,
            adopt: Vec<String>,
        }
        let options: Options = match options_json {
            Some(text) if !text.trim().is_empty() => {
                serde_json::from_str(text).map_err(|error| {
                    failure(
                        RefusalCode::Refused,
                        format!("the begin options cannot be read: {error}"),
                    )
                })?
            }
            _ => Options::default(),
        };
        let transaction = match kind {
            "preview" => TransactionKind::Preview,
            "edit" => TransactionKind::Edit,
            "placement" => TransactionKind::Placement,
            other => {
                return Err(failure(
                    RefusalCode::Refused,
                    format!("unknown transaction kind \"{other}\""),
                ))
            }
        };
        let session = self.session_mut()?;
        session
            .begin_with(
                transaction,
                BeginOptions {
                    suppressed: options.suppressed,
                    baseline: options.baseline.map(PartDocument::new),
                    adopt: options.adopt,
                },
            )
            .map_err(|refusal| refusal_json(&refusal))
    }

    pub fn commit(&mut self, id: &str, label: Option<&str>, meta_json: Option<&str>) -> String {
        let meta: Option<PartMutation> = match meta_json {
            Some(text) if !text.is_empty() && text != "null" => serde_json::from_str(text).ok(),
            _ => None,
        };
        let session = match self.session_mut() {
            Ok(session) => session,
            Err(error) => return error,
        };
        match session.commit(id, label, meta) {
            Ok(pushed) => ack_json_with(AckOut {
                ok: true,
                pushed: Some(pushed),
                rewound: None,
                trimmed: None,
                prune_style: None,
            }),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn cancel(&mut self, id: &str) -> String {
        let session = match self.session_mut() {
            Ok(session) => session,
            Err(error) => return error,
        };
        match session.cancel(id) {
            Ok(rewound) => ack_json_with(AckOut {
                ok: true,
                pushed: None,
                rewound: Some(rewound),
                trimmed: None,
                prune_style: None,
            }),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn undo(&mut self) -> bool {
        self.session.as_mut().is_some_and(Session::undo)
    }

    pub fn redo(&mut self) -> bool {
        self.session.as_mut().is_some_and(Session::redo)
    }

    pub fn can_undo(&self) -> bool {
        self.session.as_ref().is_some_and(Session::can_undo)
    }

    pub fn can_redo(&self) -> bool {
        self.session.as_ref().is_some_and(Session::can_redo)
    }

    /// The history move the last `undo`/`redo` performed, or `"null"` when the
    /// move was a placement cancel or did not happen.
    pub fn last_move_json(&self) -> String {
        match self.session.as_ref().and_then(Session::last_move) {
            Some(moved) => serde_json::to_string(&MoveOut {
                direction: match moved.direction {
                    doc_core::session::MoveDirection::Undo => "undo",
                    doc_core::session::MoveDirection::Redo => "redo",
                },
                entry: entry_out(&moved.entry),
                in_session: moved.in_session,
            })
            .expect("a move report serialises"),
            None => "null".to_string(),
        }
    }

    pub fn version(&self) -> f64 {
        self.session.as_ref().map_or(0, |session| session.version()) as f64
    }

    pub fn history_json(&self) -> String {
        let session = match self.session.as_ref() {
            Some(session) => session,
            None => {
                return serde_json::to_string(&HistoryOut {
                    undo: Vec::new(),
                    redo: Vec::new(),
                })
                .expect("an empty history serialises");
            }
        };
        serde_json::to_string(&HistoryOut {
            undo: session.undo_labels(),
            redo: session.redo_labels(),
        })
        .expect("the history labels serialise")
    }

    /// The stacks with each entry's document and meta, so the host can rebuild
    /// its toolbar entries lazily without keeping a second history.
    pub fn history_entries_json(&self) -> String {
        let (undo, redo) = match self.session.as_ref() {
            Some(session) => (
                session.undo_entries().iter().map(entry_out).collect(),
                session.redo_entries().iter().map(entry_out).collect(),
            ),
            None => (Vec::new(), Vec::new()),
        };
        serde_json::to_string(&HistoryEntriesOut { undo, redo })
            .expect("the history entries serialise")
    }

    pub fn transactions_json(&self) -> String {
        let transactions = self
            .session
            .as_ref()
            .map(Session::transactions)
            .unwrap_or_default();
        serde_json::to_string(&transactions).expect("the transactions serialise")
    }

    pub fn id_cursor(&self) -> f64 {
        self.session
            .as_ref()
            .map_or(0, |session| session.id_index()) as f64
    }

    pub fn seek_id(&mut self, index: f64) {
        if let Some(session) = self.session.as_mut() {
            if index.is_finite() && index >= 0.0 {
                session.seek_id(index as u64);
            }
        }
    }

    pub fn reseed(&mut self, seed: u32) {
        if let Some(session) = self.session.as_mut() {
            session.reseed(seed);
        }
    }

    /// Apply a typed, non-recording solver write-back. A stale base version is
    /// the `stale-derived` refusal the host drops silently, exactly as the
    /// browser drops a superseded solve response. `prune_style` records which
    /// part_style reconciliation the host ran (the headless path prunes the
    /// consumed bodies, the editor reconciles additively); the doc arrives
    /// already written, so the flag is a typed record, not a second transform.
    pub fn apply_derived(
        &mut self,
        doc_json: &str,
        base_version: f64,
        prune_style: bool,
    ) -> String {
        let doc: Value = match serde_json::from_str(doc_json) {
            Ok(doc) => doc,
            Err(error) => {
                return failure(
                    RefusalCode::Refused,
                    format!("the derived document cannot be read: {error}"),
                )
            }
        };
        let session = match self.session_mut() {
            Ok(session) => session,
            Err(error) => return error,
        };
        match session.apply_derived(PartDocument::new(doc), base_version as u64) {
            Ok(()) => ack_json_with(AckOut {
                ok: true,
                pushed: None,
                rewound: None,
                trimmed: None,
                prune_style: Some(prune_style),
            }),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    /// Record a caller-supplied snapshot as an edit entry.
    pub fn push_undo(&mut self, label: &str, doc_json: &str, meta_json: Option<&str>) -> String {
        let doc: Value = match serde_json::from_str(doc_json) {
            Ok(doc) => doc,
            Err(error) => {
                return failure(
                    RefusalCode::Refused,
                    format!("the undo document cannot be read: {error}"),
                )
            }
        };
        let meta: Option<PartMutation> = match meta_json {
            Some(text) if !text.is_empty() && text != "null" => serde_json::from_str(text).ok(),
            _ => None,
        };
        let session = match self.session_mut() {
            Ok(session) => session,
            Err(error) => return error,
        };
        let trimmed = session.push_undo(label, PartDocument::new(doc), meta);
        ack_json_with(AckOut {
            ok: true,
            pushed: None,
            rewound: None,
            trimmed: Some(trimmed),
            prune_style: None,
        })
    }
}

fn parse_kind(kind: &str) -> Result<DocKind, String> {
    match kind {
        "part" => Ok(DocKind::Part),
        "assembly" => Ok(DocKind::Assembly),
        other => Err(report(
            "parse",
            format!("unknown document kind {other:?}"),
            None,
            Vec::new(),
            Vec::new(),
        )),
    }
}

fn entry_out(entry: &doc_core::history::HistoryEntry<PartDocument, PartMutation>) -> EntryOut {
    EntryOut {
        label: entry.label.clone(),
        doc: entry.doc.as_value().clone(),
        meta: entry.meta.clone(),
    }
}

fn failure(code: RefusalCode, message: impl Into<String>) -> String {
    let message = message.into();
    ack_json_with(FailureOut {
        ok: false,
        code,
        message: &message,
    })
}

fn ack_json_with<T: Serialize>(value: T) -> String {
    serde_json::to_string(&value).expect("an engine reply serialises")
}

// Phase 1's schema parity helpers stay free functions: the part editor never
// needed an engine object for them.
pub fn round_trip(json: &str) -> Result<String, String> {
    part_core::round_trip_json(json)
}

pub fn doc_hash(json: &str) -> Result<String, String> {
    part_core::doc_hash_json(json)
}

pub fn authored_hash(json: &str) -> Result<String, String> {
    part_core::authored_hash_json(json)
}

pub fn assembly_round_trip(json: &str) -> Result<String, String> {
    part_core::assembly_round_trip_json(json)
}

pub fn assembly_doc_hash(json: &str) -> Result<String, String> {
    part_core::assembly_doc_hash_json(json)
}

pub fn assembly_authored_hash(json: &str) -> Result<String, String> {
    part_core::assembly_authored_hash_json(json)
}

#[cfg(test)]
mod tests;
