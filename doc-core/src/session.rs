//! The Rust counterpart of `session/DocSession.ts` minus solve scheduling.
//!
//! The session owns one live document, its history, its open transactions, the
//! context its reducers read, and the seeded id source. Every document change
//! goes through `execute` or `execute_group` (or a transaction boundary), which
//! is what makes undo, redo and replay a property of one path. The few rules a
//! document kind owns are hooks on its `Mutation`: the dead-step test, the
//! post-apply policy pass, the placement gesture and the preview labels.

use serde::{Deserialize, Serialize};

use crate::document::{Applied, Document, Mutation, PlacementGesture};
use crate::history::{History, HistoryEntry, HistoryMoveOptions};
use crate::ids::IdSource;
use crate::refusal::{Refusal, RefusalCode};

/// History depth, the same production cap `session/History` runs under.
pub const DEFAULT_HISTORY_CAP: usize = 50;
/// The default seed when a caller does not draw one from crypto. A drive run
/// and the journal reseed per step; the editor opens at zero and stays there
/// unless a host supplies its own seed.
pub const DEFAULT_ID_SEED: u32 = 0;

pub type TxnId = String;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransactionKind {
    /// A gesture: many applies, one entry or none.
    Preview,
    /// An edit card. Field edits fold into one entry on OK; Cancel rewinds.
    Edit,
    /// A dimension placement gesture: a projection and its insert, banked as
    /// one entry on commit or rewound on cancel.
    Placement,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TransactionSummary {
    pub id: TxnId,
    pub kind: TransactionKind,
}

/// The direction a history move travelled, for the host's UI events.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveDirection {
    Undo,
    Redo,
}

/// What one history move did, beyond moving the live document. The host reads
/// this to emit its editor events without keeping a second history.
#[derive(Clone, Debug)]
pub struct SessionMove<D, M> {
    pub direction: MoveDirection,
    pub entry: HistoryEntry<D, M>,
    /// True when the move stayed inside an open unsuppressed edit session.
    pub in_session: bool,
}

/// Options `begin` takes. `suppressed` is the edit-card form where every apply
/// is swallowed until one aggregate entry lands on commit; `baseline` lets a
/// preview own an independent rewind point instead of cloning the live doc.
/// `adopt` opens a placement over constraint rows that already exist (a label
/// edit), so the kind's value, sign and driven writes on them stay in the
/// gesture exactly as they do for a row the gesture inserted.
#[derive(Clone, Debug)]
pub struct BeginOptions<D> {
    pub suppressed: bool,
    pub baseline: Option<D>,
    pub adopt: Vec<String>,
}

impl<D> Default for BeginOptions<D> {
    fn default() -> Self {
        Self {
            suppressed: false,
            baseline: None,
            adopt: Vec::new(),
        }
    }
}

#[derive(Clone, Debug)]
struct Transaction<D, M> {
    id: TxnId,
    kind: TransactionKind,
    baseline: D,
    suppressed: bool,
    /// The undo depth when the edit opened; an in-session undo stops here.
    floor: usize,
    /// The redo depth when the edit opened; an in-session redo never reaches
    /// entries the pre-session timeline left behind.
    foreign_redo: usize,
    /// A preview that swallowed at least one scoped apply.
    touched: bool,
    /// A suppressed edit that swallowed a part-style write, which the session
    /// diff cannot see because it strips that field.
    style_touched: bool,
    /// The open placement's accumulated state.
    gesture: Option<PlacementGesture<M>>,
    /// The opening document a placement's first value write captured, for the
    /// kind's hook to reset later writes in that gesture.
    opening: Option<D>,
}

pub struct Session<D: Document, M: Mutation<D> + Clone> {
    doc: D,
    ctx: D::Context,
    history: History<D, M>,
    ids: IdSource,
    version: u64,
    transactions: Vec<Transaction<D, M>>,
    next_txn: u64,
    last_move: Option<SessionMove<D, M>>,
}

impl<D: Document, M: Mutation<D> + Clone> Session<D, M> {
    pub fn new(doc: D, ctx: D::Context, seed: u32) -> Self {
        Self::with_cap(doc, ctx, seed, DEFAULT_HISTORY_CAP)
    }

    pub fn with_cap(doc: D, ctx: D::Context, seed: u32, cap: usize) -> Self {
        Self {
            doc,
            ctx,
            history: History::new(cap),
            ids: IdSource::new(seed),
            version: 0,
            transactions: Vec::new(),
            next_txn: 0,
            last_move: None,
        }
    }

