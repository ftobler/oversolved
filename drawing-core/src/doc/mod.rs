//! The drawing document itself and the read-only queries reducers share.

pub mod features;
pub mod local_cut;
pub mod refs;
pub mod validate;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use doc_core::document::{Diagnostic, Document, Rung};

use crate::context::DrawingContext;
use features::{
    DrawingFeature, DrawingKind, LengthUnit, ProjectedViewDef, ProjectionAngle, SheetDef,
    SheetSize, Side, TitleBlock,
};
use refs::Ref;

/// The one sheet a new drawing starts with. It is fixed rather than minted so
/// `DrawingDoc::new_default` takes no id source, and so a catalog example can
/// name the sheet it adds to.
pub const DEFAULT_SHEET_ID: &str = "s1";

/// The drafting letter sequence. I, O and Q are skipped because they read as
/// digits or as each other at drawing size (ISO 128-40 practice).
const LETTERS: [&str; 23] = [
    "A", "B", "C", "D", "E", "F", "G", "H", "J", "K", "L", "M", "N", "P", "R", "S", "T", "U", "V",
    "W", "X", "Y", "Z",
];

fn letter_name(index: usize) -> String {
    match LETTERS.get(index) {
        Some(letter) => (*letter).to_string(),
        None => format!("Z{}", index - LETTERS.len() + 1),
    }
}

/// The stem and number of a name [`DrawingDoc::numbered_view_name`] could have
/// written: `Gearbox` and 2 for `Gearbox 2`, None for a name without such a
/// number.
pub fn split_numbered_name(name: &str) -> Option<(&str, u32)> {
    let (stem, digits) = name.rsplit_once(' ')?;
    let number: u32 = digits.parse().ok()?;
    let generated = number >= 1 && number.to_string() == digits && !stem.is_empty();
    generated.then_some((stem, number))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DrawingDoc {
    /// The document format number this build writes.
    pub oversolved: u32,
    pub kind: DrawingKind,
    /// Absent means first angle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "ProjectionAngle"))]
    pub projection: Option<ProjectionAngle>,
    /// Absent means millimetres.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "LengthUnit"))]
    pub length_unit: Option<LengthUnit>,
    pub features: Vec<DrawingFeature>,
}

impl Document for DrawingDoc {
    const KIND: &'static str = "drawing";
    const FORMAT: u32 = 1;

    type Context = DrawingContext;

    fn rungs() -> &'static [Rung] {
        static RUNGS: [Rung; 0] = [];
        &RUNGS
    }

    fn validate(&self, ctx: &Self::Context) -> Vec<Diagnostic> {
        validate::validate(self, ctx)
    }

    fn describe_read_error(value: &Value, error: serde_json::Error) -> String {
        validate::unreadable_feature(value).unwrap_or_else(|| error.to_string())
    }

    fn skip_unreadable_features(value: &mut Value) -> Vec<doc_core::document::SkippedFeature> {
        validate::skip_unreadable_features(value)
    }
}

impl DrawingDoc {
    /// One A3 landscape sheet at 1:1, the workspace's New Drawing document. Its
    /// title block states a general tolerance and a surface finish. They are set
    /// here and not in `TitleBlock`'s `Default`, which `add_sheet` starts from:
    /// a value cleared on the first sheet must not come back on an added one.
    pub fn new_default() -> Self {
        Self {
            oversolved: Self::FORMAT,
            kind: DrawingKind::Drawing,
            projection: None,
            length_unit: None,
            features: vec![DrawingFeature::Sheet {
                id: DEFAULT_SHEET_ID.to_string(),
                label: None,
                sheet: SheetDef {
                    title_block: TitleBlock {
                        tolerances: "ISO 2768-mK".to_string(),
                        surface_finish: "Ra 3.2".to_string(),
                        ..Default::default()
                    },
                    ..Default::default()
                },
            }],
        }
    }

