//! The pure undo/redo machine, a port of `session/History.ts`.
//!
//! It owns the two stacks and the one pre-session snapshot slot, never the live
//! document: callers pass the departing document into undo/redo and receive the
//! entry whose document is now live. The cap trims the oldest entry and reports
//! how many it dropped, so a session floor can follow it down.

/// One entry: the label the UI shows, the snapshot a move restores, and an
/// optional caller payload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryEntry<D, M = ()> {
    pub label: String,
    pub doc: D,
    pub meta: Option<M>,
}

/// The stacks as `mark` saw them, for rolling a compound step back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryMark<D, M = ()> {
    pub undo: Vec<HistoryEntry<D, M>>,
    pub redo: Vec<HistoryEntry<D, M>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HistoryMoveOptions {
    /// An undo inside an open session leaves the pre-session restore point
    /// valid: the stacks it parked below the session floor still describe the
    /// document a later cancel rewinds to. The default invalidates it.
    pub preserve_snapshot: bool,
}

#[derive(Clone, Debug)]
pub struct History<D, M = ()> {
    undo_stack: Vec<HistoryEntry<D, M>>,
    redo_stack: Vec<HistoryEntry<D, M>>,
    snapshot: Option<HistoryMark<D, M>>,
    cap: usize,
}

impl<D: Clone, M: Clone> History<D, M> {
    pub fn new(cap: usize) -> Self {
        Self {
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            snapshot: None,
            cap,
        }
    }

    pub fn undo_labels(&self) -> Vec<String> {
        self.undo_stack
            .iter()
            .map(|entry| entry.label.clone())
            .collect()
    }

    pub fn redo_labels(&self) -> Vec<String> {
        self.redo_stack
            .iter()
            .map(|entry| entry.label.clone())
            .collect()
    }

    pub fn undo_len(&self) -> usize {
        self.undo_stack.len()
    }

    pub fn redo_len(&self) -> usize {
        self.redo_stack.len()
    }

    pub fn undo_entries(&self) -> &[HistoryEntry<D, M>] {
        &self.undo_stack
    }

    pub fn redo_entries(&self) -> &[HistoryEntry<D, M>] {
        &self.redo_stack
    }

    /// Append a clone of `doc` and return how many oldest entries the cap
    /// trimmed off the bottom.
    pub fn push(&mut self, label: impl Into<String>, doc: &D, meta: Option<M>) -> usize {
        self.push_entry(HistoryEntry {
            label: label.into(),
            doc: doc.clone(),
            meta,
        })
    }

    /// For a caller that already owns an independent snapshot (a preview or a
    /// session baseline): cloning it again would only copy a throwaway.
    pub fn push_snapshot(&mut self, label: impl Into<String>, doc: D, meta: Option<M>) -> usize {
        self.push_entry(HistoryEntry {
            label: label.into(),
            doc,
            meta,
        })
    }

    pub fn undo(&mut self, current: &D) -> Option<HistoryEntry<D, M>> {
        self.undo_with(current, HistoryMoveOptions::default())
    }

    pub fn redo(&mut self, current: &D) -> Option<HistoryEntry<D, M>> {
        self.redo_with(current, HistoryMoveOptions::default())
    }

    pub fn undo_with(
        &mut self,
        current: &D,
        options: HistoryMoveOptions,
    ) -> Option<HistoryEntry<D, M>> {
        self.move_entry(true, current, options)
    }

    pub fn redo_with(
        &mut self,
        current: &D,
        options: HistoryMoveOptions,
    ) -> Option<HistoryEntry<D, M>> {
        self.move_entry(false, current, options)
    }

    /// The two stacks as they are, so a compound step can be rolled back whole
    /// even when capped pushes dropped its oldest entries.
    pub fn mark(&self) -> HistoryMark<D, M> {
        HistoryMark {
            undo: self.undo_stack.clone(),
            redo: self.redo_stack.clone(),
        }
    }

