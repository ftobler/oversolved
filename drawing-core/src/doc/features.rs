//! The drawing document's feature and parameter types.
//!
//! Every feature is one entry of the flat ordered log: `id`, `kind`, an
//! optional label and an optional visibility flag, with the kind's parameters
//! under the kind key. A reference to another drawing feature is `@<id>`.
//!
//! Optional fields are omitted when absent, never written as `null`: the
//! document hash is a hash of the stable JSON, and a written null would move it.

use serde::{Deserialize, Serialize};

use super::local_cut::LocalCutDef;
use super::refs::Ref;
use crate::annotate::Measurement;

/// The document's format discriminator. It is a unit enum rather than a free
/// string so a part or assembly file cannot be opened as a drawing by accident.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DrawingKind {
    #[default]
    Drawing,
}

/// The angle the drawing is projected under. The stored value is the authored
/// choice; a missing value means first angle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ProjectionAngle {
    FirstAngle,
    ThirdAngle,
}

/// Dimension text formatting. Paper geometry stays in millimetres; the unit
/// only decides how a number is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LengthUnit {
    Mm,
    Inch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Orientation {
    Landscape,
    Portrait,
}

/// A standard sheet size, or a custom millimetre pair. The named sizes are
/// stored in millimetres in the context table.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum SheetSize {
    #[serde(rename = "A0")]
    A0,
    #[serde(rename = "A1")]
    A1,
    #[serde(rename = "A2")]
    A2,
    #[serde(rename = "A3")]
    A3,
    #[serde(rename = "A4")]
    A4,
    #[serde(rename = "AnsiA")]
    AnsiA,
    #[serde(rename = "AnsiB")]
    AnsiB,
    #[serde(rename = "AnsiC")]
    AnsiC,
    #[serde(rename = "AnsiD")]
    AnsiD,
    #[serde(rename = "AnsiE")]
    AnsiE,
    Custom {
        width: f64,
        height: f64,
    },
}

/// An integer drawing scale as `[numerator, denominator]`, both at least one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub struct Ratio(pub u32, pub u32);

impl Ratio {
    pub const ONE_TO_ONE: Ratio = Ratio(1, 1);

    pub fn is_valid(self) -> bool {
        self.0 >= 1 && self.1 >= 1
    }
}

impl Default for Ratio {
    fn default() -> Self {
        Self::ONE_TO_ONE
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct TitleBlock {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub number: String,
    #[serde(default)]
    pub revision: String,
    #[serde(default)]
    pub material: String,
    #[serde(default)]
    pub tolerances: String,
    #[serde(default)]
    pub surface_finish: String,
    #[serde(default)]
    pub drawn_by: String,
    #[serde(default)]
    pub checked_by: String,
    #[serde(default)]
    pub approved_by: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetDef {
    pub size: SheetSize,
    pub orientation: Orientation,
    pub scale: Ratio,
    pub title_block: TitleBlock,
}

impl Default for SheetDef {
    fn default() -> Self {
        Self {
            size: SheetSize::A3,
            orientation: Orientation::Landscape,
            scale: Ratio::ONE_TO_ONE,
            title_block: TitleBlock::default(),
        }
    }
}

/// Which document a view projects. The `doc_id` is a workspace entry id, never
/// a path, so renaming the source keeps the drawing valid.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SourceRef {
    pub doc_id: String,
    pub kind: SourceKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Part,
    Assembly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum NamedView {
    Front,
    Back,
    Top,
    Bottom,
    Left,
    Right,
    Iso,
}

/// A view direction: a named orientation, or an explicit direction and up
/// vector in model space.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum ViewOrientation {
    Named { named: NamedView },
    Dir { dir: [f64; 3], up: [f64; 3] },
}

impl ViewOrientation {
    /// Whether an explicit frame is usable: both vectors finite and non-zero,
    /// and not parallel to each other.
    pub fn frame_is_usable(&self) -> bool {
        match self {
            Self::Named { .. } => true,
            Self::Dir { dir, up } => {
                finite_vector(dir)
                    && finite_vector(up)
                    && vector_length_squared(dir) > 1e-18
                    && vector_length_squared(up) > 1e-18
                    && cross_length_squared(dir, up) > 1e-18
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TangentEdges {
    Hidden,
    Thin,
    Visible,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum HlrAlgo {
    Exact,
    Poly,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct BaseViewDef {
    pub sheet: Ref,
    pub source: SourceRef,
    pub orientation: ViewOrientation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Ratio"))]
    pub scale: Option<Ratio>,
    /// Sheet millimetres, the view centre.
    pub at: [f64; 2],
    /// Where the view's name and scale stand once dragged: sheet millimetres
    /// from `at` to the text's centre. Absent keeps the label above the view,
    /// following its size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[f64; 2]"))]
    pub label_offset: Option<[f64; 2]>,
    /// Absent means false: hidden lines are off unless the view enables them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "bool"))]
    pub hidden_lines: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "TangentEdges"))]
    pub tangent_edges: Option<TangentEdges>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "HlrAlgo"))]
    pub algo: Option<HlrAlgo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Vec<String>"))]
    pub bodies: Option<Vec<String>>,
    /// Assembly instance handle paths (`top/child/...`) this view narrows to.
    /// Absent draws every visible instance, matching the assembly viewport.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Vec<String>"))]
    pub instances: Option<Vec<String>>,
    /// The retired per-view centre-mark option; older drawings may still store
    /// it, so it is read and dropped rather than refused.
    #[serde(default, skip_serializing, rename = "centre_marks")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub _legacy_centre_marks: Option<serde::de::IgnoredAny>,
}

/// Where the viewer stands relative to the parent view. This is the view's
/// content; its sheet side is derived from this and the projection angle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Side {
    Left,
    Right,
    Above,
    Below,
}

impl Side {
    /// The sheet direction of this side, in sheet millimetres with +y up.
    pub fn sheet_vector(self) -> [f64; 2] {
        match self {
            Self::Left => [-1.0, 0.0],
            Self::Right => [1.0, 0.0],
            Self::Above => [0.0, 1.0],
            Self::Below => [0.0, -1.0],
        }
    }
}

/// Where a projected view's viewer stands: one of the four axis sides or a
/// diagonal quadrant (an isometric view). A section view keeps `Side` because
/// a diagonal cut has no meaning.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ProjectedSide {
    Left,
    Right,
    Above,
    Below,
    AboveLeft,
    AboveRight,
    BelowLeft,
    BelowRight,
}