    pub fn feature(&self, id: &str) -> Option<&DrawingFeature> {
        let target = Ref::new(id);
        self.features
            .iter()
            .find(|feature| feature.id() == target.target())
    }

    pub fn feature_index(&self, id: &str) -> Option<usize> {
        let target = Ref::new(id);
        self.features
            .iter()
            .position(|feature| feature.id() == target.target())
    }

    pub fn feature_mut(&mut self, id: &str) -> Option<&mut DrawingFeature> {
        let target = Ref::new(id);
        self.features
            .iter_mut()
            .find(|feature| feature.id() == target.target())
    }

    pub fn has_id(&self, id: &str) -> bool {
        self.feature(id).is_some()
    }

    /// The angle the drawing is actually projected under: the authored value,
    /// or first angle when the field is absent.
    pub fn effective_projection(&self) -> ProjectionAngle {
        self.projection.unwrap_or(ProjectionAngle::FirstAngle)
    }

    /// A feature's human name: its label, or its kind and 1-based ordinal among
    /// features of the same kind. Never the raw id.
    pub fn label_for(&self, id: &str) -> String {
        let Some(feature) = self.feature(id) else {
            return "the feature".to_string();
        };
        if let Some(label) = feature.label() {
            return label.to_string();
        }
        let ordinal = self
            .features
            .iter()
            .filter(|other| other.kind_name() == feature.kind_name())
            .take_while(|other| other.id() != feature.id())
            .count()
            + 1;
        format!("{} {ordinal}", feature.kind_label())
    }

    /// `stem` with the lowest number from `first` that no view is named by yet.
    pub fn numbered_view_name(&self, stem: &str, first: u32) -> String {
        let used: Vec<String> = self
            .features
            .iter()
            .filter(|feature| feature.is_view())
            .map(|feature| self.label_for(feature.id()))
            .collect();
        (u64::from(first)..)
            .map(|number| format!("{stem} {number}"))
            .find(|candidate| !used.contains(candidate))
            .expect("a drawing holds fewer views than there are numbers")
    }

    /// The sheet direction a view seen from `side` sits along, in sheet
    /// millimetres with +y up. First-angle projection puts it on the opposite
    /// sheet side.
    pub fn side_sheet_direction(&self, side: Side) -> [f64; 2] {
        let sign = match self.effective_projection() {
            ProjectionAngle::FirstAngle => -1.0,
            ProjectionAngle::ThirdAngle => 1.0,
        };
        let [x, y] = side.sheet_vector();
        [x * sign, y * sign]
    }

    /// A projected view's centre relative to its parent's, in sheet
    /// millimetres. An axis view sits at its offset along the derived side; a
    /// diagonal is pictorial, so its stored shift holds in both projection
    /// angles. None when the stored placement is not the one its side takes.
    pub fn projected_shift(&self, view: &ProjectedViewDef) -> Option<[f64; 2]> {
        match view.from.axis() {
            Some(side) => {
                let offset = view.offset?;
                let [dx, dy] = self.side_sheet_direction(side);
                Some([dx * offset, dy * offset])
            }
            None => view.shift,
        }
    }

    /// The next free drafting letter in log order, skipping I, O and Q. Both
    /// the sections and the details draw from this one sequence.
    pub fn next_free_letter(&self) -> String {
        // Read the effective letter, so a hand-authored view that stores none
        // still reserves the letter the derive would give it.
        let used: Vec<String> = self
            .features
            .iter()
            .filter_map(|feature| self.view_letter(feature.id()))
            .collect();
        let mut index = 0;
        loop {
            let candidate = letter_name(index);
            if !used.iter().any(|seen| seen == &candidate) {
                return candidate;
            }
            index += 1;
        }
    }