    /// Put both stacks back as `mark` saw them. Pairing contract as
    /// `restore_snapshot`: the caller restores the live document itself.
    pub fn rollback_to(&mut self, mark: HistoryMark<D, M>) {
        self.undo_stack = mark.undo;
        self.redo_stack = mark.redo;
        self.snapshot = None;
    }

    pub fn save_snapshot(&mut self) {
        self.snapshot = Some(self.mark());
    }

    /// Pairing contract: the caller must have rewound the live document to the
    /// snapshot before calling. This restores the stacks and nothing else.
    pub fn restore_snapshot(&mut self) -> bool {
        match self.snapshot.take() {
            Some(mark) => {
                self.undo_stack = mark.undo;
                self.redo_stack = mark.redo;
                true
            }
            None => false,
        }
    }

    pub fn clear_snapshot(&mut self) {
        self.snapshot = None;
    }

    pub fn clear(&mut self) {
        self.undo_stack.clear();
        self.redo_stack.clear();
        self.snapshot = None;
    }

    fn push_entry(&mut self, entry: HistoryEntry<D, M>) -> usize {
        self.undo_stack.push(entry);
        let overflow = self.undo_stack.len().saturating_sub(self.cap);
        if overflow > 0 {
            self.undo_stack.drain(0..overflow);
        }
        // A fresh edit invalidates any redo branch.
        self.redo_stack.clear();
        overflow
    }

    fn move_entry(
        &mut self,
        undo: bool,
        current: &D,
        options: HistoryMoveOptions,
    ) -> Option<HistoryEntry<D, M>> {
        let entry = if undo {
            self.undo_stack.pop()?
        } else {
            self.redo_stack.pop()?
        };
        // The counterpart carries the entry's label and meta plus a clone of the
        // document being left behind, so the same step round-trips both ways.
        let counterpart = HistoryEntry {
            label: entry.label.clone(),
            doc: current.clone(),
            meta: entry.meta.clone(),
        };
        if undo {
            self.redo_stack.push(counterpart);
        } else {
            self.undo_stack.push(counterpart);
        }
        if !options.preserve_snapshot {
            self.snapshot = None;
        }
        Some(entry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Debug, PartialEq, Eq)]
    struct Doc {
        label: String,
        items: Vec<i32>,
    }

    fn doc(label: &str, items: &[i32]) -> Doc {
        Doc {
            label: label.to_string(),
            items: items.to_vec(),
        }
    }

    fn history(cap: usize) -> History<Doc> {
        History::new(cap)
    }

    #[test]
    fn mark_and_rollback_restore_both_stacks() {
        let mut history = history(50);
        history.push("keep", &doc("a", &[]), None);
        history.push("undone", &doc("b", &[]), None);
        history.undo(&doc("c", &[]));
        let mark = history.mark();
        history.push("x", &doc("d", &[]), None);
        history.push("y", &doc("e", &[]), None);
        history.rollback_to(mark);
        assert_eq!(history.undo_labels(), ["keep"]);
        assert_eq!(history.redo_labels(), ["undone"]);
    }

    #[test]
    fn rollback_restores_a_capped_stack_the_compound_step_trimmed() {
        let mut history = history(3);
        for label in ["a", "b", "c"] {
            history.push(label, &doc(label, &[]), None);
        }
        let mark = history.mark();
        history.push("x", &doc("x", &[]), None);
        history.push("y", &doc("y", &[]), None);
        assert_eq!(history.undo_labels(), ["c", "x", "y"]);
        history.rollback_to(mark);
        assert_eq!(history.undo_labels(), ["a", "b", "c"]);
    }

    #[test]
    fn push_undo_and_redo_round_trip() {
        let mut history = history(50);
        let a = doc("a", &[]);
        let b = doc("b", &[]);
        history.push("one", &a, None);
        history.push("two", &b, None);
        assert_eq!(history.undo_labels(), ["one", "two"]);
        assert_eq!(history.redo_labels(), Vec::<String>::new());

        let entry = history.undo(&b).unwrap();
        assert_eq!(entry.label, "two");
        assert_eq!(entry.doc, b);
        assert_eq!(history.undo_labels(), ["one"]);
        assert_eq!(history.redo_labels(), ["two"]);

        let entry = history.redo(&a).unwrap();
        assert_eq!(entry.label, "two");
        assert_eq!(entry.doc, b);
        assert_eq!(history.undo_labels(), ["one", "two"]);
        assert_eq!(history.redo_labels(), Vec::<String>::new());
    }