impl ProjectedSide {
    /// The orthographic side, or None for a diagonal in an isometric quadrant.
    pub fn axis(self) -> Option<Side> {
        match self {
            Self::Left => Some(Side::Left),
            Self::Right => Some(Side::Right),
            Self::Above => Some(Side::Above),
            Self::Below => Some(Side::Below),
            Self::AboveLeft | Self::AboveRight | Self::BelowLeft | Self::BelowRight => None,
        }
    }

    /// The sheet direction of this side, in sheet millimetres with +y up. A
    /// diagonal is the unit vector of its quadrant.
    pub fn sheet_vector(self) -> [f64; 2] {
        let diagonal = std::f64::consts::FRAC_1_SQRT_2;
        match self {
            Self::Left => [-1.0, 0.0],
            Self::Right => [1.0, 0.0],
            Self::Above => [0.0, 1.0],
            Self::Below => [0.0, -1.0],
            Self::AboveLeft => [-diagonal, diagonal],
            Self::AboveRight => [diagonal, diagonal],
            Self::BelowLeft => [-diagonal, -diagonal],
            Self::BelowRight => [diagonal, -diagonal],
        }
    }

    /// Why a stored placement does not fit this side, or None when it does. An
    /// axis view keeps its alignment with the parent, so it stores a distance
    /// only; a diagonal is a pictorial view with no alignment to keep, so it
    /// stores a free shift. The reducer and the validator share this rule.
    pub fn placement_problem(
        self,
        offset: Option<f64>,
        shift: Option<[f64; 2]>,
    ) -> Option<&'static str> {
        if self.axis().is_some() {
            return match (offset, shift) {
                (_, Some(_)) => Some("an axis side takes an offset, not a shift"),
                (None, None) => Some("an axis side needs an offset"),
                (Some(offset), None) if !offset.is_finite() || offset <= 0.0 => {
                    Some("the offset must be greater than zero")
                }
                (Some(_), None) => None,
            };
        }
        match (offset, shift) {
            (Some(_), _) => Some("a diagonal side takes a shift [x, y], not an offset"),
            (None, None) => Some("a diagonal side needs a shift [x, y]"),
            (None, Some(shift)) if !shift.iter().all(|value| value.is_finite()) => {
                Some("the shift must be two finite numbers")
            }
            (None, Some(_)) => None,
        }
    }
}

impl From<Side> for ProjectedSide {
    fn from(side: Side) -> Self {
        match side {
            Side::Left => Self::Left,
            Side::Right => Self::Right,
            Side::Above => Self::Above,
            Side::Below => Self::Below,
        }
    }
}

/// A projected view stores only what it owns: its parent, the side its viewer
/// stands on and its placement from the parent. Scale, source and orientation
/// basis are the parent's. An axis side's sheet direction is derived, so its
/// alignment cannot be overruled; a diagonal is placed freely, and `from` keeps
/// naming the corner it looks from wherever it sits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ProjectedViewDef {
    pub parent: Ref,
    pub from: ProjectedSide,
    /// Axis sides only: centre distance from the parent along the derived sheet
    /// side, millimetres.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "f64"))]
    pub offset: Option<f64>,
    /// Diagonal sides only: centre position from the parent's centre, sheet
    /// millimetres with +y up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[f64; 2]"))]
    pub shift: Option<[f64; 2]>,
    /// Absent follows the base view's choice; a base view without a choice is
    /// off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "bool"))]
    pub hidden_lines: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "TangentEdges"))]
    pub tangent_edges: Option<TangentEdges>,
    /// The retired per-view centre-mark option; older drawings may still store
    /// it, so it is read and dropped rather than refused.
    #[serde(default, skip_serializing, rename = "centre_marks")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub _legacy_centre_marks: Option<serde::de::IgnoredAny>,
}