    pub fn doc(&self) -> &D {
        &self.doc
    }

    pub fn context(&self) -> &D::Context {
        &self.ctx
    }

    pub fn set_context(&mut self, ctx: D::Context) {
        self.ctx = ctx;
    }

    /// Bumped on every document change, undo, redo and rewinding cancel; a dead
    /// keystroke changes nothing, not even this counter.
    pub fn version(&self) -> u64 {
        self.version
    }

    pub fn history(&self) -> &History<D, M> {
        &self.history
    }

    pub fn undo_labels(&self) -> Vec<String> {
        self.history.undo_labels()
    }

    pub fn redo_labels(&self) -> Vec<String> {
        self.history.redo_labels()
    }

    pub fn undo_entries(&self) -> &[HistoryEntry<D, M>] {
        self.history.undo_entries()
    }

    pub fn redo_entries(&self) -> &[HistoryEntry<D, M>] {
        self.history.redo_entries()
    }

    pub fn id_index(&self) -> u64 {
        self.ids.index()
    }

    /// Move the id stream to a recorded position, the replay hook.
    pub fn seek_id(&mut self, index: u64) {
        self.ids.seek(index);
    }

    /// Replace the id sequence, the hook a drive step uses: `reseed(
    /// step_seed_for(doc_hash, step))` must mint exactly what the TS source does.
    pub fn reseed(&mut self, seed: u32) {
        self.ids = IdSource::new(seed);
    }

    pub fn transactions(&self) -> Vec<TransactionSummary> {
        self.transactions
            .iter()
            .map(|txn| TransactionSummary {
                id: txn.id.clone(),
                kind: txn.kind,
            })
            .collect()
    }

    pub fn transaction_baseline(&self, id: &str) -> Option<&D> {
        self.transaction_index(id)
            .map(|index| &self.transactions[index].baseline)
    }

    pub fn can_undo(&self) -> bool {
        match self.edit_txn() {
            Some(txn) if !txn.suppressed => self.history.undo_len() > txn.floor,
            _ => self.history.undo_len() > 0,
        }
    }

    pub fn can_redo(&self) -> bool {
        match self.edit_txn() {
            Some(txn) if !txn.suppressed => self.history.redo_len() > txn.foreign_redo,
            _ => self.history.redo_len() > 0,
        }
    }

    /// The move the last `undo` or `redo` performed, when it was a history
    /// move. A placement cancelled by undo has no entry and reports None.
    pub fn last_move(&self) -> Option<&SessionMove<D, M>> {
        self.last_move.as_ref()
    }

    /// Apply one mutation. A refused apply leaves the document, version and
    /// both stacks untouched; an open preview escapes first, as `DocSession`
    /// lets an edit escape a non-modal preview.
    pub fn execute(&mut self, mutation: &M) -> Result<Applied, Refusal> {
        self.apply_set(std::slice::from_ref(mutation), false, false)
    }

    /// Apply one gesture mutation inside an open preview. It records nothing;
    /// the preview's commit banks the whole gesture as one entry (or cancels it).
    /// An ordinary `execute` is the escape hatch: it commits the preview first.
    pub fn apply_preview(&mut self, mutation: &M) -> Result<Applied, Refusal> {
        if self.preview_index().is_none() {
            return Err(Refusal::refused("no preview is open"));
        }
        self.apply_set(std::slice::from_ref(mutation), false, true)
    }

    /// All or nothing, one entry. An empty group is an ok with no entry.
    pub fn execute_group(&mut self, mutations: &[M]) -> Result<Applied, Refusal> {
        if mutations.is_empty() {
            return Ok(Applied::empty());
        }
        self.apply_set(mutations, true, false)
    }