    /// A view's effective drafting letter: its stored one, else the next free
    /// in log order (a hand-authored document may store none).
    pub fn view_letter(&self, id: &str) -> Option<String> {
        let feature = self.feature(id)?;
        match feature {
            DrawingFeature::SectionView { section_view, .. } => section_view
                .letter
                .clone()
                .or_else(|| Some(self.letter_at(id, feature))),
            DrawingFeature::DetailView { detail_view, .. } => detail_view
                .letter
                .clone()
                .or_else(|| Some(self.letter_at(id, feature))),
            _ => None,
        }
    }

    /// The letter a view would take when the document stores none, assigned by
    /// walking the log in order: a stored letter reserves itself, an unlettered
    /// section or detail takes the next free one. This reproduces what an add
    /// would have stored without mutating the document.
    fn letter_at(&self, id: &str, _feature: &DrawingFeature) -> String {
        // An explicit letter reserves itself before any unlettered view takes
        // the next free one, so a hand-written document cannot hand one out
        // twice.
        let mut used: Vec<String> = Vec::new();
        for other in &self.features {
            let stored = match other {
                DrawingFeature::SectionView { section_view, .. } => section_view.letter.clone(),
                DrawingFeature::DetailView { detail_view, .. } => detail_view.letter.clone(),
                _ => continue,
            };
            if let Some(letter) = stored {
                used.push(letter);
            }
        }
        let next = |used: &mut Vec<String>| {
            let mut index = 0;
            loop {
                let candidate = letter_name(index);
                if !used.iter().any(|seen| seen == &candidate) {
                    used.push(candidate.clone());
                    return candidate;
                }
                index += 1;
            }
        };
        for other in &self.features {
            let stored = match other {
                DrawingFeature::SectionView { section_view, .. } => section_view.letter.clone(),
                DrawingFeature::DetailView { detail_view, .. } => detail_view.letter.clone(),
                _ => continue,
            };
            if stored.is_some() {
                continue;
            }
            let assigned = next(&mut used);
            if other.id() == id {
                return assigned;
            }
        }
        next(&mut used)
    }

    /// A view's sheet position, derived down its projected chain to the base
    /// view's authored centre. None when the chain is broken or cyclic; the
    /// validator reports that state, so reducers can refuse it.
    pub fn view_position(&self, id: &str) -> Option<[f64; 2]> {
        let mut current = Ref::new(id);
        let mut visited: Vec<String> = Vec::new();
        let mut offset = [0.0, 0.0];
        loop {
            if visited.iter().any(|seen| seen == current.target()) {
                return None;
            }
            visited.push(current.target().to_string());
            match self.feature(current.target())? {
                DrawingFeature::BaseView { base_view, .. } => {
                    return Some([base_view.at[0] + offset[0], base_view.at[1] + offset[1]]);
                }
                DrawingFeature::ProjectedView { projected_view, .. } => {
                    let [dx, dy] = self.projected_shift(projected_view)?;
                    offset[0] += dx;
                    offset[1] += dy;
                    current = projected_view.parent.clone();
                }
                DrawingFeature::SectionView { section_view, .. } => {
                    if let Some(at) = section_view.at {
                        return Some([at[0] + offset[0], at[1] + offset[1]]);
                    }
                    let [dx, dy] = self.side_sheet_direction(section_view.from);
                    offset[0] += dx * section_view.offset;
                    offset[1] += dy * section_view.offset;
                    current = section_view.parent.clone();
                }
                // A detail is placed freely and owns its sheet position, so it
                // is the end of its own placement chain.
                DrawingFeature::DetailView { detail_view, .. } => return Some(detail_view.at),
                _ => return None,
            }
        }
    }

    /// Every projected view whose chain of parents ends at `id`, in document
    /// order. The view itself is not included.
    pub fn projected_descendants(&self, id: &str) -> Vec<String> {
        self.features
            .iter()
            .filter(|feature| feature.id() != id)
            .filter(|feature| self.chain_reaches(feature.id(), id))
            .map(|feature| feature.id().to_string())
            .collect()
    }