/// Which way a section line runs across its parent view. A vertical line is a
/// constant x in the parent, so its cut plane is perpendicular to the parent's
/// x axis; a horizontal line is the mirror image.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LineOrientation {
    Horizontal,
    Vertical,
}

impl LineOrientation {
    /// The parent view's in-plane axis the line's position is measured along:
    /// 0 is x, 1 is y. A vertical line is at a constant x, a horizontal one at
    /// a constant y.
    pub fn position_axis(self) -> usize {
        match self {
            Self::Vertical => 0,
            Self::Horizontal => 1,
        }
    }

    /// Whether a viewer side is perpendicular to this line, i.e. the side the
    /// cut plane's normal can point to.
    pub fn matches_side(self, side: Side) -> bool {
        match self {
            Self::Vertical => matches!(side, Side::Left | Side::Right),
            Self::Horizontal => matches!(side, Side::Above | Side::Below),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Vertical => "vertical",
            Self::Horizontal => "horizontal",
        }
    }
}

/// Where a section's cut line is in its parent view. `Through` keeps a query
/// identity and follows what it names; `At` is a fixed model coordinate.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum SectionLine {
    Through {
        orientation: LineOrientation,
        anchor: Anchor,
    },
    At {
        orientation: LineOrientation,
        /// Model units along the parent's perpendicular axis from the
        /// projection's box centre.
        position: f64,
    },
}

impl SectionLine {
    pub fn orientation(&self) -> LineOrientation {
        match self {
            Self::Through { orientation, .. } | Self::At { orientation, .. } => *orientation,
        }
    }
}

/// Where a section stops: places along its cut line, in model units from the
/// parent's projected model origin (y up, x to the right). `start` is the lower
/// or left end. Everything beyond an end is left out of the section, and an
/// absent one leaves that side complete.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SectionEnds {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "f64"))]
    pub start: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "f64"))]
    pub end: Option<f64>,
}

impl SectionEnds {
    /// Why these ends cannot be stored, as the user reads it.
    pub fn problem(&self) -> Option<&'static str> {
        if [self.start, self.end]
            .iter()
            .flatten()
            .any(|end| !end.is_finite())
        {
            return Some("The ends of a section line must be finite numbers.");
        }
        match (self.start, self.end) {
            (Some(start), Some(end)) if start >= end => {
                Some("The two ends of the section line cross.")
            }
            _ => None,
        }
    }

    /// The same, or `None` when both sides are complete.
    pub fn stored(self) -> Option<Self> {
        (self != Self::default()).then_some(self)
    }
}

/// A section view: a parent view, a cut line in it, where the viewer stands to
/// look at the cut, and its offset from the parent. Scale, source, tangent and
/// algorithm are inherited; the plane contains the line and the parent's view
/// normal, and the material between the viewer and that plane is removed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SectionViewDef {
    pub parent: Ref,
    pub line: SectionLine,
    pub from: Side,
    /// Centre distance from the parent along the derived sheet side, millimetres.
    pub offset: f64,
    /// What the edit card calls Label. Absent means the next free letter in log
    /// order (A, B, ... skipping I, O, Q). An add resolves and stores the letter,
    /// so a deleted view's letter is free for the next new one and never
    /// reshuffles the ones already placed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "String"))]
    pub letter: Option<String>,
    /// Absent means false: hidden lines are off in a section unless enabled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "bool"))]
    pub hidden_lines: Option<bool>,
    /// The bodies drawn whole where the plane passes through them, as bolts and
    /// shafts are: body ids of a part source, instance paths of an assembly's.
    /// A path the source no longer has is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Vec<String>"))]
    pub uncut: Option<Vec<String>>,
    /// Where the section stops along its line. Absent means it runs across the
    /// whole parent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "SectionEnds"))]
    pub ends: Option<SectionEnds>,
    /// A free place on the parent's sheet, sheet millimetres: the centre of the
    /// section as it is without `ends`. Absent means in line with the parent, at
    /// `offset`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[f64; 2]"))]
    pub at: Option<[f64; 2]>,
    /// Where the section's title stands once dragged: sheet millimetres from the
    /// section's place to the text's centre. Absent keeps the title above the
    /// section, following its size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[f64; 2]"))]
    pub label_offset: Option<[f64; 2]>,
    /// Where the two labels at the cut line's ends stand once dragged. Absent
    /// keeps each at its default place beyond its own end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "SectionLineLabels"))]
    pub line_labels: Option<SectionLineLabels>,
    /// Where a `through` line last ran, written when the drawing is saved: the
    /// parent's view coordinate in model units, so a line that lost its target
    /// stays there. Derived, never authored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "f64"))]
    pub last: Option<f64>,
}

