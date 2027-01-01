//! The small closed value sets the document surface spells inline in
//! `types/cad.ts`. A named enum keeps one Rust source for the wire spelling,
//! the TypeScript alias and the schema's enum.

use serde::{Deserialize, Serialize};

macro_rules! wire_enum {
    ($(#[$meta:meta])* $name:ident { $($variant:ident),* $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
        #[serde(rename_all = "snake_case")]
        pub enum $name {
            $($variant),*
        }
    };
}

wire_enum! {
    /// The unit a part document's numbers are written in.
    LengthUnit { Mm, Inch }
}

wire_enum! {
    ExtrudeDirection { Normal, Reverse, Symmetric }
}

wire_enum! {
    ExtrudeOperation { Add, Cut, New }
}

wire_enum! {
    ExtrudeTermination { Blind, UpTo, UpToNext, ThroughAll }
}

wire_enum! {
    /// Whether an up-to extrude builds the solid from the profile or the slab
    /// between the stop surface and its offset.
    UpToStart { Sketch, Surface }
}

wire_enum! {
    ChamferKind { Distance, AngleDistance, TwoDistance }
}

wire_enum! {
    ShellDirection { Inward, Outward }
}

wire_enum! {
    /// The shell corner treatment: an intersection or a rounded corner.
    ShellJoin { Sharp, Arc }
}

wire_enum! {
    BooleanOperation { Union, Subtract, Intersect }
}

wire_enum! {
    /// How one linear direction gets its step.
    LinearDirectionMode { DirectionDistance, DirectiveLength, Manual }
}

wire_enum! {
    PatternSubject { Body, Feature }
}

wire_enum! {
    PatternOperation { Add, New }
}

wire_enum! {
    /// The body-subject instance pattern adds Cut beside the other patterns' Add and New.
    InstancePatternOperation { Add, New, Cut }
}

wire_enum! {
    CurveSpacing { Equal, Distance }
}

wire_enum! {
    CurveOrientation { Tangent, NormalTo, Fixed }
}

wire_enum! {
    InstanceOrientation { Normal, Fixed }
}

wire_enum! {
    RevolveDirection { Normal, Reverse, Symmetric }
}

wire_enum! {
    /// How a hole's mouth is widened.
    HoleStyle { Simple, Counterbore, Countersink }
}

wire_enum! {
    /// A blind hole's bottom: a flat floor or the cone a twist drill leaves.
    HoleTip { Flat, DrillPoint }
}

wire_enum! {
    HoleDepthMode { Blind, ThroughAll }
}

wire_enum! {
    /// `normal` is the sketch plane's own normal; a face sketch's normal points
    /// out of its face, so a hole on a face usually wants reverse. An absent
    /// direction means normal for saved documents, while a new hole seeds
    /// reverse.
    HoleDirection { Normal, Reverse }
}

wire_enum! {
    MirrorSubject { Body, Feature }
}

wire_enum! {
    /// Which side of a split plane survives.
    SplitKeep { Above, Below, Both }
}

wire_enum! {
    TransformOperation { New, Replace }
}

wire_enum! {
    /// How a transform's translation is chosen.
    TransformTranslationKind { Manual, Target, DirectionDistance, DirectiveLength }
}

wire_enum! {
    HelixRadiusMode { Derived, Entered }
}

wire_enum! {
    HelixMode { PitchTurns, PitchHeight, TurnsHeight, AngleTurns, AngleHeight }
}

wire_enum! {
    HelixHand { Right, Left }
}

wire_enum! {
    HelixDirection { Normal, Reverse }
}

wire_enum! {
    /// How a plane definition is built.
    PlaneMode {
        Offset,
        MidPlane,
        ThreePoint,
        PlanePoint,
        LineAngle,
        EdgePoint,
        OnFace,
        OnFaceEdgeAngle,
        OriginRotation,
    }
}

wire_enum! {
    /// A world axis letter for an origin-rotation plane.
    PlaneAxis { X, Y, Z }
}

wire_enum! {
    /// Which in-plane axis rule a saved sketch or derived plane feature keeps.
    /// Absence is the world-up rule; `legacy` freezes the old axes a document
    /// was solved with before that rule existed.
    FrameRule { Legacy }
}

wire_enum! {
    /// Which end handles an initial params carry for a fit spline.
    Handles { Start, End, Both }
}

wire_enum! {
    SheetView { Folded, Flat }
}

wire_enum! {
    /// How a flange length is measured.
    SheetLengthRef { Outer, Inner, Tangent }
}

wire_enum! {
    SheetDirection { Up, Down }
}

wire_enum! {
    /// Which side of the bend line stays put.
    SheetBendFixedSide { Left, Right }
}

wire_enum! {
    /// Where the bend zone sits relative to the line.
    SheetBendLinePosition { Start, Middle, End }
}

wire_enum! {
    SheetRipRelief { Round, Square }
}

wire_enum! {
    /// How an End leaves the body: bent as tracked, or its flat solid.
    SheetMetalEndResult { Bent, Flat }
}

wire_enum! {
    SweepTransition { Mitre, Round }
}

wire_enum! {
    MateKind {
        Fixed,
        Sliding,
        Rotating,
        SlidingRotating,
        Spherical,
        Parallel,
        ParallelPlaneDistance,
        Tangential,
        CopyRotation,
    }
}

wire_enum! {
    /// The two reference slots of a mate.
    MateRefField { RefA, RefB }
}

wire_enum! {
    AssemblyFeatureKind { PartInstance, Mate, Origin, Plane }
}

wire_enum! {
    /// The document's format discriminator for an assembly.
    AssemblyKind { Assembly }
}

// Feature tags. Each feature struct carries its own single-variant enum so a
// union member's `kind` stays a literal after the TypeScript generation.
macro_rules! feature_kind {
    ($(#[$meta:meta])* $name:ident => $variant:ident) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
        #[serde(rename_all = "snake_case")]
        pub enum $name {
            $variant,
        }
    };
}

feature_kind!(OriginFeatureKind => Origin);
feature_kind!(SketchFeatureKind => Sketch);
feature_kind!(PlaneFeatureKind => Plane);
feature_kind!(ExtrudeFeatureKind => Extrude);
feature_kind!(RevolveFeatureKind => Revolve);
feature_kind!(SweepFeatureKind => Sweep);
feature_kind!(WrapFeatureKind => Wrap);
feature_kind!(FilletFeatureKind => Fillet);
feature_kind!(ChamferFeatureKind => Chamfer);
feature_kind!(ShellFeatureKind => Shell);
feature_kind!(MoveFaceFeatureKind => MoveFace);
feature_kind!(DeleteFaceFeatureKind => DeleteFace);
feature_kind!(BooleanFeatureKind => Boolean);
feature_kind!(LinearPatternFeatureKind => LinearPattern);
feature_kind!(CircularPatternFeatureKind => CircularPattern);
feature_kind!(CurvePatternFeatureKind => CurvePattern);
feature_kind!(InstancePatternFeatureKind => InstancePattern);
feature_kind!(DerivePartFeatureKind => DerivePart);
feature_kind!(DeletePartFeatureKind => DeleteBody);
feature_kind!(HoleFeatureKind => Hole);
feature_kind!(SurfaceMarkFeatureKind => SurfaceMark);
feature_kind!(TransformFeatureKind => Transform);
feature_kind!(MirrorFeatureKind => Mirror);
feature_kind!(SplitFeatureKind => Split);
feature_kind!(VariableFeatureKind => Variable);
feature_kind!(HelixFeatureKind => Helix);
feature_kind!(ImportStepFeatureKind => ImportStep);
feature_kind!(SheetMetalStartFeatureKind => SheetMetalStart);
feature_kind!(SheetEdgeFlangeFeatureKind => SheetEdgeFlange);
feature_kind!(SheetBendFeatureKind => SheetBend);
feature_kind!(SheetMetalEndFeatureKind => SheetMetalEnd);