    fn apply_set(
        &mut self,
        mutations: &[M],
        group: bool,
        preview_gesture: bool,
    ) -> Result<Applied, Refusal> {
        let current = self.doc.clone();
        let mut next = current.clone();
        // A placement-scope apply keeps the kind's opening snapshot slot and
        // lets its hook restore the clone ahead of each reducer. The commit or
        // rewind of the gesture owns the snapshot's lifetime.
        let placement_open = self.placement_index().filter(|&index| {
            self.transactions[index]
                .gesture
                .as_ref()
                .is_some_and(|gesture| M::placement_swallows(gesture, mutations))
        });
        let mut opening = placement_open.and_then(|index| self.transactions[index].opening.clone());
        let mut applied = Applied::empty();
        let mut all_idempotent = true;
        let mut inserted: Vec<String> = Vec::new();
        for mutation in mutations {
            // A group's later mutation sees what the earlier ones wrote, so its
            // pre-apply document is the running clone. A single apply's is the
            // starting document.
            let step_before = group.then(|| next.clone());
            let before_ref = step_before.as_ref().unwrap_or(&current);
            if let Some(index) = placement_open {
                if let Some(gesture) = self.transactions[index].gesture.as_ref() {
                    M::placement_rewind(
                        &mut opening,
                        before_ref,
                        &mut next,
                        gesture,
                        std::slice::from_ref(mutation),
                    );
                }
            }
            let part = mutation.apply(&mut next, &self.ctx, &mut self.ids)?;
            if let Some(id) = mutation.after_apply(before_ref, &mut next) {
                inserted.push(id);
            }
            applied.created.extend(part.created);
            applied.touched.extend(part.touched);
            if part.scaled.is_some() {
                // One scale per set: the gesture that scales is the first
                // length dimension, never a chain. A later step would be a
                // different decision the caller cannot follow as one camera move.
                applied.scaled = part.scaled;
            }
            all_idempotent &= mutation.idempotent();
        }
        // The kind's own write that belongs to the edit rather than one reducer
        // runs on the clone, before the dead-step test: a refused or dead step
        // must leave the whole document untouched.
        M::finish_set(&current, &mut next, &inserted, mutations, &self.ctx);
        let dead = mutations[0].dead_step(&current, &next, group, all_idempotent);
        if dead {
            return Ok(Applied::empty());
        }
        // A preview open with this apply is an escape unless every mutation is
        // in its scope: the popover is non-modal, so an edit mid-preview folds
        // the pending colour into its own entry. An explicit gesture apply
        // (`apply_preview`) never escapes.
        let in_preview_scope = mutations.iter().all(|mutation| mutation.preview_scope());
        if !preview_gesture && self.preview_index().is_some() && !in_preview_scope {
            self.commit_preview_for_escape(&mutations[0].label(), Some(mutations[0].clone()));
        }
        // A placement resolves before any ordinary push. Its own gesture
        // mutations are withheld; anything else commits it first, so half a
        // gesture can never be left open behind an unrelated edit.
        let mut placement_scope = false;
        if let Some(index) = self.placement_index() {
            let gesture = self.transactions[index].gesture.clone().unwrap_or_default();
            if M::placement_swallows(&gesture, mutations) {
                placement_scope = true;
            } else {
                self.commit_at(index, None, None);
            }
        }
        if placement_scope {
            let index = self.placement_index().expect("a placement just swallowed");
            self.transactions[index].opening = opening;
            let gesture = self.transactions[index]
                .gesture
                .as_mut()
                .expect("a placement owns a gesture");
            M::placement_record(gesture, mutations, &applied.created);
        }
        let label = mutations[0].label();
        if self.is_suppressed_edit() {
            if mutations.iter().any(|mutation| mutation.writes_style()) {
                if let Some(index) = self.edit_index() {
                    self.transactions[index].style_touched = true;
                }
            }
            self.doc = next;
            self.version += 1;
        } else if placement_scope {
            self.doc = next;
            self.version += 1;
        } else if let Some(index) = self.preview_index() {
            self.transactions[index].touched = true;
            self.doc = next;
            self.version += 1;
        } else {
            self.record(label, Some(mutations[0].clone()), current, next);
        }
        Ok(applied)
    }

    pub fn begin(&mut self, kind: TransactionKind) -> Result<TxnId, Refusal> {
        self.begin_with(kind, BeginOptions::default())
    }