/// Where one label at an end of a section's cut line stands, seen from the tip
/// at that end, so it follows a moved line, a shortened end and a direction
/// switch. Sheet millimetres from the tip to the text's centre.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SectionLabelPlace {
    /// Along the line away from its middle.
    pub out: f64,
    /// In the direction the arrows point.
    pub ahead: f64,
}

/// Where the two labels at the ends of a section's cut line stand once dragged.
/// `start` is the lower or left end, as in `ends`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SectionLineLabels {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "SectionLabelPlace"))]
    pub start: Option<SectionLabelPlace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "SectionLabelPlace"))]
    pub end: Option<SectionLabelPlace>,
}

impl SectionLineLabels {
    /// The same, or `None` when neither label was moved.
    pub fn stored(self) -> Option<Self> {
        (self != Self::default()).then_some(self)
    }

    /// Whether each stored place is finite.
    pub fn is_finite(&self) -> bool {
        [self.start, self.end]
            .into_iter()
            .flatten()
            .all(|place| place.out.is_finite() && place.ahead.is_finite())
    }
}

/// Where the label beside a detail's circle stands, seen from the circle, so
/// that it follows a circle that moves, is resized or changes its scale.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct CircleLabelPlace {
    /// The direction from the circle's middle in degrees, counter-clockwise from
    /// the sheet's right.
    pub angle: f64,
    /// Sheet millimetres from the circle's line to the text's centre, negative
    /// inside. The text never passes the circle's middle.
    pub gap: f64,
}

/// A detail view: a circle on its parent, drawn again enlarged and placed
/// freely. It has no projection of its own, so scale and position are the
/// whole of its placement.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DetailViewDef {
    pub parent: Ref,
    /// The circle's middle in model units of the parent's view, from its
    /// projected model origin, so the circle keeps its spot at every parent scale.
    pub center: [f64; 2],
    /// Model units, greater than zero.
    pub radius: f64,
    pub scale: Ratio,
    pub sheet: Ref,
    /// Sheet millimetres, the detail's own centre.
    pub at: [f64; 2],
    /// Where the detail's title, its label and scale, stands once dragged: sheet
    /// millimetres from `at` to the text's centre. Absent keeps the title above
    /// the detail, following its size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[f64; 2]"))]
    pub label_offset: Option<[f64; 2]>,
    /// Where the label beside the circle stands once dragged. Absent keeps it to
    /// the upper right of the circle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "CircleLabelPlace"))]
    pub circle_label: Option<CircleLabelPlace>,
    /// What the edit card calls Label. Absent means the next free letter in log
    /// order (A, B, ... skipping I, O, Q), the same sequence sections use.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "String"))]
    pub letter: Option<String>,
}

/// The dimension kinds. A kind names what is measured, never how it is drawn.
/// A `linear` dimension measures along its stored model-space `along`
/// direction, never along a sheet axis, so it keeps its meaning in an
/// axonometric view and when a view's orientation is edited.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DimKind {
    Linear,
    Aligned,
    Radius,
    Diameter,
    Angle,
}

impl DimKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::Aligned => "aligned",
            Self::Radius => "radius",
            Self::Diameter => "diameter",
            Self::Angle => "angle",
        }
    }
}

/// Which extreme of a face's projected outline an `Outline` anchor names, in
/// the view's own (x right, y up) frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Extreme {
    XMin,
    XMax,
    YMin,
    YMax,
}

impl Extreme {
    /// The sign along the axis this extreme sits at: -1 for a minimum, 1 for a
    /// maximum.
    pub fn sign(self) -> f64 {
        match self {
            Self::XMin | Self::YMin => -1.0,
            Self::XMax | Self::YMax => 1.0,
        }
    }

    /// The stored name.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::XMin => "x_min",
            Self::XMax => "x_max",
            Self::YMin => "y_min",
            Self::YMax => "y_max",
        }
    }

    /// 0 for the x axis, 1 for the y axis.
    pub fn axis(self) -> usize {
        match self {
            Self::XMin | Self::XMax => 0,
            Self::YMin | Self::YMax => 1,
        }
    }
}

/// What part of a resolved element a dimension attaches to. The stored `ref`
/// is the opaque minted query, never parsed here (architecture R5); the role
/// says which point of that element the dimension names.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AnchorRole {
    Whole,
    Start,
    End,
    Mid,
    Center,
    Vertex,
    Outline {
        extreme: Extreme,
    },
    Axis,
    /// The cut curve of a face in a section view or a local cut. The anchor's
    /// `ref` names the face.
    SectionEdge(SectionEdgeRole),
    /// A drawn part of a cosmetic thread. The anchor's `ref` names the bore
    /// face the thread belongs to, which carries it through a change of size.
    Thread {
        part: ThreadPart,
    },
    /// A drawn knurl patch. The anchor's `ref` names the marked cylinder face,
    /// which carries it through a change of pattern or pitch.
    Knurl,
}

