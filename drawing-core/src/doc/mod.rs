//! The drawing document itself and the read-only queries reducers share.

pub mod features;
pub mod refs;
pub mod validate;

use serde::{Deserialize, Serialize};

use doc_core::document::{Diagnostic, Document, Rung};

use crate::context::DrawingContext;
use features::{
    DrawingFeature, DrawingKind, LengthUnit, ProjectedViewDef, ProjectionAngle, SheetSize, Standard,
};
use refs::Ref;

/// The one sheet a new drawing starts with. It is fixed rather than minted so
/// `DrawingDoc::new_default` takes no id source, and so a catalog example can
/// name the sheet it adds to.
pub const DEFAULT_SHEET_ID: &str = "s1";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DrawingDoc {
    /// The document format number this build writes.
    pub oversolved: u32,
    pub kind: DrawingKind,
    pub standard: Standard,
    /// Absent means the standard's default.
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
}

impl DrawingDoc {
    /// One A3 landscape sheet at 1:1 with an empty title block, the workspace's
    /// New Drawing document.
    pub fn new_default(standard: Standard) -> Self {
        Self {
            oversolved: Self::FORMAT,
            kind: DrawingKind::Drawing,
            standard,
            projection: None,
            length_unit: None,
            features: vec![DrawingFeature::Sheet {
                id: DEFAULT_SHEET_ID.to_string(),
                label: None,
                sheet: Default::default(),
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
    /// or the standard's default when the field is absent.
    pub fn effective_projection(&self) -> ProjectionAngle {
        self.projection
            .unwrap_or_else(|| self.standard.default_projection())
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

    /// The sheet direction a projected view sits along, in sheet millimetres
    /// with +y up. First-angle projection puts the view on the opposite side.
    pub fn projected_sheet_direction(&self, view: &ProjectedViewDef) -> [f64; 2] {
        let sign = match self.effective_projection() {
            ProjectionAngle::FirstAngle => -1.0,
            ProjectionAngle::ThirdAngle => 1.0,
        };
        let [x, y] = view.from.sheet_vector();
        [x * sign, y * sign]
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
                    let [dx, dy] = self.projected_sheet_direction(projected_view);
                    offset[0] += dx * projected_view.offset;
                    offset[1] += dy * projected_view.offset;
                    current = projected_view.parent.clone();
                }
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
            match feature {
                DrawingFeature::ProjectedView { projected_view, .. } => {
                    if projected_view.parent.target() == ancestor {
                        return true;
                    }
                    current = projected_view.parent.clone();
                }
                _ => return false,
            }
        }
    }

    /// The notes attached to any of `ids`, in document order.
    pub fn notes_attached_to(&self, ids: &[String]) -> Vec<String> {
        self.features
            .iter()
            .filter(|feature| match feature {
                DrawingFeature::Note { note, .. } => {
                    ids.iter().any(|id| id == note.attach.target().target())
                }
                _ => false,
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
            match feature {
                DrawingFeature::BaseView { .. } => return Some(feature),
                DrawingFeature::ProjectedView { projected_view, .. } => {
                    current = projected_view.parent.clone();
                }
                _ => return None,
            }
        }
    }

    /// The sheet a view ultimately belongs to: its own for a base view, the
    /// root base view's for a projected one.
    pub fn view_sheet(&self, id: &str) -> Option<String> {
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