    pub fn begin_with(
        &mut self,
        kind: TransactionKind,
        options: BeginOptions<D>,
    ) -> Result<TxnId, Refusal> {
        match kind {
            TransactionKind::Preview => {
                if self.preview_index().is_some() {
                    return Err(Refusal::new(
                        RefusalCode::PreviewAlreadyOpen,
                        "a preview is already open",
                    ));
                }
                if self.edit_txn().is_some() {
                    return Err(Refusal::new(
                        RefusalCode::PreviewOverSession,
                        "an edit session owns the document",
                    ));
                }
                let baseline = options.baseline.unwrap_or_else(|| self.doc.clone());
                Ok(self.open_transaction(kind, baseline, false, 0, 0, None))
            }
            TransactionKind::Edit => {
                if self.edit_txn().is_some() {
                    return Err(Refusal::new(
                        RefusalCode::EditAlreadyOpen,
                        "an edit session is already open",
                    ));
                }
                // A preview open at session start is a defined edge: resolve it
                // first, with its own entry, so the baseline is taken after it.
                if self.preview_index().is_some() {
                    self.commit_preview_for_fallback();
                }
                let baseline = self.doc.clone();
                let floor = self.history.undo_len();
                let foreign_redo = self.history.redo_len();
                self.history.save_snapshot();
                Ok(self.open_transaction(
                    kind,
                    baseline,
                    options.suppressed,
                    floor,
                    foreign_redo,
                    None,
                ))
            }
            TransactionKind::Placement => {
                if let Some(index) = self.placement_index() {
                    let gesture = self.transactions[index].gesture.as_ref();
                    let empty = gesture.is_some_and(|gesture| gesture.constraint_ids.is_empty());
                    // A label edit re-begins before every live write, so a
                    // gesture an unrelated edit stole is reopened. Over rows
                    // the open gesture already holds that is the same edit,
                    // and it joins rather than banking per keystroke.
                    let holds_adopted = !options.adopt.is_empty()
                        && gesture.is_some_and(|gesture| {
                            options
                                .adopt
                                .iter()
                                .all(|id| gesture.constraint_ids.contains(id))
                        });
                    if holds_adopted {
                        return Ok(self.transactions[index].id.clone());
                    }
                    // A later pick in the same gesture joins the open placement:
                    // re-beginning must not move the baseline cancel promised.
                    // An adopting begin is a label edit, a finished thing of its
                    // own, so it never joins: the open gesture banks whatever
                    // it changed (nothing when it only armed) and a fresh one
                    // opens over the adopted rows.
                    if empty && options.adopt.is_empty() {
                        return Ok(self.transactions[index].id.clone());
                    }
                    // The previous insert's editor was never resolved: its
                    // gesture is finished and banks its entry.
                    self.commit_at(index, None, None);
                }
                let baseline = self.doc.clone();
                let gesture = PlacementGesture {
                    constraint_ids: options.adopt.into_iter().collect(),
                    ..PlacementGesture::default()
                };
                Ok(self.open_transaction(kind, baseline, false, 0, 0, Some(gesture)))
            }
        }
    }

    /// Finish a transaction. `label` names a preview's entry and a suppressed
    /// edit's aggregate; an unsuppressed edit already recorded each action.
    /// Returns true when the commit pushed an entry.
    pub fn commit(
        &mut self,
        id: &str,
        label: Option<&str>,
        meta: Option<M>,
    ) -> Result<bool, Refusal> {
        let index = self.transaction_index(id).ok_or_else(unknown_transaction)?;
        Ok(self.commit_at(index, label.map(str::to_string), meta))
    }

    /// Cancel a transaction. Returns true when the rewind changed the document.
    pub fn cancel(&mut self, id: &str) -> Result<bool, Refusal> {
        let index = self.transaction_index(id).ok_or_else(unknown_transaction)?;
        Ok(self.cancel_at(index))
    }

    /// Undo, exactly as `DocSession.move('undo')`: an open placement is the
    /// gesture's own undo, open work is resolved first, and an unsuppressed
    /// edit moves inside its own window.
    pub fn undo(&mut self) -> bool {
        self.last_move = None;
        if let Some(index) = self.placement_index() {
            self.cancel_at(index);
            return true;
        }
        self.commit_open_work_before_history();
        if self.edit_txn().is_some_and(|txn| !txn.suppressed) {
            if !self.can_undo() {
                return false;
            }
            return self.move_in_session(true);
        }
        self.move_outside_session(true)
    }

    pub fn redo(&mut self) -> bool {
        self.last_move = None;
        if let Some(index) = self.placement_index() {
            self.commit_at(index, None, None);
        }
        self.commit_open_work_before_history();
        if self.edit_txn().is_some_and(|txn| !txn.suppressed) {
            if !self.can_redo() {
                return false;
            }
            return self.move_in_session(false);
        }
        self.move_outside_session(false)
    }

    /// A typed, non-recording write of solver-derived content: bake solved
    /// geometry, install a resolved kind, reconcile the derived style. It bumps
    /// the version and records no history entry, and it is refused when the
    /// caller's captured base version is stale, exactly as the browser drops a
    /// stale solve response. An open transaction does not make it ambiguous:
    /// transaction push decisions compare authored content only.
    pub fn apply_derived(&mut self, doc: D, base_version: u64) -> Result<(), Refusal> {
        if base_version != self.version {
            return Err(Refusal::new(
                RefusalCode::StaleDerived,
                "the derived write is based on a stale document version",
            ));
        }
        if doc == self.doc {
            return Ok(());
        }
        self.doc = doc;
        self.version += 1;
        Ok(())
    }