impl AnchorRole {
    /// Whether the role names the drawn representation of a surface mark,
    /// whose text follows the mark until the user types one.
    pub(crate) fn is_mark(&self) -> bool {
        matches!(self, Self::Thread { .. } | Self::Knurl)
    }

    /// Whether the role names one point of its element and not the element.
    pub(crate) fn names_point(&self) -> bool {
        match self {
            Self::Start | Self::End | Self::Mid | Self::Center | Self::Vertex => true,
            // Its centre is what a whole round stands on.
            Self::SectionEdge(cut) => cut.at.is_some_and(|at| at != CutPoint::Center),
            _ => false,
        }
    }
}

/// Which cut curve of a face a section edge anchor means, and which point of it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SectionEdgeRole {
    /// The side of the view a curve lies outermost on. A face cut into several
    /// curves is ambiguous until this names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Extreme"))]
    pub extreme: Option<Extreme>,
    /// Which of the face's curves, counted from the side `extreme` names, 0 for
    /// the outermost. Curves level on that side are counted from the left
    /// (`y_min`), right (`y_max`), bottom (`x_min`) or top (`x_max`). Only for a
    /// curve that `extreme` alone does not name; needs `extreme`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "u32"))]
    pub rank: Option<u32>,
    /// One point of the curve instead of the whole of it, or `center` for a
    /// whole round measured from its centre. A round that `extreme` names without
    /// this is measured from its point on that side.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "CutPoint"))]
    pub at: Option<CutPoint>,
}

impl SectionEdgeRole {
    /// Whether `rank` is counted without the `extreme` it counts from. The
    /// mutation layer refuses such a role with its own sentence and validation
    /// diagnoses it; both read this one doc-free predicate.
    pub(crate) fn rank_without_extreme(self) -> bool {
        self.rank.is_some() && self.extreme.is_none()
    }
}

/// Whether a section or detail letter is blank: empty or only whitespace. The
/// mutation layer refuses such a letter and validation diagnoses it, both on
/// this one predicate, so a letter is never trimmed on entry.
pub(crate) fn letter_is_blank(letter: &str) -> bool {
    letter.trim().is_empty()
}

/// A point of a cut curve, by how the curve lies on the view and not by the way
/// it was made. A curve that a local cut or an end of the section stops short has
/// no point there, and no middle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CutPoint {
    /// The left end, or the lower one of a steep curve.
    Start,
    /// The other end.
    End,
    Mid,
    /// The centre of a round.
    Center,
}

/// Which line of a thread's representation an anchor names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ThreadPart {
    /// The major diameter: the three-quarter arc, or one of its two lines where
    /// the bore is seen from the side.
    Major,
    /// The other of those two lines.
    MajorB,
    /// The line across the bore where the thread ends.
    End,
}

impl ThreadPart {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Major => "major",
            Self::MajorB => "major_b",
            Self::End => "end",
        }
    }
}

/// One end of a dimension. `instance` names an assembly instance and stays
/// unused until step 10; it is stored, so a future pick can fill it without a
/// format change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Anchor {
    #[serde(rename = "ref")]
    pub r#ref: String,
    pub role: AnchorRole,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "String"))]
    pub instance: Option<String>,
}

impl Anchor {
    /// Whether this anchor is a section edge counted by rank without the
    /// extreme that rank is counted from.
    pub(crate) fn rank_without_extreme(&self) -> bool {
        matches!(
            self.role,
            AnchorRole::SectionEdge(cut) if cut.rank_without_extreme()
        )
    }
}

/// A dimension's tolerance. A tolerance is authored data, so every value is
/// stored. `symmetric` is one non-negative bound (`+/- value`); `deviation` and
/// `limits` carry two signed deviations from the measured value, and `limits`
/// only changes the spelling (value + upper / value + lower instead of
/// +upper / -lower).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Tolerance {
    Symmetric { value: f64 },
    Deviation { upper: f64, lower: f64 },
    Limits { upper: f64, lower: f64 },
}

impl Tolerance {
    /// The first reason this tolerance cannot be used, or `None`. A reducer
    /// refuses with this sentence; the validator names a stored one.
    pub fn problem(&self) -> Option<&'static str> {
        match self {
            Self::Symmetric { value } if !value.is_finite() => {
                Some("a tolerance bound must be a finite number")
            }
            Self::Symmetric { value } if *value < 0.0 => {
                Some("a symmetric tolerance cannot be negative")
            }
            Self::Symmetric { .. } => None,
            Self::Deviation { upper, lower } | Self::Limits { upper, lower }
                if !upper.is_finite() || !lower.is_finite() =>
            {
                Some("a tolerance bound must be a finite number")
            }
            Self::Deviation { .. } | Self::Limits { .. } => None,
        }
    }

    pub fn is_usable(&self) -> bool {
        self.problem().is_none()
    }
}