    #[test]
    fn empty_stacks_are_inert() {
        let mut history = history(50);
        assert!(history.undo(&doc("a", &[])).is_none());
        assert!(history.redo(&doc("a", &[])).is_none());
        assert_eq!(history.undo_len(), 0);
        assert_eq!(history.redo_len(), 0);
    }

    #[test]
    fn undo_does_not_move_when_only_redo_is_populated() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.undo(&doc("a", &[]));
        assert!(history.undo(&doc("a", &[])).is_none());
        assert_eq!(history.undo_labels(), Vec::<String>::new());
        assert_eq!(history.redo_labels(), ["one"]);
    }

    #[test]
    fn a_push_clears_the_redo_branch() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.undo(&doc("a", &[]));
        assert_eq!(history.redo_labels(), ["one"]);
        history.push("two", &doc("b", &[]), None);
        assert_eq!(history.redo_labels(), Vec::<String>::new());
        assert_eq!(history.undo_labels(), ["two"]);
    }

    #[test]
    fn keeps_labels_oldest_first() {
        let mut history = history(50);
        history.push("first", &doc("a", &[]), None);
        history.push("second", &doc("b", &[]), None);
        history.push("third", &doc("c", &[]), None);
        assert_eq!(history.undo_labels(), ["first", "second", "third"]);
    }

    #[test]
    fn the_cap_drops_the_oldest_entry() {
        let mut history = history(3);
        for index in 0..5 {
            history.push(
                format!("step {index}"),
                &doc(&format!("d{index}"), &[]),
                None,
            );
        }
        assert_eq!(history.undo_labels(), ["step 2", "step 3", "step 4"]);
        assert!(history.undo_len() + history.redo_len() <= 3);
    }

    #[test]
    fn a_push_reports_the_number_trimmed() {
        let mut history = history(3);
        assert_eq!(history.push("a", &doc("a", &[]), None), 0);
        assert_eq!(history.push("b", &doc("b", &[]), None), 0);
        assert_eq!(history.push("c", &doc("c", &[]), None), 0);
        assert_eq!(history.push("d", &doc("d", &[]), None), 1);
    }

    #[test]
    fn the_cap_is_conserved_across_moves() {
        let mut history = history(3);
        for index in 0..3 {
            history.push(
                format!("step {index}"),
                &doc(&format!("d{index}"), &[]),
                None,
            );
        }
        history.undo(&doc("live", &[]));
        history.undo(&doc("live", &[]));
        history.redo(&doc("live", &[]));
        history.push("fresh", &doc("live", &[]), None);
        history.undo(&doc("live", &[]));
        history.undo(&doc("live", &[]));
        assert!(history.undo_len() + history.redo_len() <= 3);
    }

    #[test]
    fn drives_past_the_production_cap_of_fifty() {
        let mut history = history(50);
        for index in 0..55 {
            history.push(
                format!("step {index}"),
                &doc(&format!("d{index}"), &[]),
                None,
            );
        }
        assert_eq!(history.undo_len(), 50);
        assert_eq!(history.undo_labels().first().unwrap(), "step 5");
        assert_eq!(history.undo_labels().last().unwrap(), "step 54");
    }

    #[test]
    fn restore_puts_both_stacks_back_and_consumes_the_slot() {
        let mut history = history(50);
        history.push("kept", &doc("a", &[]), None);
        history.save_snapshot();
        history.push("outside", &doc("b", &[]), None);
        assert!(history.restore_snapshot());
        assert_eq!(history.undo_labels(), ["kept"]);
        assert_eq!(history.redo_labels(), Vec::<String>::new());
        assert!(!history.restore_snapshot());
    }

    #[test]
    fn restores_a_parked_redo_branch() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.undo(&doc("a", &[]));
        history.save_snapshot();
        history.push("two", &doc("b", &[]), None);
        assert!(history.restore_snapshot());
        assert_eq!(history.undo_labels(), Vec::<String>::new());
        assert_eq!(history.redo_labels(), ["one"]);
    }

    #[test]
    fn a_second_save_clobbers_the_first_restore_point() {
        let mut history = history(50);
        history.push("a", &doc("a", &[]), None);
        history.save_snapshot();
        history.push("b", &doc("b", &[]), None);
        history.save_snapshot();
        history.push("c", &doc("c", &[]), None);
        history.restore_snapshot();
        assert_eq!(history.undo_labels(), ["a", "b"]);
    }

    #[test]
    fn restoring_without_a_save_is_inert() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        assert!(!history.restore_snapshot());
        assert_eq!(history.undo_labels(), ["one"]);
    }

    #[test]
    fn a_move_invalidates_the_saved_restore_point() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.save_snapshot();
        history.undo(&doc("a", &[]));
        assert!(!history.restore_snapshot());
        assert_eq!(history.undo_labels(), Vec::<String>::new());
        assert_eq!(history.redo_labels(), ["one"]);
    }

    #[test]
    fn a_redo_move_also_invalidates_the_saved_restore_point() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.undo(&doc("a", &[]));
        history.save_snapshot();
        history.redo(&doc("a", &[]));
        assert!(!history.restore_snapshot());
        assert_eq!(history.undo_labels(), ["one"]);
        assert_eq!(history.redo_labels(), Vec::<String>::new());
    }

    #[test]
    fn a_move_can_keep_the_restore_point_for_an_in_session_undo() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.push("two", &doc("b", &[]), None);
        history.save_snapshot();
        history.push("three", &doc("c", &[]), None);
        let entry = history
            .undo_with(
                &doc("c", &[]),
                HistoryMoveOptions {
                    preserve_snapshot: true,
                },
            )
            .unwrap();
        assert_eq!(entry.label, "three");
        assert_eq!(entry.doc, doc("c", &[]));
        assert!(history.restore_snapshot());
        assert_eq!(history.undo_labels(), ["one", "two"]);
        assert_eq!(history.redo_labels(), Vec::<String>::new());
    }

    #[test]
    fn clear_drops_both_stacks_and_the_slot() {
        let mut history = history(50);
        history.push("one", &doc("a", &[]), None);
        history.undo(&doc("a", &[]));
        history.push("two", &doc("b", &[]), None);
        history.save_snapshot();
        history.clear();
        assert_eq!(history.undo_labels(), Vec::<String>::new());
        assert_eq!(history.redo_labels(), Vec::<String>::new());
        assert!(!history.restore_snapshot());
    }

    #[test]
    fn push_stores_a_clone_not_the_caller_document() {
        let mut history = history(50);
        let mut live = doc("a", &[1]);
        history.push("one", &live, None);
        live.items.push(2);
        live.label = "mutated".to_string();
        let entry = history.undo(&doc("live", &[9])).unwrap();
        assert_eq!(entry.doc, doc("a", &[1]));
    }

    #[test]
    fn push_snapshot_trusts_the_callers_snapshot() {
        let mut history = history(50);
        history.push_snapshot("one", doc("a", &[]), None);
        let entry = history.undo(&doc("live", &[])).unwrap();
        assert_eq!(entry.doc, doc("a", &[]));
    }

    #[test]
    fn the_counterpart_captures_the_departing_document() {
        let mut history = history(50);
        let at_push = doc("a", &[1]);
        history.push("one", &at_push, None);
        let mut live = doc("a", &[1, 2]);
        history.undo(&live);
        live.items.push(3);
        let entry = history.redo(&doc("a", &[1])).unwrap();
        assert_eq!(entry.doc, doc("a", &[1, 2]));
    }
}