    /// Record a caller-supplied snapshot as an edit entry. The host's contract
    /// suite uses it directly; the transaction paths push through `record`.
    pub fn push_undo(&mut self, label: &str, doc: D, meta: Option<M>) -> usize {
        let trimmed = self.history.push_snapshot(label.to_string(), doc, meta);
        self.note_push(trimmed);
        trimmed
    }

    fn commit_preview_for_escape(&mut self, label: &str, meta: Option<M>) {
        if let Some(index) = self.preview_index() {
            self.commit_at(index, Some(label.to_string()), meta);
        }
    }

    fn commit_preview_for_fallback(&mut self) {
        if let Some(index) = self.preview_index() {
            match M::preview_fallback() {
                Some((label, meta)) => {
                    self.commit_at(index, Some(label), Some(meta));
                }
                None => {
                    self.commit_at(index, Some("commit preview".to_string()), None);
                }
            }
        }
    }

    fn commit_at(&mut self, index: usize, label: Option<String>, meta: Option<M>) -> bool {
        let txn = self.transactions.remove(index);
        match txn.kind {
            TransactionKind::Preview => {
                let composed = M::preview_label(&txn.baseline, &self.doc);
                let differs = self.doc.differs_for_session(&txn.baseline);
                if differs || (txn.touched && composed.is_some()) {
                    let label = composed
                        .clone()
                        .or(label)
                        .unwrap_or_else(|| "commit preview".to_string());
                    let meta = M::preview_meta(&label, composed.is_some()).or(meta);
                    let trimmed = self.history.push_snapshot(label, txn.baseline, meta);
                    self.note_push(trimmed);
                    self.version += 1;
                    return true;
                }
                false
            }
            TransactionKind::Edit => {
                // A placement still open at the session boundary is resolved
                // here: its entry must land before the aggregate's cancel point,
                // or it would outlive the session and bank a second entry later.
                // A suppressed session already swallowed its mutations, so its
                // aggregate covers them and the transaction is only dropped.
                if let Some(placement) = self.placement_index() {
                    if txn.suppressed {
                        self.transactions.remove(placement);
                    } else {
                        self.commit_at(placement, None, None);
                    }
                }
                let push = txn.suppressed
                    && (self.doc.differs_for_session(&txn.baseline) || txn.style_touched);
                self.history.clear_snapshot();
                if push {
                    let label = label
                        .or_else(|| M::edit_label(&self.ctx))
                        .unwrap_or_else(|| "edit".to_string());
                    let meta = meta.or_else(|| M::edit_meta(&self.ctx));
                    let trimmed = self.history.push_snapshot(label, txn.baseline, meta);
                    self.note_push(trimmed);
                    self.version += 1;
                    true
                } else {
                    false
                }
            }
            TransactionKind::Placement => {
                if self.doc.differs_for_session(&txn.baseline) {
                    let gesture = txn.gesture.unwrap_or_default();
                    let label = M::placement_label(&gesture);
                    let meta = gesture
                        .mutation
                        .clone()
                        .or_else(|| M::preview_meta(&label, false))
                        .or(meta);
                    let trimmed = self.history.push_snapshot(label, txn.baseline, meta);
                    self.note_push(trimmed);
                    self.version += 1;
                    true
                } else {
                    false
                }
            }
        }
    }

    fn cancel_at(&mut self, index: usize) -> bool {
        let txn = self.transactions.remove(index);
        // The session baseline predates any open placement, so the rewind below
        // removes that gesture's work too; dropping it keeps a cancelled
        // boundary from leaving a transaction open against a doc it no longer
        // describes.
        if txn.kind == TransactionKind::Edit {
            if let Some(placement) = self.placement_index() {
                self.transactions.remove(placement);
            }
        }
        let rewound = self.doc != txn.baseline;
        if rewound {
            self.doc = txn.baseline;
            self.version += 1;
        }
        if txn.kind == TransactionKind::Edit {
            self.history.restore_snapshot();
        }
        rewound
    }

    /// The `DocSession` rule before any history move: a suppressed edit whose
    /// aggregate would push commits first, otherwise a changed preview commits.
    fn commit_open_work_before_history(&mut self) {
        if self.suppressed_edit_would_push() {
            if let Some(index) = self.edit_index() {
                self.commit_at(index, None, None);
            }
        } else if let Some(index) = self.preview_index() {
            let push = self.would_push_preview(index);
            if push {
                self.commit_preview_for_fallback();
            }
        }
    }