/// Where a dimension's value is taken. `2d` measures in the view plane, the
/// standard reading of a principal view that ignores depth; `3d` measures the
/// true model-space quantity, the reading of an axonometric view.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum MeasureSpace {
    #[serde(rename = "3d")]
    Model,
    #[serde(rename = "2d")]
    ViewPlane,
}

impl MeasureSpace {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Model => "3d",
            Self::ViewPlane => "2d",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DimensionDef {
    pub view: Ref,
    pub kind: DimKind,
    /// A `linear` dimension's unit direction in the view source's model frame
    /// (the part frame, or the assembly world); always present on `linear`.
    /// On a one-anchor `diameter` it is optional and makes the diameter
    /// linear: measured across the circle between its two extremes along this
    /// direction instead of by a radial leader. Every other kind has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[f64; 3]"))]
    pub along: Option<[f64; 3]>,
    /// An `angle`'s measured wedge: the unit model direction of the ray on `a`
    /// and of the ray on `b`, in the frame `along` uses. With it the text can
    /// move anywhere and the value stays; absent, the text picks the wedge.
    /// Every other kind has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "[[f64; 3]; 2]"))]
    pub rays: Option<[[f64; 3]; 2]>,
    /// Absent follows the view: a principal view measures in its plane, an
    /// axonometric view in 3D. Stored only when the user overrides it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "MeasureSpace"))]
    pub space: Option<MeasureSpace>,
    pub a: Anchor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Anchor"))]
    pub b: Option<Anchor>,
    /// View-local sheet millimetres from the projected model origin.
    pub text_at: [f64; 2],
    /// An override for the measured value. `<>` stands for the value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "String"))]
    pub text: Option<String>,
    /// Decimals; absent means the unit's default (style.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "u8"))]
    pub precision: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Tolerance"))]
    pub tolerance: Option<Tolerance>,
    /// What the dimension last measured, written on save and never authored:
    /// a dimension that lost its reference is drawn from it.
    // Boxed: a live document never holds one, and unboxed it would make every
    // feature of the log as large as itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "LastDimension"))]
    pub last: Option<Box<LastDimension>>,
}

/// A dimension's last good measurement. The quantity is stored rather than the
/// printed text, so the unit, decimals, text override and tolerance still
/// apply to it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct LastDimension {
    /// Millimetres, or degrees for an angle.
    pub quantity: f64,
    /// The view geometry it was drawn from, in the view's model frame in
    /// millimetres.
    pub measurement: Measurement,
    /// The measurement names the side of `b` first: it was taken from the line
    /// `a` to a point, or an angle that sweeps from its second line.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(optional, as = "Option<bool>"))]
    pub swapped: bool,
    /// The thread a diameter named, which it prints in place of its number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "String"))]
    pub designation: Option<String>,
}

/// An authored centre mark: a cross on a circle seen face-on, or a centre line
/// along a cylinder or cone seen side-on. The anchor's role chooses which.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct CentreMarkDef {
    pub view: Ref,
    /// A circle edge (role `center`) or an axial face (role `axis`).
    pub anchor: Anchor,
    /// Where the mark last stood, written on save and never authored: a mark
    /// that lost its target is drawn from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "LastCentreMark"))]
    pub last: Option<LastCentreMark>,
}

/// A centre mark's last good geometry, in the view's model frame in
/// millimetres.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LastCentreMark {
    /// The marked circle.
    Cross { centre: [f64; 2], radius: f64 },
    /// The face's axis: a point on it, its unit direction, and how far the
    /// face reaches along it on either side of the point.
    Line {
        centre: [f64; 2],
        dir: [f64; 2],
        reach: f64,
    },
}

