//! The Rust counterpart of `session/DocSession.ts` minus solve scheduling.
//!
//! The session owns one live document, its history, its open transactions, the
//! context its reducers read, and the seeded id source. Every document change
//! goes through `execute` or `execute_group` (or a transaction boundary), which
//! is what makes undo, redo and replay a property of one path.

use serde::{Deserialize, Serialize};

use crate::document::{Applied, Document, Idempotence, Mutation};
use crate::history::{History, HistoryMoveOptions};
use crate::ids::IdSource;
use crate::refusal::{Refusal, RefusalCode};

/// History depth, the same production cap `session/History` runs under.
pub const DEFAULT_HISTORY_CAP: usize = 50;
/// The default seed when a caller does not draw one from crypto. A drive run
/// reseeds per step; the app seeds from `cryptoGenerationSeed()`.
pub const DEFAULT_ID_SEED: u32 = 0;

pub type TxnId = String;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransactionKind {
    /// A gesture: many applies, one entry or none.
    Preview,
    /// An edit card. Field edits fold into one entry on OK; Cancel rewinds.
    Edit,
    /// Reserved for the part port; refused until then.
    Placement,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TransactionSummary {
    pub id: TxnId,
    pub kind: TransactionKind,
}

/// Options `begin` takes. `suppressed` is the edit-card form where every apply
/// is swallowed until one aggregate entry lands on commit; `baseline` lets a
/// preview own an independent rewind point instead of cloning the live doc.
#[derive(Clone, Debug)]
pub struct BeginOptions<D> {
    pub suppressed: bool,
    pub baseline: Option<D>,
}

impl<D> Default for BeginOptions<D> {
    fn default() -> Self {
        Self {
            suppressed: false,
            baseline: None,
        }
    }
}

#[derive(Clone, Debug)]
struct Transaction<D> {
    id: TxnId,
    kind: TransactionKind,
    baseline: D,
    suppressed: bool,
    /// The undo depth when the edit opened; an in-session undo stops here.
    floor: usize,
    /// The redo depth when the edit opened; an in-session redo never reaches
    /// entries the pre-session timeline left behind.
    foreign_redo: usize,
}

pub struct Session<D: Document, M: Mutation<D>> {
    doc: D,
    ctx: D::Context,
    history: History<D>,
    ids: IdSource,
    version: u64,
    transactions: Vec<Transaction<D>>,
    next_txn: u64,
    marker: std::marker::PhantomData<fn() -> M>,
}

impl<D: Document, M: Mutation<D>> Session<D, M> {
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
            marker: std::marker::PhantomData,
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

    pub fn history(&self) -> &History<D> {
        &self.history
    }

    pub fn undo_labels(&self) -> Vec<String> {
        self.history.undo_labels()
    }

    pub fn redo_labels(&self) -> Vec<String> {
        self.history.redo_labels()
    }

    pub fn id_index(&self) -> u64 {
        self.ids.index()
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

    /// Apply one mutation. A refused apply leaves the document, version and
    /// both stacks untouched; an open preview commits first, as `DocSession`
    /// lets an edit escape a non-modal preview.
    pub fn execute(&mut self, mutation: &M) -> Result<Applied, Refusal> {
        let current = self.doc.clone();
        let mut next = current.clone();
        let applied = mutation.apply(&mut next, &self.ctx, &mut self.ids)?;
        if Idempotence::of(mutation.idempotent()).is_idempotent() && next == current {
            return Ok(Applied::empty());
        }
        // The escape only happens after the apply succeeded and changed the
        // document: a refused or dead step must leave the preview open and the
        // stacks untouched.
        if self.preview_index().is_some() {
            self.commit_preview_for_escape(&mutation.label())?;
        }
        if self.is_suppressed_edit() {
            self.doc = next;
            self.version += 1;
        } else {
            self.record(mutation.label(), current, next);
        }
        Ok(applied)
    }

    /// Apply one gesture mutation inside an open preview. It records nothing;
    /// the preview's commit banks the whole gesture as one entry (or cancels it).
    /// An ordinary `execute` is the escape hatch: it commits the preview first.
    pub fn apply_preview(&mut self, mutation: &M) -> Result<Applied, Refusal> {
        if self.preview_index().is_none() {
            return Err(Refusal::refused("no preview is open"));
        }
        let current = self.doc.clone();
        let mut next = current.clone();
        let applied = mutation.apply(&mut next, &self.ctx, &mut self.ids)?;
        if Idempotence::of(mutation.idempotent()).is_idempotent() && next == current {
            return Ok(Applied::empty());
        }
        self.doc = next;
        self.version += 1;
        Ok(applied)
    }

    /// All or nothing, one entry. An empty group is an ok with no entry.
    pub fn execute_group(&mut self, mutations: &[M]) -> Result<Applied, Refusal> {
        if mutations.is_empty() {
            return Ok(Applied::empty());
        }
        let current = self.doc.clone();
        let mut next = current.clone();
        let mut applied = Applied::empty();
        let mut all_idempotent = true;
        for mutation in mutations {
            let part = mutation.apply(&mut next, &self.ctx, &mut self.ids)?;
            applied.created.extend(part.created);
            applied.touched.extend(part.touched);
            all_idempotent &= mutation.idempotent();
        }
        if all_idempotent && next == current {
            return Ok(Applied::empty());
        }
        if self.preview_index().is_some() {
            self.commit_preview_for_escape(&mutations[0].label())?;
        }
        if self.is_suppressed_edit() {
            self.doc = next;
            self.version += 1;
        } else {
            self.record(mutations[0].label(), current, next);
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
                Ok(self.open_transaction(kind, baseline, false, 0, 0))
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
                    self.commit_preview_for_escape("commit preview")?;
                }
                let baseline = self.doc.clone();
                let floor = self.history.undo_len();
                let foreign_redo = self.history.redo_len();
                self.history.save_snapshot();
                Ok(self.open_transaction(kind, baseline, options.suppressed, floor, foreign_redo))
            }
            TransactionKind::Placement => Err(Refusal::refused(
                "placement transactions are not implemented until the part document port",
            )),
        }
    }

    /// Finish a transaction. `label` names a preview's entry and a suppressed
    /// edit's aggregate; an unsuppressed edit already recorded each action.
    pub fn commit(&mut self, id: &str, label: Option<&str>) -> Result<(), Refusal> {
        let index = self.transaction_index(id).ok_or_else(unknown_transaction)?;
        self.commit_at(index, label.map(str::to_string));
        Ok(())
    }

    pub fn cancel(&mut self, id: &str) -> Result<(), Refusal> {
        let index = self.transaction_index(id).ok_or_else(unknown_transaction)?;
        self.cancel_at(index);
        Ok(())
    }

    /// Undo. An open preview is cancelled (the gesture disappears, no entry); a
    /// suppressed edit is committed first when it would push; an unsuppressed
    /// edit moves inside its own window and keeps the transaction, while a move
    /// at its floor is a dead keystroke.
    pub fn undo(&mut self) -> bool {
        if let Some(index) = self.preview_index() {
            self.cancel_at(index);
            return true;
        }
        if let Some(index) = self
            .edit_index()
            .filter(|_| self.suppressed_edit_would_push())
        {
            self.commit_at(index, None);
        }
        if self.edit_txn().is_some_and(|txn| !txn.suppressed) {
            if !self.can_undo() {
                return false;
            }
            return self.move_in_session(true);
        }
        self.move_outside_session(true)
    }

    pub fn redo(&mut self) -> bool {
        if let Some(index) = self.preview_index() {
            self.commit_at(index, Some("commit preview".to_string()));
        }
        if let Some(index) = self
            .edit_index()
            .filter(|_| self.suppressed_edit_would_push())
        {
            self.commit_at(index, None);
        }
        if self.edit_txn().is_some_and(|txn| !txn.suppressed) {
            if !self.can_redo() {
                return false;
            }
            return self.move_in_session(false);
        }
        self.move_outside_session(false)
    }

    fn commit_preview_for_escape(&mut self, label: &str) -> Result<(), Refusal> {
        if let Some(index) = self.preview_index() {
            self.commit_at(index, Some(label.to_string()));
        }
        Ok(())
    }

    fn commit_at(&mut self, index: usize, label: Option<String>) {
        let txn = self.transactions.remove(index);
        match txn.kind {
            TransactionKind::Preview => {
                if self.doc != txn.baseline {
                    let label = label.unwrap_or_else(|| "commit preview".to_string());
                    self.history.push_snapshot(label, txn.baseline, None);
                    self.version += 1;
                }
            }
            TransactionKind::Edit => {
                let push = txn.suppressed && self.doc != txn.baseline;
                self.history.clear_snapshot();
                if push {
                    let label = label.unwrap_or_else(|| "edit".to_string());
                    self.history.push_snapshot(label, txn.baseline, None);
                    self.version += 1;
                }
            }
            TransactionKind::Placement => {}
        }
    }

    fn cancel_at(&mut self, index: usize) {
        let txn = self.transactions.remove(index);
        let rewound = self.doc != txn.baseline;
        if rewound {
            self.doc = txn.baseline;
            self.version += 1;
        }
        if txn.kind == TransactionKind::Edit {
            self.history.restore_snapshot();
        }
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
                self.doc = entry.doc;
                self.version += 1;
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
                self.doc = entry.doc;
                self.version += 1;
                true
            }
            None => false,
        }
    }

    fn record(&mut self, label: String, before: D, after: D) -> usize {
        let trimmed = self.history.push(label, &before, None);
        if let Some(index) = self.edit_index() {
            let txn = &mut self.transactions[index];
            txn.foreign_redo = 0;
            txn.floor = txn.floor.saturating_sub(trimmed);
        }
        self.doc = after;
        self.version += 1;
        trimmed
    }

    fn open_transaction(
        &mut self,
        kind: TransactionKind,
        baseline: D,
        suppressed: bool,
        floor: usize,
        foreign_redo: usize,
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

    fn edit_txn(&self) -> Option<&Transaction<D>> {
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
        self.edit_txn()
            .is_some_and(|txn| txn.suppressed && self.doc != txn.baseline)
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