    fn chain_reaches(&self, from: &str, ancestor: &str) -> bool {
        let mut current = Ref::new(from);
        let mut visited: Vec<String> = Vec::new();
        loop {
            if visited.iter().any(|seen| seen == current.target()) {
                return false;
            }
            visited.push(current.target().to_string());
            let Some(feature) = self.feature(current.target()) else {
                return false;
            };
            let Some(parent) = feature.view_parent() else {
                return false;
            };
            if parent.target() == ancestor {
                return true;
            }
            current = parent.clone();
        }
    }

    /// The notes and texts attached to any of `ids`, in document order.
    pub fn notes_attached_to(&self, ids: &[String]) -> Vec<String> {
        self.features
            .iter()
            .filter(|feature| match feature.text_item() {
                Some(item) => ids.iter().any(|id| id == item.attach.target().target()),
                None => false,
            })
            .map(|feature| feature.id().to_string())
            .collect()
    }

    /// The dimensions that annotate any of `ids`, in document order.
    pub fn dimensions_of(&self, ids: &[String]) -> Vec<String> {
        self.features
            .iter()
            .filter(|feature| match feature.dimension_view() {
                Some(view) => ids.iter().any(|id| id == view.target()),
                None => false,
            })
            .map(|feature| feature.id().to_string())
            .collect()
    }

    /// The centre marks that annotate any of `ids`, in document order.
    pub fn centre_marks_of(&self, ids: &[String]) -> Vec<String> {
        self.features
            .iter()
            .filter(|feature| match feature.centre_mark_view() {
                Some(view) => ids.iter().any(|id| id == view.target()),
                None => false,
            })
            .map(|feature| feature.id().to_string())
            .collect()
    }

    /// The local cuts made in any of `ids`, in document order.
    pub fn local_cuts_of(&self, ids: &[String]) -> Vec<String> {
        self.features
            .iter()
            .filter(|feature| match feature.local_cut_view() {
                Some(view) => ids.iter().any(|id| id == view.target()),
                None => false,
            })
            .map(|feature| feature.id().to_string())
            .collect()
    }

    /// The base view at the root of a view's projected chain, if the chain is
    /// intact.
    pub fn root_base_view(&self, id: &str) -> Option<&DrawingFeature> {
        let mut current = Ref::new(id);
        let mut visited: Vec<String> = Vec::new();
        loop {
            if visited.iter().any(|seen| seen == current.target()) {
                return None;
            }
            visited.push(current.target().to_string());
            let feature = self.feature(current.target())?;
            if let DrawingFeature::BaseView { .. } = feature {
                return Some(feature);
            }
            current = feature.view_parent()?.clone();
        }
    }

    /// The sheet a view ultimately belongs to: its own for a base view or a
    /// freely placed detail, the root base view's for a projected or section
    /// view.
    pub fn view_sheet(&self, id: &str) -> Option<String> {
        if let Some(DrawingFeature::DetailView { detail_view, .. }) = self.feature(id) {
            return Some(detail_view.sheet.target().to_string());
        }
        let root = self.root_base_view(id)?;
        match root {
            DrawingFeature::BaseView { base_view, .. } => {
                Some(base_view.sheet.target().to_string())
            }
            _ => None,
        }
    }

    /// The paper size of the sheet a view belongs to, in millimetres.
    pub fn view_paper(&self, id: &str, ctx: &DrawingContext) -> Option<[f64; 2]> {
        let sheet_id = self.view_sheet(id)?;
        match self.feature(&sheet_id)? {
            DrawingFeature::Sheet { sheet, .. } => ctx.paper_mm(&sheet.size, sheet.orientation),
            _ => None,
        }
    }

    /// A custom sheet size must be a positive, finite millimetre pair.
    pub fn custom_size_is_usable(width: f64, height: f64) -> bool {
        width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0
    }

    /// The named size's portrait pair, for the validator's table check.
    pub fn size_is_known(ctx: &DrawingContext, size: &SheetSize) -> bool {
        ctx.size_mm(size).is_some()
    }
}