impl LastCentreMark {
    /// The same mark in units `factor` times smaller.
    pub(crate) fn scaled(self, factor: f64) -> Self {
        let point = |p: [f64; 2]| [p[0] * factor, p[1] * factor];
        match self {
            Self::Cross { centre, radius } => Self::Cross {
                centre: point(centre),
                radius: radius * factor,
            },
            Self::Line { centre, dir, reach } => Self::Line {
                centre: point(centre),
                dir,
                reach: reach * factor,
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum NoteAttach {
    Sheet(Ref),
    View(Ref),
}

impl NoteAttach {
    pub fn target(&self) -> &Ref {
        match self {
            Self::Sheet(target) | Self::View(target) => target,
        }
    }

    pub fn is_sheet(&self) -> bool {
        matches!(self, Self::Sheet(_))
    }

    /// The canonical spelling. A payload may name the target without `@`; the
    /// stored document always carries it.
    pub fn normalized(&self) -> Self {
        match self {
            Self::Sheet(target) => Self::Sheet(Ref::new(target.as_str())),
            Self::View(target) => Self::View(Ref::new(target.as_str())),
        }
    }
}

/// Where a note's leader points. With an `anchor` the tip sits on that element
/// of the note's view, at the place on its drawn line nearest to `at`; an anchor
/// whose role names a point (start, end, mid, center or vertex) puts the tip on
/// that point instead. Without an anchor the tip is free and stays exactly at
/// `at`. Only a view note can hold an anchor.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NoteLeader {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "Anchor"))]
    pub anchor: Option<Anchor>,
    /// The tip in the note's own frame: sheet millimetres for a sheet note,
    /// view-local for a view note.
    pub at: [f64; 2],
}

/// The symbol a note's leader ends in at its tip.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LeaderStyle {
    None,
    Arrow,
    Dot,
}

/// The style a leader draws with, and the one it would draw with if the note
/// stored none.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct LeaderStyles {
    pub leader_style: LeaderStyle,
    pub leader_style_default: LeaderStyle,
}

/// A text that points at something: it always has a leader.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NoteDef {
    pub attach: NoteAttach,
    /// Sheet millimetres for a sheet note, view-local for a view note.
    pub at: [f64; 2],
    /// The typed words, or absent when the note follows the surface mark its
    /// leader points at. A typed text stays when the mark changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "String"))]
    pub text: Option<String>,
    pub leader: NoteLeader,
    /// Absent follows the tip: an arrow on an element, a dot anywhere else.
    /// It is not part of `leader`, which a tip drag replaces whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    #[cfg_attr(test, schemars(with = "LeaderStyle"))]
    pub leader_style: Option<LeaderStyle>,
}

impl NoteDef {
    /// The one place that knows the default: an arrow touches a line, a dot
    /// marks a place inside a part or on empty paper.
    pub fn leader_styles(&self) -> LeaderStyles {
        let default = if self.leader.anchor.is_some() {
            LeaderStyle::Arrow
        } else {
            LeaderStyle::Dot
        };
        LeaderStyles {
            leader_style: self.leader_style.unwrap_or(default),
            leader_style_default: default,
        }
    }
}

/// A plain text on a sheet or a view, a note without the leader.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct TextDef {
    pub attach: NoteAttach,
    /// Sheet millimetres for a sheet text, view-local for a view text.
    pub at: [f64; 2],
    pub text: String,
}

/// The part a note and a text share, so attachment, rendering and validation
/// follow one path for both. Only a note has a leader.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct TextItem<'a> {
    pub id: &'a str,
    pub attach: &'a NoteAttach,
    pub at: [f64; 2],
    pub text: Option<&'a str>,
    pub leader: Option<ItemLeader<'a>>,
}

/// A note's leader with the symbol it ends in.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct ItemLeader<'a> {
    pub anchor: Option<&'a Anchor>,
    pub at: [f64; 2],
    pub styles: LeaderStyles,
}

/// One entry of the ordered feature log, tagged by `kind` with the base fields
/// flat and the kind's parameters under the kind key.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum DrawingFeature {
    Sheet {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        sheet: SheetDef,
    },
    BaseView {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        base_view: BaseViewDef,
    },
    ProjectedView {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        projected_view: ProjectedViewDef,
    },
    SectionView {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        section_view: SectionViewDef,
    },
    DetailView {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        detail_view: DetailViewDef,
    },
    LocalCut {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        local_cut: LocalCutDef,
    },
    Note {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        note: NoteDef,
    },
    Text {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        text: TextDef,
    },
    Dimension {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        dimension: DimensionDef,
    },
    CentreMark {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "String"))]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        #[cfg_attr(test, schemars(with = "bool"))]
        visible: Option<bool>,
        centre_mark: CentreMarkDef,
    },
}

impl DrawingFeature {
    pub fn id(&self) -> &str {
        match self {
            Self::Sheet { id, .. }
            | Self::BaseView { id, .. }
            | Self::ProjectedView { id, .. }
            | Self::SectionView { id, .. }
            | Self::DetailView { id, .. }
            | Self::LocalCut { id, .. }
            | Self::Note { id, .. }
            | Self::Text { id, .. }
            | Self::Dimension { id, .. }
            | Self::CentreMark { id, .. } => id,
        }
    }

    pub fn label(&self) -> Option<&str> {
        match self {
            Self::Sheet { label, .. }
            | Self::BaseView { label, .. }
            | Self::ProjectedView { label, .. }
            | Self::SectionView { label, .. }
            | Self::DetailView { label, .. }
            | Self::LocalCut { label, .. }
            | Self::Note { label, .. }
            | Self::Text { label, .. }
            | Self::Dimension { label, .. }
            | Self::CentreMark { label, .. } => label.as_deref(),
        }
    }