    fn would_push_preview(&self, index: usize) -> bool {
        let txn = &self.transactions[index];
        let composed = M::preview_label(&txn.baseline, &self.doc);
        self.doc.differs_for_session(&txn.baseline) || (txn.touched && composed.is_some())
    }

    fn move_in_session(&mut self, undo: bool) -> bool {
        let options = HistoryMoveOptions {
            preserve_snapshot: true,
        };
        let entry = if undo {
            self.history.undo_with(&self.doc, options)
        } else {
            self.history.redo_with(&self.doc, options)
        };
        match entry {
            Some(entry) => {
                self.doc = entry.doc.clone();
                self.version += 1;
                self.last_move = Some(SessionMove {
                    direction: if undo {
                        MoveDirection::Undo
                    } else {
                        MoveDirection::Redo
                    },
                    entry,
                    in_session: true,
                });
                true
            }
            None => false,
        }
    }

    fn move_outside_session(&mut self, undo: bool) -> bool {
        let available = if undo {
            self.history.undo_len()
        } else {
            self.history.redo_len()
        };
        if available == 0 {
            return false;
        }
        self.history.clear_snapshot();
        self.transactions.clear();
        let entry = if undo {
            self.history.undo(&self.doc)
        } else {
            self.history.redo(&self.doc)
        };
        match entry {
            Some(entry) => {
                self.doc = entry.doc.clone();
                self.version += 1;
                self.last_move = Some(SessionMove {
                    direction: if undo {
                        MoveDirection::Undo
                    } else {
                        MoveDirection::Redo
                    },
                    entry,
                    in_session: false,
                });
                true
            }
            None => false,
        }
    }

    fn record(&mut self, label: String, meta: Option<M>, before: D, after: D) -> usize {
        let trimmed = self.history.push(label, &before, meta);
        self.note_push(trimmed);
        self.doc = after;
        self.version += 1;
        trimmed
    }

    /// Keep an open session's floor and foreign-redo markers true after a push.
    fn note_push(&mut self, trimmed: usize) {
        if let Some(index) = self.edit_index() {
            let txn = &mut self.transactions[index];
            txn.foreign_redo = 0;
            if trimmed > 0 {
                txn.floor = txn.floor.saturating_sub(trimmed);
            }
        }
    }

    fn open_transaction(
        &mut self,
        kind: TransactionKind,
        baseline: D,
        suppressed: bool,
        floor: usize,
        foreign_redo: usize,
        gesture: Option<PlacementGesture<M>>,
    ) -> TxnId {
        self.next_txn += 1;
        let id = format!("txn-{}", self.next_txn);
        self.transactions.push(Transaction {
            id: id.clone(),
            kind,
            baseline,
            suppressed,
            floor,
            foreign_redo,
            touched: false,
            style_touched: false,
            gesture,
            opening: None,
        });
        id
    }

    fn preview_index(&self) -> Option<usize> {
        self.transactions
            .iter()
            .position(|txn| txn.kind == TransactionKind::Preview)
    }

    fn edit_index(&self) -> Option<usize> {
        self.transactions
            .iter()
            .position(|txn| txn.kind == TransactionKind::Edit)
    }

    fn placement_index(&self) -> Option<usize> {
        self.transactions
            .iter()
            .position(|txn| txn.kind == TransactionKind::Placement)
    }

    fn edit_txn(&self) -> Option<&Transaction<D, M>> {
        self.edit_index().map(|index| &self.transactions[index])
    }

    fn is_suppressed_edit(&self) -> bool {
        self.edit_txn().is_some_and(|txn| txn.suppressed)
    }

    /// A suppressed edit only needs resolving before a history move when its
    /// aggregate would push; an unchanged one is left for the move's own
    /// transaction teardown, exactly as `DocSession` keeps it open on a dead
    /// keystroke.
    fn suppressed_edit_would_push(&self) -> bool {
        self.edit_txn().is_some_and(|txn| {
            txn.suppressed && (self.doc.differs_for_session(&txn.baseline) || txn.style_touched)
        })
    }

    fn transaction_index(&self, id: &str) -> Option<usize> {
        self.transactions.iter().position(|txn| txn.id == id)
    }
}

fn unknown_transaction() -> Refusal {
    Refusal::new(
        RefusalCode::UnknownTransaction,
        "no open transaction with that id",
    )
}

#[cfg(test)]
mod tests;
