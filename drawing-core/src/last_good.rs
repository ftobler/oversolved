//! What each dimension, centre mark, section line and local cut was last drawn
//! from.
//!
//! An annotation stores its anchors, never what it measured, so one whose
//! anchor stops resolving has nothing left to draw. This table keeps the last
//! good state beside the session document: seeded from the file on open,
//! replaced by every good derive, and written back into the document only when
//! it is saved. It is derived data, not user intent, so it never reaches the
//! session document, its version, its hash or its undo history.

use std::collections::BTreeMap;

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::doc::features::{
    Anchor, CentreMarkDef, DimKind, DimensionDef, DrawingFeature, LastCentreMark, LastDimension,
    MeasureSpace, SectionLine, SectionViewDef,
};
use crate::doc::local_cut::{CutDepth, LocalCutDef};
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout;

/// The parts of a dimension that decide what it measures. A state recorded
/// under another identity answers a different question and counts as absent.
#[derive(Clone, Debug, PartialEq)]
struct DimensionIdentity {
    view: String,
    frame: ViewFrame,
    kind: DimKind,
    along: Option<[f64; 3]>,
    rays: Option<[[f64; 3]; 2]>,
    space: Option<MeasureSpace>,
    a: Anchor,
    b: Option<Anchor>,
}

impl DimensionIdentity {
    fn of(doc: &DrawingDoc, def: &DimensionDef) -> Option<Self> {
        let view = def.view.target();
        Some(Self {
            view: view.to_string(),
            frame: layout::view_frame(doc, view)?,
            kind: def.kind,
            along: def.along,
            rays: def.rays,
            space: def.space,
            a: def.a.clone(),
            b: def.b.clone(),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
struct CentreMarkIdentity {
    view: String,
    frame: ViewFrame,
    anchor: Anchor,
}

impl CentreMarkIdentity {
    fn of(doc: &DrawingDoc, def: &CentreMarkDef) -> Option<Self> {
        let view = def.view.target();
        Some(Self {
            view: view.to_string(),
            frame: layout::view_frame(doc, view)?,
            anchor: def.anchor.clone(),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
struct SectionIdentity {
    parent: String,
    frame: ViewFrame,
    line: SectionLine,
}

impl SectionIdentity {
    fn of(doc: &DrawingDoc, def: &SectionViewDef) -> Option<Self> {
        let parent = def.parent.target();
        Some(Self {
            parent: parent.to_string(),
            frame: layout::view_frame(doc, parent)?,
            line: def.line.clone(),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
struct LocalCutIdentity {
    view: String,
    frame: ViewFrame,
    depth: CutDepth,
}

impl LocalCutIdentity {
    fn of(doc: &DrawingDoc, def: &LocalCutDef) -> Option<Self> {
        let view = def.view.target();
        Some(Self {
            view: view.to_string(),
            frame: layout::view_frame(doc, view)?,
            depth: def.depth.clone(),
        })
    }
}

/// One view's states, both the ones a derive recorded and the ones it drew
/// from. The latter are part of what the drawing shows, so a render revision
/// hashes them.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct ViewStates {
    pub dimensions: Vec<(String, LastDimension)>,
    pub centre_marks: Vec<(String, LastCentreMark)>,
}

impl ViewStates {
    pub(crate) fn is_empty(&self) -> bool {
        self.dimensions.is_empty() && self.centre_marks.is_empty()
    }
}

/// How many answers one feature keeps. A user tries a few kinds or spaces, not
/// more, and an undo returns to one of the latest.
const ANSWERS_PER_FEATURE: usize = 8;

/// One feature's last good states, newest last, one per question it was asked.
/// Keeping the earlier questions lets an undone kind change find its answer
/// even when the reference was lost in between.
type Answers<I, S> = Vec<(I, S)>;

fn answer<'a, I: PartialEq, S>(answers: &'a Answers<I, S>, identity: &I) -> Option<&'a S> {
    answers
        .iter()
        .find(|(asked, _)| asked == identity)
        .map(|(_, state)| state)
}

fn remember<I: PartialEq, S: Serialize + DeserializeOwned>(
    answers: &mut Answers<I, S>,
    identity: I,
    state: S,
) {
    // A number JSON cannot hold would be saved as null, and the whole drawing
    // would then refuse to open.
    let readable =
        serde_json::to_string(&state).is_ok_and(|text| serde_json::from_str::<S>(&text).is_ok());
    if !readable {
        return;
    }
    answers.retain(|(asked, _)| *asked != identity);
    answers.push((identity, state));
    if answers.len() > ANSWERS_PER_FEATURE {
        answers.remove(0);
    }
}

/// The last good states by feature id. An entry outlives its feature, so an
/// undone delete finds it again.
#[derive(Clone, Debug, Default)]
pub struct LastGood {
    dimensions: BTreeMap<String, Answers<DimensionIdentity, LastDimension>>,
    centre_marks: BTreeMap<String, Answers<CentreMarkIdentity, LastCentreMark>>,
    sections: BTreeMap<String, Answers<SectionIdentity, f64>>,
    local_cuts: BTreeMap<String, Answers<LocalCutIdentity, f64>>,
}

impl LastGood {
    /// Move every stored state out of a freshly opened document, leaving the
    /// authored document behind.
    pub fn take_from(doc: &mut DrawingDoc) -> Self {
        let mut taken = ViewStates::default();
        let mut sections = Vec::new();
        let mut local_cuts = Vec::new();
        for feature in &mut doc.features {
            match feature {
                DrawingFeature::Dimension { id, dimension, .. } => {
                    if let Some(last) = dimension.last.take() {
                        taken.dimensions.push((id.clone(), *last));
                    }
                }
                DrawingFeature::CentreMark {
                    id, centre_mark, ..
                } => {
                    if let Some(last) = centre_mark.last.take() {
                        taken.centre_marks.push((id.clone(), last));
                    }
                }
                DrawingFeature::SectionView {
                    id, section_view, ..
                } => {
                    if let Some(last) = section_view.last.take() {
                        sections.push((id.clone(), last));
                    }
                }
                DrawingFeature::LocalCut { id, local_cut, .. } => {
                    if let Some(last) = local_cut.last.take() {
                        local_cuts.push((id.clone(), last));
                    }
                }
                _ => {}
            }
        }
        let mut table = Self::default();
        table.record(doc, &taken);
        for (id, last) in sections {
            table.record_section(doc, &id, last);
        }
        for (id, last) in local_cuts {
            table.record_local_cut(doc, &id, last);
        }
        table
    }

    /// Keep where a section's line runs, in the parent's view coordinate. Only
    /// a line held by an anchor can lose its place.
    pub(crate) fn record_section(&mut self, doc: &DrawingDoc, id: &str, position: f64) {
        let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature(id) else {
            return;
        };
        if !matches!(section_view.line, SectionLine::Through { .. })
            || self.section(doc, id, section_view) == Some(position)
        {
            return;
        }
        if let Some(identity) = SectionIdentity::of(doc, section_view) {
            remember(
                self.sections.entry(id.to_string()).or_default(),
                identity,
                position,
            );
        }
    }

    pub(crate) fn section(&self, doc: &DrawingDoc, id: &str, def: &SectionViewDef) -> Option<f64> {
        answer(self.sections.get(id)?, &SectionIdentity::of(doc, def)?).copied()
    }

    /// Keep how deep a local cut goes, along its view's normal. Only a depth
    /// held by an anchor can lose its place.
    pub(crate) fn record_local_cut(&mut self, doc: &DrawingDoc, id: &str, depth: f64) {
        let Some(DrawingFeature::LocalCut { local_cut, .. }) = doc.feature(id) else {
            return;
        };
        if !matches!(local_cut.depth, CutDepth::Through { .. })
            || self.local_cut(doc, id, local_cut) == Some(depth)
        {
            return;
        }
        if let Some(identity) = LocalCutIdentity::of(doc, local_cut) {
            remember(
                self.local_cuts.entry(id.to_string()).or_default(),
                identity,
                depth,
            );
        }
    }

    pub(crate) fn local_cut(&self, doc: &DrawingDoc, id: &str, def: &LocalCutDef) -> Option<f64> {
        answer(self.local_cuts.get(id)?, &LocalCutIdentity::of(doc, def)?).copied()
    }

    /// Replace the states a derive just measured.
    pub(crate) fn record(&mut self, doc: &DrawingDoc, states: &ViewStates) {
        for (id, last) in &states.dimensions {
            let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature(id) else {
                continue;
            };
            if let Some(identity) = DimensionIdentity::of(doc, dimension) {
                let answers = self.dimensions.entry(id.clone()).or_default();
                remember(answers, identity, last.clone());
            }
        }
        for (id, last) in &states.centre_marks {
            let Some(DrawingFeature::CentreMark { centre_mark, .. }) = doc.feature(id) else {
                continue;
            };
            if let Some(identity) = CentreMarkIdentity::of(doc, centre_mark) {
                let answers = self.centre_marks.entry(id.clone()).or_default();
                remember(answers, identity, *last);
            }
        }
    }

    /// Let the last state of a dimension stand for the anchors it has after a
    /// re-pick too. With two lost sides the first repair leaves the other one
    /// lost, and the dimension must not vanish in between. A good measurement
    /// replaces it at once.
    pub(crate) fn carry_dimension(&mut self, before: &DrawingDoc, after: &DrawingDoc, id: &str) {
        let identity = |doc: &DrawingDoc| match doc.feature(id) {
            Some(DrawingFeature::Dimension { dimension, .. }) => {
                DimensionIdentity::of(doc, dimension)
            }
            _ => None,
        };
        let (Some(asked), Some(asks)) = (identity(before), identity(after)) else {
            return;
        };
        let Some(answers) = self.dimensions.get_mut(id) else {
            return;
        };
        let Some(last) = answer(answers, &asked).cloned() else {
            return;
        };
        // The old question moves up as well: a drag tries many places and may
        // still be cancelled, so the state it returns to must not age out.
        remember(answers, asked, last.clone());
        if answer(answers, &asks).is_none() {
            remember(answers, asks, last);
        }
    }

    pub(crate) fn dimension(
        &self,
        doc: &DrawingDoc,
        id: &str,
        def: &DimensionDef,
    ) -> Option<&LastDimension> {
        answer(self.dimensions.get(id)?, &DimensionIdentity::of(doc, def)?)
    }

    pub(crate) fn centre_mark(
        &self,
        doc: &DrawingDoc,
        id: &str,
        def: &CentreMarkDef,
    ) -> Option<LastCentreMark> {
        answer(
            self.centre_marks.get(id)?,
            &CentreMarkIdentity::of(doc, def)?,
        )
        .copied()
    }

    /// The document as it is saved: the authored one with each state that
    /// still belongs to its feature.
    pub fn merged(&self, doc: &DrawingDoc) -> DrawingDoc {
        let mut out = doc.clone();
        for feature in &mut out.features {
            match feature {
                DrawingFeature::Dimension { id, dimension, .. } => {
                    dimension.last = self.dimension(doc, id, dimension).cloned().map(Box::new);
                }
                DrawingFeature::CentreMark {
                    id, centre_mark, ..
                } => {
                    centre_mark.last = self.centre_mark(doc, id, centre_mark);
                }
                DrawingFeature::SectionView {
                    id, section_view, ..
                } => {
                    section_view.last = self.section(doc, id, section_view);
                }
                DrawingFeature::LocalCut { id, local_cut, .. } => {
                    local_cut.last = self.local_cut(doc, id, local_cut);
                }
                _ => {}
            }
        }
        out
    }
}