    /// The stored spelling, equal to the `kind` tag in the document.
    pub fn kind_name(&self) -> &'static str {
        match self {
            Self::Sheet { .. } => "sheet",
            Self::BaseView { .. } => "base_view",
            Self::ProjectedView { .. } => "projected_view",
            Self::SectionView { .. } => "section_view",
            Self::DetailView { .. } => "detail_view",
            Self::LocalCut { .. } => "local_cut",
            Self::Note { .. } => "note",
            Self::Text { .. } => "text",
            Self::Dimension { .. } => "dimension",
            Self::CentreMark { .. } => "centre_mark",
        }
    }

    /// The human kind name a label fallback and a refusal message use.
    pub fn kind_label(&self) -> &'static str {
        match self {
            Self::Sheet { .. } => "sheet",
            Self::BaseView { .. } => "base view",
            Self::ProjectedView { .. } => "projected view",
            Self::SectionView { .. } => "section view",
            Self::DetailView { .. } => "detail view",
            Self::LocalCut { .. } => "local cut",
            Self::Note { .. } => "note",
            Self::Text { .. } => "text",
            Self::Dimension { .. } => "dimension",
            Self::CentreMark { .. } => "centre mark",
        }
    }

    /// The stored visibility flag; a sheet is never hidden, so it has none.
    pub fn visible(&self) -> Option<bool> {
        match self {
            Self::Sheet { .. } => None,
            Self::BaseView { visible, .. }
            | Self::ProjectedView { visible, .. }
            | Self::SectionView { visible, .. }
            | Self::DetailView { visible, .. }
            | Self::LocalCut { visible, .. }
            | Self::Note { visible, .. }
            | Self::Text { visible, .. }
            | Self::Dimension { visible, .. }
            | Self::CentreMark { visible, .. } => *visible,
        }
    }

    pub fn is_sheet(&self) -> bool {
        matches!(self, Self::Sheet { .. })
    }

    pub fn is_view(&self) -> bool {
        matches!(
            self,
            Self::BaseView { .. }
                | Self::ProjectedView { .. }
                | Self::SectionView { .. }
                | Self::DetailView { .. }
        )
    }

    /// The view's parent, for every view kind that has one. A base view has
    /// none.
    pub fn view_parent(&self) -> Option<&Ref> {
        match self {
            Self::ProjectedView { projected_view, .. } => Some(&projected_view.parent),
            Self::SectionView { section_view, .. } => Some(&section_view.parent),
            Self::DetailView { detail_view, .. } => Some(&detail_view.parent),
            _ => None,
        }
    }

    pub fn is_section_view(&self) -> bool {
        matches!(self, Self::SectionView { .. })
    }

    pub fn is_detail_view(&self) -> bool {
        matches!(self, Self::DetailView { .. })
    }

    pub fn is_note(&self) -> bool {
        matches!(self, Self::Note { .. })
    }

    pub fn is_text(&self) -> bool {
        matches!(self, Self::Text { .. })
    }

    /// The feature as a placed text, if it is a note or a text.
    pub fn text_item(&self) -> Option<TextItem<'_>> {
        match self {
            Self::Note { id, note, .. } => Some(TextItem {
                id,
                attach: &note.attach,
                at: note.at,
                text: note.text.as_deref(),
                leader: Some(ItemLeader {
                    anchor: note.leader.anchor.as_ref(),
                    at: note.leader.at,
                    styles: note.leader_styles(),
                }),
            }),
            Self::Text { id, text, .. } => Some(TextItem {
                id,
                attach: &text.attach,
                at: text.at,
                text: Some(&text.text),
                leader: None,
            }),
            _ => None,
        }
    }

    pub fn is_dimension(&self) -> bool {
        matches!(self, Self::Dimension { .. })
    }

    /// The view a dimension annotates, if this feature is one.
    pub fn dimension_view(&self) -> Option<&Ref> {
        match self {
            Self::Dimension { dimension, .. } => Some(&dimension.view),
            _ => None,
        }
    }

    pub fn is_local_cut(&self) -> bool {
        matches!(self, Self::LocalCut { .. })
    }

    /// The view a local cut opens, if this feature is one.
    pub fn local_cut_view(&self) -> Option<&Ref> {
        match self {
            Self::LocalCut { local_cut, .. } => Some(&local_cut.view),
            _ => None,
        }
    }

    pub fn is_centre_mark(&self) -> bool {
        matches!(self, Self::CentreMark { .. })
    }

    /// The view a centre mark annotates, if this feature is one.
    pub fn centre_mark_view(&self) -> Option<&Ref> {
        match self {
            Self::CentreMark { centre_mark, .. } => Some(&centre_mark.view),
            _ => None,
        }
    }

    pub fn is_base_view(&self) -> bool {
        matches!(self, Self::BaseView { .. })
    }

    pub fn is_projected_view(&self) -> bool {
        matches!(self, Self::ProjectedView { .. })
    }
}

fn finite_vector(vector: &[f64; 3]) -> bool {
    vector.iter().all(|value| value.is_finite())
}

fn vector_length_squared(vector: &[f64; 3]) -> f64 {
    vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]
}

fn cross_length_squared(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    let x = a[1] * b[2] - a[2] * b[1];
    let y = a[2] * b[0] - a[0] * b[2];
    let z = a[0] * b[1] - a[1] * b[0];
    x * x + y * y + z * z
}
