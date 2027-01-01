/**
 * The OCCT 8.0.1 embind surface (the ftobler/oversolved-occt build) the kernel
 * actually touches. Member names mirror the real module exactly, so the live
 * module satisfies this interface with a single structural cast.
 *
 * The build's generator keeps opencascade.js naming: several constructors
 * become classes `C_1`, `C_2`, ...; an overloaded method `M` becomes `M_1`,
 * `M_2`, ...; N is the position among the public declarations of that name in
 * header order. A class with one public constructor binds it on the class
 * itself. The suffixes and exact arities are not cosmetic, and embind binds no
 * default arguments, so every defaulted parameter is passed:
 *   - `BRepPrimAPI_MakeBox_2` is the 3-arg box; `_3` the (corner, dx, dy, dz) form.
 *   - `BRep_Tool.Triangulation` takes the mesh purpose as a third argument.
 *   - Every `Build`/`Perform` that OCCT declares with a defaulted
 *     `Message_ProgressRange` takes one: pass `noProgress(oc)` (defaultArgs.ts).
 *   - There is no `TopTools_ListIteratorOfListOfShape`; drain a list with
 *     `Size()` + `First_1()` + `RemoveFirst()`.
 */

export interface OccDisposable {
  delete(): void
  // embind proxies expose this guard.
  isDeleted?(): boolean
}

// Distinct aliases for readability at call sites. Structurally all disposable.
export type OccShape = OccDisposable
export type OccPnt = OccDisposable
export type OccVec = OccDisposable

/** A 1-based TColgp_Array1OfPnt (Bezier/BSpline poles). */
export interface OccPntArray extends OccDisposable {
  SetValue(index: number, pnt: OccPnt): void
}

/** TColStd_Array1OfReal(lower, upper): 1-based f64 array (B-spline knots). */
export interface OccRealArray extends OccDisposable {
  SetValue(index: number, value: number): void
}

/** TColStd_Array1OfInteger(lower, upper): 1-based integer array (multiplicities). */
export interface OccIntArray extends OccDisposable {
  SetValue(index: number, value: number): void
  Value(index: number): number
  Length(): number
  Lower(): number
  Upper(): number
}

/** Geom_BSplineCurve(poles, knots, multiplicities, degree), with the knot
 *  removal the fit-spline writer uses to recover the C2 form. `NbPoles` and
 *  `Continuity` are the read-back a real-OCC test uses to prove the writer
 *  produced CadQuery's clamped C2 curve, not the C0 chain. */
export interface OccBSplineCurve extends OccDisposable {
  RemoveKnot(index: number, multiplicity: number, tolerance: number): boolean
  NbPoles(): number
  Continuity(): OccEnumValue
}

/** Handle_Geom_BSplineCurve: the smart-pointer wrapper `BRepAdaptor_Curve`
 *  hands back; `get()` reaches the curve without taking ownership of it. */
export interface OccBSplineHandle extends OccDisposable {
  get(): OccBSplineCurve
}

export interface OccPolygonBuilder extends OccDisposable {
  Add_1(p: OccPnt): void
  Close(): void
  Wire(): OccShape
}

export interface OccFaceBuilder extends OccDisposable {
  Face(): OccShape
  // False when the (wire, onlyPlane) face could not be built, e.g. non-coplanar.
  IsDone(): boolean
  // Add a hole wire to the face under construction (BRepBuilderAPI_MakeFace::Add).
  Add(wire: OccShape): void
}

export interface OccPrismBuilder extends OccDisposable {
  Shape(): OccShape
  // False when the prism/revolve builder could not complete (invalid profile,
  // degenerate axis, ...).
  IsDone(): boolean
  // Sub-shapes generated from a profile sub-shape: the lineage sharp edge.
  Generated(s: OccShape): OccListOfShape
  // The start (profile-side) generated shape; used to name the start cap.
  FirstShape?(): OccShape
  // The end (swept-to) generated shape; used to name the end cap.
  LastShape?(): OccShape
}

/** BRepPrimAPI_MakeCylinder: a prism builder whose primitive also hands out its
 *  three faces by role, the same faces (IsSame) its Shape() is made of. */
export interface OccCylinderBuilder extends OccPrismBuilder {
  Cylinder(): OccCylinderPrimitive
}

/** BRepPrim_Cylinder (a BRepPrim_OneAxis): the lateral face and the two discs,
 *  bottom at the axis origin and top at the far end of the height. */
export interface OccCylinderPrimitive extends OccDisposable {
  LateralFace(): OccShape
  TopFace(): OccShape
  BottomFace(): OccShape
}

export interface OccListOfShape extends OccDisposable {
  Size(): number
  First_1(): OccShape
  RemoveFirst(): void
  Append_1(s: OccShape): void
}

/** BRepOffsetAPI_ThruSections: the loft between two or more section wires. The
 *  extrude taper fallback uses the solid form with two wires (profile and its
 *  offset moved to the top). `AddWire` is the one-argument overload in this
 *  build, and `AddVertex` is the TopoDS_Vertex overload only (a gp_Pnt throws a
 *  BindingError): the apex section of a taper that closes at its distance is a
 *  vertex from `BRepBuilderAPI_MakeVertex`. */
export interface OccThruSectionsBuilder extends OccDisposable {
  CheckCompatibility(check: boolean): void
  AddWire(wire: OccShape): void
  AddVertex(vertex: OccShape): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  Shape(): OccShape
  FirstShape(): OccShape
  LastShape(): OccShape
  GeneratedFace(edge: OccShape): OccShape
}

/** BRepOffsetAPI_MakeOffset: offset a planar wire (or face) in its own plane.
 *  `Perform(offset, alt)` does the work; a collapsed offset returns a wire with
 *  no edges rather than throwing. */
export interface OccOffsetMaker extends OccDisposable {
  Perform(offset: number, alt: number): void
  IsDone?(): boolean
  Shape(): OccShape
}

/** LocOpe_DPrism: the draft prism investigated for the taper feature. It is not
 *  the shipped builder (it cannot take a face with holes and leaves unsewn
 *  edges), but the spike test keeps the binding pinned. */
export interface OccDPrismBuilder extends OccDisposable {
  IsDone(): boolean
  Shape(): OccShape
  Shapes(edge: OccShape): OccListOfShape
  FirstShape(): OccShape
  LastShape(): OccShape
}

/**
 * BRepOffsetAPI_MakePipeShell: sweep a profile along a spine. Shares the
 * Shape()/Generated() lineage surface with OccPrismBuilder; adds the
 * sweep-specific setup + capping calls. `Add_1(profile, contact, correction)`
 * is the 3-arg overload; `SetTransitionMode` and `Build` take the default arg.
 */
export interface OccPipeShellBuilder extends OccPrismBuilder {
  SetTransitionMode(mode: OccEnumValue): void
  // The pipe-shell trihedron modes. This build binds exactly four `SetMode`
  // overloads, each one argument: `_1` the boolean Frenet law, `_2` gp_Ax2,
  // `_3` the gp_Dir binormal a constant-axis helix sweep wants, and `_4` the
  // TopoDS_Shape SpineSupport. The auxiliary-spine overload
  // `SetMode(TopoDS_Wire, bool, BRepFill_TypeOfContact)` -- what CadQuery's
  // twisted extrude uses -- is NOT among them, and neither is the
  // `BRepFill_TypeOfContact` enum, which is why `extrude.twist` lofts sections
  // (`occ/twistPrism.ts`) instead. `_1` is the fallback a B-spline spine needs
  // (OCCT 8 refuses it under the default corrected-Frenet law). The suffixes and
  // the missing overload are pinned by helixEdgeProbeReal.test.ts and
  // twistPrismReal.test.ts.
  SetMode_1(isFrenet: boolean): void
  SetMode_3(dir: OccDisposable): void
  Add_1(profile: OccShape, withContact: boolean, withCorrection: boolean): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  MakeSolid(): boolean
}

/**
 * The minimal history surface a name-transfer pass reads off any modifier: the
 * builder-style narration of what became of an input sub-shape. BRepFilletAPI,
 * BRepOffsetAPI_MakeThickSolid and BRepOffsetAPI_MakeOffsetShape (a
 * BRepBuilderAPI_MakeShape subclass) all expose it, so identity transfer is one
 * implementation over this shape rather than one per maker.
 */
export interface OccModifierHistory extends OccDisposable {
  IsDeleted(shape: OccShape): boolean
  Modified(shape: OccShape): OccListOfShape
  Generated(shape: OccShape): OccListOfShape
}

/**
 * BRepFilletAPI_Make{Fillet,Chamfer}: the edge-modifier makers. They share the
 * boolean-style history surface (IsDeleted / Modified / Generated) plus the
 * edge-add calls. `Add_2(value, edge)` is the (radius|distance, edge) overload;
 * `AddDA(distance, angle, edge, face)` is the chamfer angle-distance form: the
 * distance is measured on the reference FACE and the angle taken from it, so
 * the face is not optional. This declaration said three arguments until
 * 2026-09-15, which compiled fine and threw `BindingError: called with 3
 * arguments, expected 4` on every call.
 */
export interface OccEdgeModifierMaker extends OccModifierHistory {
  Add_2(value: number, edge: OccShape): void
  // BRepFilletAPI_MakeChamfer::Add(Dis1, Dis2, E, F): a two-distance chamfer,
  // Dis1 measured on face F and Dis2 on the edge's other face. Pinned by
  // chamferTwoDistanceReal.test.ts (a 10-cube edge at 1/2 removes 10).
  Add_3(distance1: number, distance2: number, edge: OccShape, face: OccShape): void
  AddDA(distance: number, angle: number, edge: OccShape, face: OccShape): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  Shape(): OccShape
}

/**
 * BRepOffsetAPI_MakeThickSolid: hollow a solid to a wall thickness with zero or
 * more closing (removed) faces. `MakeThickSolidByJoin` is the 10-arg form
 * (shape, closingFaces, offset, tol, mode, intersection, selfInter, join,
 * removeIntEdges, progress); embind binds every argument, defaulted or not.
 * History: a kept face `Generated()` its offset wall, a removed face
 * `Modified()` into its rim.
 */
export interface OccThickSolidMaker extends OccModifierHistory {
  MakeThickSolidByJoin(
    shape: OccShape,
    closingFaces: OccListOfShape,
    offset: number,
    tol: number,
    mode: OccEnumValue,
    intersection: boolean,
    selfInter: boolean,
    join: OccEnumValue,
    removeIntEdges: boolean,
    progress: OccDisposable,
  ): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  Shape(): OccShape
}

/**
 * BRepOffsetAPI_MakeOffsetShape: the 3D offset/clearance maker and the shell
 * fallback (a BRepBuilderAPI_MakeShape subclass, so it shares the builder
 * history surface). `PerformByJoin` is the 9-arg form (shape, offset, tol,
 * mode, intersection, selfInter, join, removeIntEdges, progress). History is
 * `Generated` (NOT `Modified`): for every source face exactly one grown face
 * comes back, which `IsSame`s a face of the result. `Shape()` is untracked for
 * our purposes (the caller owns it/registers it).
 */
export interface OccOffsetShapeMaker extends OccModifierHistory {
  PerformByJoin(
    shape: OccShape,
    offset: number,
    tol: number,
    mode: OccEnumValue,
    intersection: boolean,
    selfInter: boolean,
    join: OccEnumValue,
    removeIntEdges: boolean,
    progress: OccDisposable,
  ): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  Shape(): OccShape
}

/**
 * BRepAlgoAPI_Defeaturing: remove faces and heal the gap by extending the
 * neighbours' surfaces. It is a BRepAlgoAPI_BuilderAlgo, so it shares the
 * boolean-style history surface (IsDeleted / Modified / Generated, present only
 * after `SetToFillHistory(true)`) without the boolean argument/tool calls.
 *
 * Bound methods pinned by defeatureReal.test.ts: `SetShape`, `AddFaceToRemove`,
 * `AddFacesToRemove`, `SetToFillHistory`, `Build`, `IsDone`, `Shape`,
 * `IsDeleted`, `Modified`, `Generated`. The BOPAlgo_Options side (`HasErrors` /
 * warnings) is NOT bound, so the "feature could not be removed" warning OCCT
 * prints is invisible here; `IsDeleted(face) == false` on a requested face is
 * the only failure signal (a silent no-op otherwise reads as a valid result).
 */
export interface OccDefeaturingMaker extends OccModifierHistory {
  SetShape(shape: OccShape): void
  AddFaceToRemove(face: OccShape): void
  AddFacesToRemove(faces: OccListOfShape): void
  SetToFillHistory(fill: boolean): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  Shape(): OccShape
}

/**
 * OversolvedDefeaturing (build repo helper, `bindings/oversolved_defeature.cpp`
 * over a link-time derived copy of BOPAlgo_RemoveFeatures): the same surface as
 * BRepAlgoAPI_Defeaturing plus the adjacent-face extension. Upstream grows every
 * neighbour of a removed feature by the feature's bbox diagonal; the scale
 * multiplies that length (1, the default, is upstream exactly). A scale too
 * short to close the gap fails like an impossible removal: `IsDone` true, the
 * face not `IsDeleted`. A scale that is not positive and finite throws.
 */
export interface OccScaledDefeaturingMaker extends OccDefeaturingMaker {
  SetExtensionScale(scale: number): void
  ExtensionScale(): number
}

/**
 * BRepTools_History from a boolean op (algo.History()) or a ShapeUpgrade
 * (unify.History_1()). The `Modified`/`Generated` lists drain via
 * Size/First_1/RemoveFirst -- there is no list-iterator binding in this build.
 */
export interface OccHistory extends OccDisposable {
  IsRemoved(s: OccShape): boolean
  Modified(s: OccShape): OccListOfShape
}

/** A history the kernel layer writes itself, for a pass OCCT has no record of. */
export interface OccHistoryRecord extends OccHistory {
  AddModified(from: OccShape, to: OccShape): void
  Remove(s: OccShape): void
}

/** A Handle_BRepTools_History; `.get()` yields the History object. */
export interface OccHistoryHandle extends OccDisposable {
  get(): OccHistory
}

/** BRepExtrema_DistShapeShape: the minimum distance between two shapes'
 *  boundaries. `Value()` is that distance once `IsDone()`; a shared face reads
 *  0 while a Common over the same pair produces no solid at all. The witness
 *  points are 1-based like every OCCT array, and each returns a fresh gp_Pnt
 *  the caller owns. */
export interface OccExtrema extends OccDisposable {
  IsDone(): boolean
  Value(): number
  PointOnShape1(N: number): OccPntValue
  PointOnShape2(N: number): OccPntValue
}

/** BRepAlgoAPI_Cut/Fuse/Common: the history-aware boolean operation. */
export interface OccBooleanOp extends OccDisposable {
  SetArguments(args: OccListOfShape): void
  SetTools(tools: OccListOfShape): void
  SetToFillHistory(fill: boolean): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  HasHistory(): boolean
  History(): OccHistoryHandle
  Shape(): OccShape
}

/** BRepAlgoAPI_Splitter: split an argument shape by tool shapes (faces or
 *  solids). A plain BRepAlgoAPI_BuilderAlgo, so it has no history surface --
 *  declared on its own rather than as an OccBooleanOp. */
export interface OccSplitter extends OccDisposable {
  SetArguments(args: OccListOfShape): void
  SetTools(tools: OccListOfShape): void
  SetToFillHistory(fill: boolean): void
  Build(progress: OccDisposable): void
  IsDone(): boolean
  HasHistory(): boolean
  History(): OccHistoryHandle
  Shape(): OccShape
}

/**
 * IntCurvesFace_ShapeIntersector: cast a line against a shape and read the
 * hits in order. `Perform_1` is the gp_Lin form (3 args: line, PInf, PSup);
 * the `_2` form takes a Handle_Adaptor3d_Curve, which is how the build
 * names the two overloads. `WParameter(i)` is the signed parameter on the
 * line, i.e. the distance from its origin, and `Face(i)` the hit face.
 * There is no gp_Lin reader after the fact, so keep the line alive until the
 * hits are read.
 */
export interface OccShapeIntersector extends OccDisposable {
  Load(shape: OccShape, tolerance: number): void
  Perform_1(line: OccDisposable, pInf: number, pSup: number): void
  IsDone(): boolean
  NbPnt(): number
  WParameter(index: number): number
  Face(index: number): OccShape
}

/** One BRepOffset_Interval: the edge-convexity the analyse classified, a
 *  `ChFiDS_TypeOfConcavity` (OCCT 7.6 retired `BRepOffset_Type`). */
export interface OccOffsetInterval extends OccDisposable {
  Type_2(): OccEnumValue
}

/** BRepOffset_ListOfInterval: the intervals an edge belongs to (empty for an
 *  edge the analyse did not see). First_1() reads the first; there is no
 *  iterator binding in this build. */
export interface OccOffsetIntervalList extends OccDisposable {
  Size(): number
  First_1(): OccOffsetInterval
}

/** BRepOffset_Analyse: classify a solid's edges Convex / Concave / Tangent
 *  against an angular tolerance. `Type(edge)` yields the intervals of one edge. */
export interface OccOffsetAnalyse extends OccDisposable {
  Type(edge: OccShape): OccOffsetIntervalList
}

/** BRepClass_FaceClassifier: classify a point against a face (IN / ON / OUT).
 *  Constructed empty, then Perform_2 run per point. Both forms end in OCCT's
 *  defaulted (useBndBox, gapCheckTol); pass the defaults from defaultArgs.ts. */
export interface OccFaceClassifier extends OccDisposable {
  // The 3D form: the point is projected onto the face's surface first.
  Perform_2(face: OccShape, pnt: OccPnt, tol: number, useBndBox: boolean, gapCheckTol: number): void
  // The 2D form: the point is already in the surface's parameter space, so it
  // classifies against the face's wires without the projection (which is
  // unreliable on a closed surface: a point below a cone's base circle
  // projects onto the other nappe). Move-face's curved kinds use this one.
  Perform_1(face: OccShape, pnt2d: OccPnt2d, tol: number, useBndBox: boolean, gapCheckTol: number): void
  State(): OccEnumValue
}

/** BRep_Builder: the low-level builder used to assemble a TopoDS_Compound, and
 *  to promote a TopoDS_Shell into a TopoDS_Solid for the offset normalisation. */
export interface OccBRepBuilder extends OccDisposable {
  MakeCompound(compound: OccShape): void
  MakeSolid(solid: OccShape): void
  MakeShell(shell: OccShape): void
  Add(parent: OccShape, shape: OccShape): void
  // UpdateVertex(V, P, Tol): move a vertex onto P and give it this tolerance.
  // Used by the profile wire builder's targeted joint weld, not general healing.
  UpdateVertex_1(vertex: OccShape, point: OccPnt, tol: number): void
}

/** ShapeUpgrade_UnifySameDomain: cadquery Shape.clean() with exposed history. */
export interface OccUnify extends OccDisposable {
  AllowInternalEdges(allow: boolean): void
  /** The two tolerances `IsSameDomain` reads before folding two faces: a plane
   *  pair is the same domain when their directions are parallel within the
   *  angular one and their planes are closer than the linear one. OCC's
   *  compiled-in defaults are `Precision::Confusion()` / `Precision::Angular()`
   *  (mirrored as OCC_CONFUSION / OCC_ANGULAR); the merge passes the solver's
   *  reported precision instead, so the call is explicit. */
  SetLinearTolerance(tolerance: number): void
  SetAngularTolerance(tolerance: number): void
  Build(): void
  Shape(): OccShape
  History_1(): OccHistoryHandle
}

export interface OccExplorer extends OccDisposable {
  More(): boolean
  Next(): void
  Current(): OccShape
}

/** 3D point / direction: gp_Pnt, gp_Dir, gp_Vec all expose X/Y/Z accessors. */
export interface OccXYZ extends OccDisposable {
  X(): number
  Y(): number
  Z(): number
}

/** gp_Pnt additionally transforms by a gp_Trsf (mesh node -> world). */
export interface OccPntValue extends OccXYZ {
  // Allocates a new point; the caller owns it. Prefer `Transform` in hot loops.
  Transformed(trsf: OccTrsf): OccPntValue
  // In-place transform -- no allocation.
  Transform(trsf: OccTrsf): void
}

/** Embind enum value carrying a numeric `.value`. */
export interface OccEnumValue {
  value: number
}

export interface OccTriangle extends OccDisposable {
  // 1-based node index for corner i (i in 1..3).
  Value(i: number): number
}

/** Triangle-count only: what the mesh handling needs. */
export interface OccTriangulationBasic {
  NbTriangles(): number
}

/** Full node/triangle access, used by the tessellation port. */
export interface OccTriangulation extends OccTriangulationBasic {
  NbNodes(): number
  // 1-based node, in the triangulation's local frame (apply location Trsf).
  Node(i: number): OccPntValue
  // 1-based triangle.
  Triangle(i: number): OccTriangle
}

export interface OccTriangulationHandleBasic extends OccDisposable {
  IsNull(): boolean
  get(): OccTriangulationBasic | null
}

export interface OccTriangulationHandle extends OccDisposable {
  IsNull(): boolean
  get(): OccTriangulation | null
}

/** A B-rep edge's chain of 1-based node indices into a face triangulation. */
export interface OccPolygonOnTriangulation extends OccDisposable {
  NbNodes(): number
  // The full index array; per-node `Node(i)` is not bound in this build.
  Nodes(): OccIntArray
}

export interface OccPolygonOnTriangulationHandle extends OccDisposable {
  IsNull(): boolean
  get(): OccPolygonOnTriangulation | null
}

export interface OccGProps extends OccDisposable {
  CentreOfMass(): OccXYZ
  Mass(): number
}

export interface OccSurfaceAdaptor extends OccDisposable {
  GetType(): OccEnumValue
  Tolerance(): number
  FirstUParameter(): number
  LastUParameter(): number
  FirstVParameter(): number
  LastVParameter(): number
  // Periodicity/closure of the surface's parameter directions. A widened
  // freeform patch must not wrap a periodic direction past its own period, and
  // a closed (full) direction must not be widened past its poles/edges.
  IsUPeriodic(): boolean
  IsVPeriodic(): boolean
  IsUClosed(): boolean
  IsVClosed(): boolean
  UPeriod(): number
  VPeriod(): number
  // Only valid when GetType() is GeomAbs_Plane (used for face-profile planes).
  Plane(): OccPln
  // Point + first derivatives at (u, v); p/du/dv are caller-allocated out-params.
  D1(u: number, v: number, p: OccXYZ, du: OccXYZ, dv: OccXYZ): void
  // Only valid when GetType() is GeomAbs_Cylinder.
  Cylinder(): OccAnalyticCylinder
  // Only valid when GetType() is GeomAbs_Cone.
  Cone(): OccAnalyticCone
  // Only valid when GetType() is GeomAbs_Sphere.
  Sphere(): OccAnalyticSphere
  // Only valid when GetType() is GeomAbs_Torus.
  Torus(): OccAnalyticTorus
  /** The revolution axis. Only valid when GetType() is
   *  GeomAbs_SurfaceOfRevolution. The seam re-seat rotates such a face's
   *  surface about it, which shifts u without moving the surface. */
  AxeOfRevolution(): OccAxisDir
}

/** gp_Cylinder read accessors (BRepAdaptor_Surface.Cylinder()). */
export interface OccAnalyticCylinder extends OccDisposable {
  Axis(): OccAxisDir
  Position(): OccAx3
  Radius(): number
}

/** gp_Cone read accessors (BRepAdaptor_Surface.Cone()). `SemiAngle` is the half
 *  angle from the axis: the move-face extender needs it to stop the extended
 *  face at the apex (only one nappe may split the slab). */
export interface OccAnalyticCone extends OccDisposable {
  Axis(): OccAxisDir
  Position(): OccAx3
  RefRadius(): number
  SemiAngle(): number
}

/** gp_Sphere read accessors (BRepAdaptor_Surface.Sphere()). */
export interface OccAnalyticSphere extends OccDisposable {
  Position(): OccAx3
  Radius(): number
}

/** gp_Torus read accessors (BRepAdaptor_Surface.Torus()). */
export interface OccAnalyticTorus extends OccDisposable {
  Axis(): OccAxisDir
  Position(): OccAx3
  MajorRadius(): number
  MinorRadius(): number
}

/** gp_Pnt2d / gp_Dir2d: a 2D point or direction on a face's parameter space. */
export interface OccPnt2d extends OccDisposable {
  X(): number
  Y(): number
}

export interface OccCircle2d extends OccDisposable {
  Location(): OccPnt2d
  Radius(): number
}

/** BRepAdaptor_Curve2d: a face PCurve (2D parameter-space curve of an edge). */
export interface OccCurve2dAdaptor extends OccDisposable {
  FirstParameter(): number
  LastParameter(): number
  GetType(): OccEnumValue
  Circle(): OccCircle2d
  Value(u: number): OccPnt2d
}

export interface OccWireExplorer extends OccDisposable {
  More(): boolean
  Next(): void
  Current(): OccShape
}

/** gp_Ax3 read accessors (a plane's coordinate frame). By-value embind return:
 *  each Position()/accessor proxy owns WASM memory and must be deleted. */
export interface OccAx3 extends OccDisposable {
  Location(): OccXYZ
  XDirection(): OccXYZ
  YDirection(): OccXYZ
  Direction(): OccXYZ
  // False for a left-handed frame, which a mirror leaves behind.
  Direct(): boolean
}

export interface OccPln extends OccDisposable {
  Position(): OccAx3
}

export interface OccSLProps extends OccDisposable {
  Normal(): OccXYZ
  IsNormalDefined(): boolean
}

export interface OccEdgeBuilder extends OccDisposable {
  Edge(): OccShape
}

/**
 * A handle (e.g. Handle_Geom_TrimmedCurve) whose `.get()` yields the object.
 * `.get()` mints a FRESH embind wrapper per call in this build (probed in
 * occ/primitivesReal.test.ts, wave 10 D2): never rely on two results being the
 * same JS object. Each wrapper is a borrowed view of a C++ object the handle
 * owns, so it must NOT be `.delete()`d (that frees the object out from under
 * the handle, as `forEachTransferredFace` in stepIo.ts notes); each call only
 * strands a small JS-side wrapper registration.
 */
export interface OccGeomHandle extends OccDisposable {
  get(): OccDisposable | null
}

export interface OccArcMaker extends OccDisposable {
  IsDone(): boolean
  Value(): OccGeomHandle
}

export interface OccWireBuilder extends OccDisposable {
  Add_1(edge: OccShape): void
  // False when the added edges do not chain into a single connected wire.
  IsDone(): boolean
  Wire(): OccShape
}

/** BRepBuilderAPI_MakeVertex: the vertex a loft uses as its apex section. */
export interface OccVertexBuilder extends OccDisposable {
  Vertex(): OccShape
}

export interface OccShapeFixFace extends OccDisposable {
  FixOrientation_1(): boolean
  Perform(progress: OccDisposable): void
  Face(): OccShape
  // The substitutions the fix made, so a neighbour can take the same new edges.
  Context(): OccReShapeHandle
}

export interface OccShapeFixWire extends OccDisposable {
  Load_1(wire: OccShape): void
  SetPrecision(precision: number): void
  // OCCT's default modeBoth is false.
  FixReorder_1(modeBoth: boolean): boolean
  FixConnected_1(precision: number): boolean
  Perform(progress: OccDisposable): void
  Wire(): OccShape
}

export interface OccLocation extends OccDisposable {
  Transformation(): OccTrsf
}

/** A sub-shape (edge/vertex) we dedup by topological identity. */
export interface OccSubShape extends OccDisposable {
  IsSame(other: OccDisposable): boolean
  /** The shape's own placement (TopoDS_Shape::Location_1), composed by the
   *  explorer walk. Imported solid identity reads it to break repeated-instance
   *  ties without falling back to geometry. */
  Location_1(): OccLocation
  /** The shape's orientation in its parent (FORWARD or REVERSED); every shape
   *  proxy in this build exposes it. */
  Orientation_1(): OccEnumValue
  // True when the two shapes share the same TShape (ignores orientation).
  IsPartner(other: OccDisposable): boolean
  /** The same shape carried under `loc`. Passing an identity `TopLoc_Location`
   *  strips the placement, which is what makes `IsSame`/`HashCode` compare two
   *  differently-placed instances of one TShape as equal. `raiseExc` is OCCT's
   *  defaulted check for a scaled location; pass false, the default. */
  Located(loc: OccDisposable, raiseExc: boolean): OccShape
  /** TShape-derived hash in [1, upperBound], orientation-independent (matches
   *  `IsSame`). Bounded, so equal hashes still need an `IsSame` confirm.
   *  OCCT 7.8 replaced the member with `std::hash<TopoDS_Shape>`, so it exists
   *  only where the build binds it by hand; subshapeIdentity.ts reads it
   *  optionally. */
  HashCode?(upperBound: number): number
}

/** gp_Ax2 coordinate frame: location, main direction and its X direction. */
export interface OccAx2 extends OccDisposable {
  XDirection(): OccXYZ
}

/** gp_Ax1 read accessors (gp_Circle/gp_Ellipse .Axis()/.XAxis()). By-value
 *  embind return: the proxy owns WASM memory and must be deleted. */
export interface OccAxisDir extends OccDisposable {
  Location(): OccXYZ
  Direction(): OccXYZ
}

export interface OccCircle extends OccDisposable {
  Location(): OccXYZ
  Radius(): number
  Axis(): OccAxisDir
  XAxis(): OccAxisDir
}

export interface OccEllipse extends OccDisposable {
  Location(): OccXYZ
  MajorRadius(): number
  MinorRadius(): number
  Axis(): OccAxisDir
  XAxis(): OccAxisDir
}

export interface OccCurveAdaptor extends OccDisposable {
  GetType(): OccEnumValue
  FirstParameter(): number
  LastParameter(): number
  Value(u: number): OccXYZ
  Tolerance(): number
  Circle(): OccCircle
  Ellipse(): OccEllipse
  /** The B-spline this edge was built from (only when GetType is
   *  GeomAbs_BSplineCurve). */
  BSpline(): OccBSplineHandle
}

/** Bnd_Box: the per-corner reads of an axis-aligned box. */
export interface OccBndBox extends OccDisposable {
  GetXMin(): number
  GetYMin(): number
  GetZMin(): number
  GetXMax(): number
  GetYMax(): number
  GetZMax(): number
}

/** `OversolvedMesh.FaceTriangulation`'s result: x, y, z per node and three
 *  node indices per triangle, flat. */
export interface OccFaceTriangulation {
  nodes: Float64Array
  triangles: Int32Array
}

/** `OversolvedFaceFacts.Read`'s result: `faceCount` rows of `Stride()` values. */
export interface OccFaceFactTable {
  faceCount: number
  facts: Float64Array
}

/** Opaque embind enum value (e.g. `TopAbs_ShapeEnum.TopAbs_FACE`). */
export type OccShapeEnumValue = object

/** `OversolvedHlr.Project`'s result: one flat row per output segment. */
export interface OccHlrResult {
  segClass: Uint8Array
  segShape: Int32Array
  segSourceKind: Uint8Array
  segSource: Int32Array
  segCurve: Uint8Array
  segParamStart: Int32Array
  params: Float64Array
  ms: number
}

/**
 * The stock HLR path, bound as the reference the helper is pinned against
 * (`hlrReal.test.ts`). The kernel never calls these in production; the helper
 * is the one API a projection uses.
 */
export interface OccHlrAlgo extends OccDisposable {
  // Add(shape, nbIso).
  Add_2(shape: OccShape, nbIso: number): void
  Projector_1(projector: OccDisposable): void
  Update(): void
  Hide_1(): void
}

/** `HLRAlgo_Projector`: the projector the stock reference path takes. */
export interface OccHlrProjector extends OccDisposable {
  Set(origin: OccPnt, toViewer: OccXYZ, xDir: OccXYZ): void
  Transformation(): OccDisposable
}

/** `HLRBRep_HLRToShape`: stock exact compounds, one per result class. */
export interface OccHlrToShape extends OccDisposable {
  VCompound_1(): OccShape
  HCompound_1(): OccShape
  Rg1LineVCompound_1(): OccShape
  Rg1LineHCompound_1(): OccShape
  OutLineVCompound_1(): OccShape
  OutLineHCompound_1(): OccShape
  RgNLineVCompound_1(): OccShape
  RgNLineHCompound_1(): OccShape
}

/** `HLRBRep_PolyAlgo`: the stock polygonal path. */
export interface OccHlrPolyAlgo extends OccDisposable {
  Load(shape: OccShape): void
  Projector_2(projector: OccDisposable): void
  Update(): void
  InitHide(): void
  MoreHide(): boolean
  NextHide(): void
}

/** `HLRBRep_PolyHLRToShape`: stock polygonal compounds. */
export interface OccHlrPolyToShape extends OccDisposable {
  Update(algo: OccDisposable): void
  Show(): void
  Hide(): void
  VCompound_1(): OccShape
  HCompound_1(): OccShape
}

/** `Handle_HLRBRep_Algo`: the smart pointer `HLRBRep_HLRToShape` takes. */
export interface OccHlrAlgoHandle extends OccDisposable {
  IsNull(): boolean
}

/** `Handle_HLRBRep_PolyAlgo`: the smart pointer the poly translator takes. */
export interface OccHlrPolyAlgoHandle extends OccDisposable {
  IsNull(): boolean
}

/**
 * The base slice [[OccModule]] extends: the builders, explorers and
 * triangulation access the whole construction surface shares. Splitting it
 * from the richer [[OccModule]] lets the live module override only what it
 * augments.
 */
export interface OccBaseModule {
  gp_Pnt_3: new (x: number, y: number, z: number) => OccPnt
  gp_Vec_4: new (x: number, y: number, z: number) => OccVec
  BRepBuilderAPI_MakePolygon_1: new () => OccPolygonBuilder
  BRepBuilderAPI_MakeFace_15: new (wire: OccShape, onlyPlane: boolean) => OccFaceBuilder
  BRepPrimAPI_MakePrism_1: new (
    profile: OccShape,
    direction: OccVec,
    copy: boolean,
    canonize: boolean,
  ) => OccPrismBuilder
  BRepMesh_IncrementalMesh_2: new (
    shape: OccShape,
    linearDeflection: number,
    isRelative: boolean,
    angularDeflection: number,
    parallel: boolean,
  ) => OccDisposable
  TopExp_Explorer_2: new (
    shape: OccShape,
    toFind: OccShapeEnumValue,
    toAvoid: OccShapeEnumValue,
  ) => OccExplorer
  TopAbs_ShapeEnum: {
    TopAbs_FACE: OccShapeEnumValue
    TopAbs_EDGE: OccShapeEnumValue
    TopAbs_SHAPE: OccShapeEnumValue
  }
  TopoDS: {
    Face_1(shape: OccShape): OccShape
  }
  TopLoc_Location_1: new () => OccDisposable
  BRep_Tool: {
    // purpose is a Poly_MeshPurpose bit set; 0 (Poly_MeshPurpose_NONE) is
    // OCCT's default and returns the active triangulation.
    Triangulation(face: OccShape, loc: OccDisposable, purpose: number): OccTriangulationHandleBasic
  }
  // The null progress range defaulted arguments take (defaultArgs.ts).
  Message_ProgressRange_1: new () => OccDisposable
}

export interface OccModule extends OccBaseModule {
  // Richer location + triangulation than the base slice (node-level access),
  // plus VERTEX exploration, edge/vertex casts, and the curve adaptor.
  TopLoc_Location_1: new () => OccLocation
  BRep_Tool: {
    Triangulation(face: OccShape, loc: OccLocation, purpose: number): OccTriangulationHandle
    /** The edge's polygon on the face's triangulation, or a null handle when
     *  the face is unmeshed or has no polygon for this edge. Overload _1 is
     *  (E, Handle(Poly_Triangulation), TopLoc_Location&) in this build. */
    PolygonOnTriangulation_1(
      edge: OccShape,
      triangulation: OccTriangulationHandle,
      loc: OccLocation,
    ): OccPolygonOnTriangulationHandle
    Pnt(vertex: OccShape): OccXYZ
    Degenerated(edge: OccShape): boolean
    /** IsClosed(edge, face): the edge is a seam of the face (it bounds the
     *  face on both sides). The 2-arg overload, pinned by probe and used by
     *  move-face to skip a curved face's own seam. */
    IsClosed_2(edge: OccShape, face: OccShape): boolean
    /** Surface(face): the face's own Geom_Surface as a smart-pointer handle,
     *  the same object the face's geometry is stored on. Used by move-face to
     *  build a widened patch on a freeform neighbour without rebuilding the
     *  surface. The handle must be tracked/deleted like any other proxy. */
    Surface_2(face: OccShape): OccDisposable
  }
  TopAbs_ShapeEnum: {
    TopAbs_FACE: OccShapeEnumValue
    TopAbs_EDGE: OccShapeEnumValue
    TopAbs_VERTEX: OccShapeEnumValue
    TopAbs_SOLID: OccShapeEnumValue
    TopAbs_SHELL: OccShapeEnumValue
    TopAbs_WIRE: OccShapeEnumValue
    TopAbs_COMPOUND: OccShapeEnumValue
    TopAbs_COMPSOLID: OccShapeEnumValue
    TopAbs_SHAPE: OccShapeEnumValue
  }
  TopoDS: {
    Face_1(shape: OccShape): OccShape
    Edge_1(shape: OccShape): OccShape
    Vertex_1(shape: OccShape): OccShape
    Solid_1(shape: OccShape): OccShape
    Shell_1(shape: OccShape): OccShape
    Wire_1(shape: OccShape): OccShape
    Compound_1(shape: OccShape): OccShape
    CompSolid_1(shape: OccShape): OccShape
  }
  // A default-constructed TopoDS_Solid, filled by BRep_Builder.MakeSolid + Add.
  TopoDS_Solid: new () => OccShape
  // A default-constructed TopoDS_Shell, filled by BRep_Builder.MakeShell + Add.
  // The direct move-face assembles its rebuilt faces into one shell this way:
  // BRepBuilderAPI_Sewing is not bound.
  TopoDS_Shell: new () => OccShape
  BRepAdaptor_Curve_2: new (edge: OccShape) => OccCurveAdaptor
  GeomAbs_CurveType: {
    GeomAbs_Line: OccEnumValue
    GeomAbs_Circle: OccEnumValue
    GeomAbs_Ellipse: OccEnumValue
    GeomAbs_BSplineCurve: OccEnumValue
  }

  // ─── shape construction ───
  // gp_Dir(x, y, z). OCCT 8 added the gp_Dir::D constructor (an enum nested in
  // gp_Dir, so not bound), which still counts in the numbering: `_5`.
  gp_Dir_5: new (x: number, y: number, z: number) => OccXYZ
  // gp_Lin(location, direction): the infinite line the shape intersector
  // casts. `_1` is the no-arg ctor; `_2` the gp_Ax1 form.
  gp_Lin_3: new (location: OccPnt, direction: OccXYZ) => OccDisposable
  IntCurvesFace_ShapeIntersector: new () => OccShapeIntersector
  // gp_Ax2(location, N): `_3` is the unbound gp_Dir::D form.
  gp_Ax2_4: new (origin: OccPnt, normal: OccXYZ) => OccAx2
  // gp_Pln(location, normal): a plane primitive. Bound in the build (probed
  // by moveFaceTweakSpikeReal) although the typed slice once omitted it; the
  // direct move-face builds a moved planar neighbour face with it.
  gp_Pln_2: new (frame: OccDisposable) => OccDisposable
  // gp_Ax2(location, N, Vx): the 3-arg form used to orient a circle.
  gp_Ax2_2: new (origin: OccPnt, normal: OccXYZ, xDir: OccXYZ) => OccDisposable
  gp_Circ_2: new (axis: OccDisposable, radius: number) => OccDisposable
  GC_MakeArcOfCircle_1: new (
    circle: OccDisposable,
    alpha1: number,
    alpha2: number,
    sense: boolean,
  ) => OccArcMaker
  // GC_MakeArcOfEllipse(elips, alpha1, alpha2, sense): a trimmed elliptical arc.
  GC_MakeArcOfEllipse_1: new (
    elips: OccDisposable,
    alpha1: number,
    alpha2: number,
    sense: boolean,
  ) => OccArcMaker
  Handle_Geom_Curve_2: new (curve: OccDisposable) => OccDisposable
  // TColgp_Array1OfPnt(lower, upper): 1-based point array (Bezier poles).
  TColgp_Array1OfPnt_2: new (lower: number, upper: number) => OccPntArray
  // Geom_BezierCurve(poles): a Bezier curve through the pole array.
  Geom_BezierCurve_1: new (poles: OccPntArray) => OccDisposable
  // TColStd arrays: knots (f64) and multiplicities (integer).
  TColStd_Array1OfReal_2: new (lower: number, upper: number) => OccRealArray
  TColStd_Array1OfInteger_2: new (lower: number, upper: number) => OccIntArray
  // Geom_BSplineCurve(poles, knots, multiplicities, degree): the fit-spline
  // writer hands OCC the C0 chain, then removes the interior knots to reach
  // the C2 form CadQuery builds.
  Geom_BSplineCurve_1: new (
    poles: OccPntArray,
    knots: OccRealArray,
    multiplicities: OccIntArray,
    degree: number,
    periodic: boolean,
  ) => OccBSplineCurve
  // gp_Elips(axis, majorRadius, minorRadius): an ellipse in the axis frame.
  gp_Elips_2: new (axis: OccDisposable, majorRadius: number, minorRadius: number) => OccDisposable
  // Geom_Ellipse(elips): the parametric ellipse curve.
  Geom_Ellipse_1: new (elips: OccDisposable) => OccDisposable
  BRepBuilderAPI_MakeEdge_3: new (p1: OccPnt, p2: OccPnt) => OccEdgeBuilder
  // MakeEdge(Vertex, Vertex): the 1-based declaration slot _2, the edge builder
  // the direct move-face uses once it has one canonical vertex per solid vertex.
  BRepBuilderAPI_MakeEdge_2: new (v1: OccShape, v2: OccShape) => OccEdgeBuilder
  BRepBuilderAPI_MakeVertex: new (point: OccPnt) => OccVertexBuilder
  BRepBuilderAPI_MakeEdge_8: new (circle: OccDisposable) => OccEdgeBuilder
  BRepBuilderAPI_MakeEdge_24: new (curve: OccDisposable) => OccEdgeBuilder
  BRepBuilderAPI_MakeWire_1: new () => OccWireBuilder
  // `_1` is the empty constructor OCCT 7.6 added.
  BRepPrimAPI_MakeBox_2: new (dx: number, dy: number, dz: number) => OccPrismBuilder
  // BRepPrimAPI_MakeBox(corner, dx, dy, dz): an axis-aligned box at a corner.
  BRepPrimAPI_MakeBox_3: new (corner: OccPnt, dx: number, dy: number, dz: number) => OccPrismBuilder
  BRepPrimAPI_MakeCylinder_3: new (axis: OccDisposable, radius: number, height: number) => OccCylinderBuilder
  // BRepPrimAPI_MakeCone(ax2, r1, r2, height): a cone/frustum (r1 at the axis
  // origin, r2 at the far end; r2 = 0 makes a full cone).
  BRepPrimAPI_MakeCone_3: new (
    axis: OccDisposable,
    r1: number,
    r2: number,
    height: number,
  ) => OccPrismBuilder
  ShapeFix_Face_2: new (face: OccShape) => OccShapeFixFace
  ShapeFix_Wire_1: new () => OccShapeFixWire

  // ─── bulk readers ───
  // Hand-written helpers of the oversolved-occt build (r3 on), not OCCT API:
  // one call returns what the per-node / per-triangle embind reads assemble.
  OversolvedMesh: {
    /** An already meshed face's triangulation as JS-owned copies, or null when
     *  the face has none. Nodes are world-space (the face location applied),
     *  triangles 0-based with the REVERSED winding flip done. */
    FaceTriangulation(face: OccShape): OccFaceTriangulation | null
  }
  OversolvedFaceFacts: {
    // Values per face row in `Read`'s table.
    Stride(): number
    /** Every face of the shape in explorer order: type, centroid, area,
     *  normal, frame and cylinder dv, NaN where a slot does not apply
     *  (occ/faceFacts.ts reads it). */
    Read(shape: OccShape): OccFaceFactTable
  }
  /**
   * The HLR helper (r5): exact or polygonal hidden-line removal over N shapes
   * in one frame, with a source for every output piece. `algo` 0 exact / 1
   * poly; `flags` bit 0 hidden, 1 smooth (Rg1), 2 sewn (RgN), 3 outline. The
   * frame is `gp_Ax2(origin, toViewer, xDir)`, so `toViewer` is `-dir`.
   * `occ/hlr.ts` is its only caller.
   */
  OversolvedHlr: {
    Project(
      shapes: OccListOfShape,
      origin: OccPnt,
      toViewer: OccXYZ,
      xDir: OccXYZ,
      algo: number,
      flags: number,
      chordTol: number,
      angularDeflection: number,
    ): OccHlrResult
  }

  // ─── HLR reference path (probed by hlrReal, never a projection caller) ───
  HLRBRep_Algo_1: new () => OccHlrAlgo
  HLRAlgo_Projector_2: new (frame: OccDisposable) => OccHlrProjector
  HLRBRep_HLRToShape: new (algo: OccHlrAlgoHandle) => OccHlrToShape
  HLRBRep_PolyAlgo_1: new () => OccHlrPolyAlgo
  HLRBRep_PolyHLRToShape: new () => OccHlrPolyToShape
  Handle_HLRBRep_Algo_2: new (algo: OccHlrAlgo) => OccHlrAlgoHandle
  Handle_HLRBRep_PolyAlgo_2: new (algo: OccHlrPolyAlgo) => OccHlrPolyAlgoHandle
  HLRBRep_TypeOfResultingEdge: {
    HLRBRep_Undefined: OccEnumValue
    HLRBRep_IsoLine: OccEnumValue
    HLRBRep_OutLine: OccEnumValue
    HLRBRep_Rg1Line: OccEnumValue
    HLRBRep_RgNLine: OccEnumValue
    HLRBRep_Sharp: OccEnumValue
  }

  // ─── geometry readers ───
  GProp_GProps_1: new () => OccGProps
  BRepGProp: {
    SurfaceProperties_1(
      shape: OccShape,
      props: OccGProps,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void
    // The adaptive surface read: it refines until the relative error estimate
    // is at most Eps and returns that estimate. Probe-only: occ/volume.ts
    // reads SurfaceProperties_1, because this eps rule is the inaccurate one
    // on a BSPLINE surface (gpropEpsReal pins the error on the lateral face).
    // The eps overloads are exactly these 4 parameters; the probe pins that
    // arity.
    SurfaceProperties_2(
      shape: OccShape,
      props: OccGProps,
      eps: number,
      skipShared: boolean,
    ): number
    // Volume of a (closed) shape; mirrors cadquery Solid.Volume.
    VolumeProperties_1(
      shape: OccShape,
      props: OccGProps,
      onlyClosed: boolean,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void
    // The adaptive volume read, the same Eps form as SurfaceProperties_2.
    // The eps overloads are exactly these 5 parameters; the probe pins that
    // arity.
    VolumeProperties_2(
      shape: OccShape,
      props: OccGProps,
      eps: number,
      onlyClosed: boolean,
      skipShared: boolean,
    ): number
    // The Gauss-Kronrod adaptive volume read. It carries the same relative
    // accuracy target as the eps overload but, unlike it, stays accurate on a
    // BSPLINE surface (the probe in gpropEpsReal pins both sides of that).
    // The signature is (S, VProps, Eps, OnlyClosed, IsUseSpan, CGFlag, IFlag,
    // SkipShared); embind marshals all eight.
    VolumePropertiesGK_1(
      shape: OccShape,
      props: OccGProps,
      eps: number,
      onlyClosed: boolean,
      isUseSpan: boolean,
      cgFlag: boolean,
      iFlag: boolean,
      skipShared: boolean,
    ): number
    // The length of a curve (an edge or a wire): `Mass()` on the props is the
    // answer. A spline edge has no closed form, which is why the readout asks
    // for it.
    LinearProperties(
      shape: OccShape,
      props: OccGProps,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void
  }
  BRepAdaptor_Surface_2: new (face: OccShape, restriction: boolean) => OccSurfaceAdaptor
  BRepLProp_SLProps_1: new (
    surface: OccSurfaceAdaptor,
    u: number,
    v: number,
    derivativeOrder: number,
    resolution: number,
  ) => OccSLProps
  GeomAbs_SurfaceType: {
    GeomAbs_Plane: OccEnumValue
    GeomAbs_Cylinder: OccEnumValue
    GeomAbs_Cone: OccEnumValue
    GeomAbs_Sphere: OccEnumValue
    GeomAbs_Torus: OccEnumValue
    GeomAbs_BezierSurface: OccEnumValue
    GeomAbs_BSplineSurface: OccEnumValue
    GeomAbs_SurfaceOfRevolution: OccEnumValue
    GeomAbs_SurfaceOfExtrusion: OccEnumValue
    GeomAbs_OffsetSurface: OccEnumValue
    GeomAbs_OtherSurface: OccEnumValue
  }
  TopAbs_Orientation: {
    TopAbs_REVERSED: OccEnumValue
  }

  // ─── bounding box ───
  // The embind suffix is `_1` (the plain `Bnd_Box` name is bound without a
  // constructor), and `Get_1` takes six out-params embind does not marshal,
  // so the per-corner accessors are the working read (OCCT 8 spells them
  // `GetXMin`, the older `GetXmin` is gone).
  Bnd_Box_1: new () => OccBndBox
  BRepBndLib: {
    // Enlarges by each sub-shape's tolerance and boxes a B-spline's control
    // net. Tight enough for the oracle's analytic surfaces, not what an
    // external tool reports.
    Add(shape: OccShape, box: OccDisposable, useTriangulation: boolean): void
    // The optimal box: no triangulation, no shape tolerance. It is exact over
    // the face's parameter rectangle; a trim can leave that rectangle larger
    // than the face itself, which `faceBounds.ts` corrects for the measure
    // record. `AddOptimal` is the 4-arg binding in this build (the wasm also
    // names AddOptimal_1/_2, which embind does not expose); pinned by
    // measureLocallyReal.test.ts.
    AddOptimal(
      shape: OccShape,
      box: OccDisposable,
      useTriangulation: boolean,
      useShapeTolerance: boolean,
    ): void
  }

  // ─── boolean ops + history + clean ───
  BRepAlgoAPI_Cut_1: new () => OccBooleanOp
  BRepAlgoAPI_Fuse_1: new () => OccBooleanOp
  BRepAlgoAPI_Common_1: new () => OccBooleanOp
  TopTools_ListOfShape_1: new () => OccListOfShape
  // ─── boundary-distance probe (booleans.shapesTouch) ───
  // BRepExtrema_DistShapeShape binds three ctors: `_1` is the empty one, `_2`
  // takes (shape1, shape2, flag, algo, progress), `_3` puts a deflection after
  // the shapes. Every argument is passed (embind has no defaults); the suffix
  // is pinned by bodyOpsTouchProbeReal.test.ts, which fails at solve time if it
  // is wrong.
  BRepExtrema_DistShapeShape_3: new (
    shape1: OccShape,
    shape2: OccShape,
    deflection: number,
    flag: OccEnumValue,
    algo: OccEnumValue,
    progress: OccDisposable,
  ) => OccExtrema
  Extrema_ExtFlag: {
    Extrema_ExtFlag_MIN: OccEnumValue
  }
  // Extrema_ExtAlgo_Grad is OCCT's default algorithm.
  Extrema_ExtAlgo: {
    Extrema_ExtAlgo_Grad: OccEnumValue
  }
  ShapeUpgrade_UnifySameDomain_2: new (
    shape: OccShape,
    unifyEdges: boolean,
    unifyFaces: boolean,
    concatBSplines: boolean,
  ) => OccUnify

  // ─── 3D offset / clearance (offsetShape.ts) ───
  // BRepOffsetAPI_MakeOffsetShape: one public constructor, so it is bound on
  // the class itself; PerformByJoin's offset-mode and join-type args come from
  // the two enums.
  BRepOffsetAPI_MakeOffsetShape: new () => OccOffsetShapeMaker
  BRepOffset_Mode: {
    BRepOffset_Skin: OccEnumValue
    BRepOffset_Pipe: OccEnumValue
    BRepOffset_RectoVerso: OccEnumValue
  }
  GeomAbs_JoinType: {
    GeomAbs_Arc: OccEnumValue
    GeomAbs_Tangent: OccEnumValue
    GeomAbs_Intersection: OccEnumValue
  }

  // ─── extrude taper (draftPrism.ts) ───
  // BRepOffsetAPI_MakeOffset(wire, join, openResult): the wire overload is _3
  // in this build (_2 takes a face, _1 is the empty ctor). It offsets the wire
  // in its own plane; a collapsed offset yields a wire with no edges.
  BRepOffsetAPI_MakeOffset_3: new (
    spine: OccShape,
    join: OccEnumValue,
    openResult: boolean,
  ) => OccOffsetMaker
  // BRepOffsetAPI_ThruSections(isSolid, ruled, pres3d): the solid loft the
  // taper fallback builds between the profile wire and its offset. AddWire
  // takes one argument here (no check flag).
  BRepOffsetAPI_ThruSections: new (
    isSolid: boolean,
    ruled: boolean,
    pres3d: number,
  ) => OccThruSectionsBuilder
  // LocOpe_DPrism(spine, height, angle): the 3-arg ctor is _2 in this build.
  // Height is the lateral edge length, so the axial height is height*cos(angle).
  LocOpe_DPrism_2: new (
    spine: OccShape,
    height: number,
    angle: number,
  ) => OccDPrismBuilder

  // ─── canonical surface recognition (canonicalSurfaces.ts) ───
  gp_Pnt_1: new () => OccXYZ
  gp_Vec_1: new () => OccXYZ
  // gp_Ax3(location, N, Vx): a cylinder frame; Vx fixes where the U=0 seam sits.
  gp_Ax3_3: new (origin: OccPnt, normal: OccXYZ, xDir: OccXYZ) => OccDisposable
  gp_Cylinder_2: new (frame: OccDisposable, radius: number) => OccDisposable
  // BRepBuilderAPI_MakeFace(gp_Cylinder, wire, inside): a face on an analytic cylinder.
  BRepBuilderAPI_MakeFace_17: new (
    cylinder: OccDisposable,
    wire: OccShape,
    inside: boolean,
  ) => OccFaceBuilder
  BRepTools_ReShape: new () => OccReShape
  BRepTools_History: new () => OccHistoryRecord
  ShapeFix_Shape_2: new (shape: OccShape) => OccShapeFixShape
  // BRepCheck_Analyzer(shape, geomControls, isParallel, isExact): one public
  // constructor, so suffix-free. OCCT's defaults are (true, false, false).
  BRepCheck_Analyzer: new (
    shape: OccShape,
    geomControls: boolean,
    isParallel: boolean,
    isExact: boolean,
  ) => OccShapeAnalyzer

  // ─── assembly export: gather disjoint bodies into one compound shape ───
  // STEP/STL export of a whole assembly writes a single TopoDS_Compound built
  // from every body's solid. Unlike a boolean fuse this never fails on disjoint
  // parts, so an assembly of separate solids exports cleanly. In this OCC build
  // both classes have plain (suffix-free) default constructors.
  BRep_Builder: new () => OccBRepBuilder
  TopoDS_Compound: new () => OccShape

  // ─── face-profile loop extraction (extrude/revolve from a face) ───
  BRepTools: {
    OuterWire(face: OccShape): OccShape
    // Drop every triangulation and polygon-on-triangulation stored on `shape`.
    Clean(shape: OccShape, force?: boolean): void
  }
  BRepTools_WireExplorer_3: new (wire: OccShape, face: OccShape) => OccWireExplorer
  BRepAdaptor_Curve2d_2: new (edge: OccShape, face: OccShape) => OccCurve2dAdaptor

  // ─── revolve leaf ───
  // gp_Ax1(location, direction): the axis a revolve sweeps around.
  gp_Ax1_2: new (origin: OccPnt, direction: OccXYZ) => OccDisposable
  // BRepPrimAPI_MakeRevol(profile, axis, angleRad, copy): the 4-arg form.
  BRepPrimAPI_MakeRevol_1: new (
    profile: OccShape,
    axis: OccDisposable,
    angle: number,
    copy: boolean,
  ) => OccPrismBuilder

  // ─── sweep leaf ───
  // BRepOffsetAPI_MakePipeShell(spineWire): no overload suffix in this build.
  BRepOffsetAPI_MakePipeShell: new (spine: OccShape) => OccPipeShellBuilder
  BRepBuilderAPI_TransitionMode: {
    BRepBuilderAPI_RightCorner: OccEnumValue
    BRepBuilderAPI_Transformed: OccEnumValue
    BRepBuilderAPI_RoundCorner: OccEnumValue
  }

  // ─── helix: an edge in a cylinder surface's parameter space ───
  // BRepBuilderAPI_MakeEdge(Handle(Geom2d_Curve), Handle(Geom_Surface), p1, p2):
  // the parametric-space overload (_31 by declaration order, pinned by the
  // probe). Geom2d_Line in (u, v) space where u is angle and v is axial, then
  // BuildCurves3d lifts it to a 3D BSpline edge on the cylinder.
  Geom_CylindricalSurface_1: new (frame: OccDisposable, radius: number) => OccDisposable
  Geom2d_Line_3: new (pnt: OccDisposable, dir: OccDisposable) => OccDisposable
  gp_Pnt2d_3: new (x: number, y: number) => OccPnt2d
  // `_2` is the unbound gp_Dir2d::D form, as with gp_Dir.
  gp_Dir2d_5: new (x: number, y: number) => OccDisposable
  Handle_Geom2d_Curve_2: new (curve: OccDisposable) => OccDisposable
  Handle_Geom_Surface_2: new (surface: OccDisposable) => OccDisposable
  BRepBuilderAPI_MakeEdge_31: new (
    curve: OccDisposable,
    surface: OccDisposable,
    p1: number,
    p2: number,
  ) => OccEdgeBuilder
  // BRepLib::BuildCurves3d(shape, tolerance, continuity, maxDegree, maxSegment):
  // approximates the parametrically-built edge into its 3D form. The 5-arg
  // overload is _1 in this build (the shape-only form is _2), pinned by
  // helixEdgeProbeReal.test.ts.
  BRepLib: {
    BuildCurves3d_1(
      shape: OccShape,
      tolerance: number,
      continuity: OccEnumValue,
      maxDegree: number,
      maxSegment: number,
    ): void
  }
  GeomAbs_Shape: {
    GeomAbs_C0: OccEnumValue
    GeomAbs_C1: OccEnumValue
    GeomAbs_C2: OccEnumValue
    GeomAbs_C3: OccEnumValue
    GeomAbs_CN: OccEnumValue
  }

  // ─── fillet / chamfer leaf ───
  // BRepFilletAPI_MakeFillet(shape, ChFi3d_Rational): the 2-arg form.
  BRepFilletAPI_MakeFillet: new (shape: OccShape, fshape: OccEnumValue) => OccEdgeModifierMaker
  // BRepFilletAPI_MakeChamfer(shape): the 1-arg form.
  BRepFilletAPI_MakeChamfer: new (shape: OccShape) => OccEdgeModifierMaker
  ChFi3d_FilletShape: {
    ChFi3d_Rational: OccEnumValue
  }

  // ─── shell leaf ───
  // BRepOffsetAPI_MakeThickSolid: the shell's open-face maker, one public
  // constructor bound on the class itself. It shares
  // BRepOffsetAPI_MakeOffsetShape (declared with the clearance block above) and
  // the two join enums.
  BRepOffsetAPI_MakeThickSolid: new () => OccThickSolidMaker

  // ─── move-face leaf ───
  // Split a slab by extended neighbour faces, then fuse/cut the cells under the
  // picked face. Bindings pinned by occ/__tests__/moveFaceReal.test.ts.
  BRepAlgoAPI_Splitter_1: new () => OccSplitter
  // BRepOffset_Analyse(shape, angleTol): edge convexity classification.
  BRepOffset_Analyse_2: new (shape: OccShape, angle: number) => OccOffsetAnalyse
  // What BRepOffset_Interval.Type_2() returns (BRepOffset_Type until OCCT 7.6).
  ChFiDS_TypeOfConcavity: {
    ChFiDS_Convex: OccEnumValue
    ChFiDS_Concave: OccEnumValue
    ChFiDS_Tangential: OccEnumValue
    ChFiDS_FreeBound: OccEnumValue
    ChFiDS_Other: OccEnumValue
  }
  // BRepClass_FaceClassifier(): empty ctor + Perform_2(face, pnt, tol, ...).
  BRepClass_FaceClassifier_1: new () => OccFaceClassifier
  // BRepClass3d_SolidClassifier(solid, pnt, tol): classify a point against a
  // solid; the cavity fold uses it to find which solid encloses a void.
  BRepClass3d_SolidClassifier_3: new (solid: OccShape, pnt: OccXYZ, tol: number) => OccDisposable & { State(): OccEnumValue }
  TopAbs_State: {
    TopAbs_IN: OccEnumValue
    TopAbs_OUT: OccEnumValue
    TopAbs_ON: OccEnumValue
    TopAbs_UNKNOWN: OccEnumValue
  }
  // BRepBuilderAPI_MakeFace on an analytic surface with a parameter window:
  // _9 plane, _10 cylinder, _11 cone. The v range is the surface's own (a
  // cylinder's is axial, a cone's is slant-length).
  BRepBuilderAPI_MakeFace_9: new (
    pln: OccDisposable,
    umin: number,
    umax: number,
    vmin: number,
    vmax: number,
  ) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_10: new (
    cyl: OccDisposable,
    umin: number,
    umax: number,
    vmin: number,
    vmax: number,
  ) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_11: new (
    cone: OccDisposable,
    umin: number,
    umax: number,
    vmin: number,
    vmax: number,
  ) => OccFaceBuilder
  // BRepBuilderAPI_MakeFace(Handle(Geom_Surface), u0, u1, v0, v1, tol): the
  // generic surface form, _14 by declaration order. It builds a face on the
  // surface object it is handed, so a widened window is the same underlying
  // geometry the neighbour's own face uses. Out-of-range parameters on a
  // B-spline surface evaluate as OCCT's end-span polynomial extension (which
  // this build's BRepCheck then rejects, so move-face's rung 2b takes over).
  // Pinned by occ/__tests__/moveFaceExtendReal.test.ts.
  BRepBuilderAPI_MakeFace_14: new (
    surface: OccDisposable,
    umin: number,
    umax: number,
    vmin: number,
    vmax: number,
    tol: number,
  ) => OccFaceBuilder
  // BRepBuilderAPI_MakeFace(surface, wire, inside): a face on the analytic
  // surface bounded by a wire that lies on it, one overload per surface kind:
  // _17 cylinder (declared with canonicalSurfaces above, the same binding),
  // _18 cone, _19 sphere, _20 torus. Move-face builds the classification
  // regions (the picked face's outer wire and its inner hole/boss loops) with
  // these; pinned by moveFaceCurvedReal.test.ts.
  BRepBuilderAPI_MakeFace_18: new (cone: OccDisposable, wire: OccShape, inside: boolean) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_19: new (sphere: OccDisposable, wire: OccShape, inside: boolean) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_20: new (torus: OccDisposable, wire: OccShape, inside: boolean) => OccFaceBuilder
  // The sphere and torus primitives move-face grows its curved slabs from:
  // BRepPrimAPI_MakeSphere(point, radius) and BRepPrimAPI_MakeTorus(ax2, R, r).
  // Pinned by moveFaceCurvedReal.test.ts.
  BRepPrimAPI_MakeSphere_5: new (centre: OccDisposable, radius: number) => OccPrismBuilder
  BRepPrimAPI_MakeTorus_5: new (
    axis: OccDisposable,
    major: number,
    minor: number,
  ) => OccPrismBuilder

  // ─── wrap (wrapSolid.ts) ───
  // The analytic primitives a wrap rebuilds its target in, in its own frame:
  // gp_Cone(ax3, semiAngle, refRadius), gp_Sphere(ax3, R), gp_Torus(ax3, R, r).
  // A natural-bounds face on each (MakeFace _4 cylinder, _5 cone, _6 sphere,
  // _7 torus) is only the carrier of its Geom surface, read by Surface_2.
  // MakeFace _21 is (Handle(Geom_Surface), wire, inside): the face a wrap
  // bounds on that surface to project its Hermite edges' p-curves. All pinned
  // by occ/__tests__/wrapSolidReal.test.ts.
  gp_Cone_2: new (frame: OccDisposable, semiAngle: number, radius: number) => OccDisposable
  gp_Sphere_2: new (frame: OccDisposable, radius: number) => OccDisposable
  gp_Torus_2: new (frame: OccDisposable, major: number, minor: number) => OccDisposable
  BRepBuilderAPI_MakeFace_4: new (cylinder: OccDisposable) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_5: new (cone: OccDisposable) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_6: new (sphere: OccDisposable) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_7: new (torus: OccDisposable) => OccFaceBuilder
  BRepBuilderAPI_MakeFace_21: new (surface: OccDisposable, wire: OccShape, inside: boolean) => OccFaceBuilder

  // ─── delete-face leaf ───
  // BRepAlgoAPI_Defeaturing: remove picked faces, extend the neighbour surfaces
  // and re-intersect. The plain (suffix-free) ctor is what the shipped build
  // binds, pinned by defeatureReal.test.ts. The delete-face adapter calls the
  // helper below; this stays for the probes that compare against upstream.
  BRepAlgoAPI_Defeaturing: new () => OccDefeaturingMaker
  // The same algorithm with a settable neighbour extension (helper, r6).
  OversolvedDefeaturing: new () => OccScaledDefeaturingMaker

  // ─── transform / mirror / array group ───
  gp_Trsf_1: new () => OccTrsf
  // BRepBuilderAPI_Transform(shape, trsf, copyGeom, copyMesh): apply a gp_Trsf
  // to a shape. copyMesh is OCCT's defaulted false.
  BRepBuilderAPI_Transform_2: new (
    shape: OccShape,
    trsf: OccTrsf,
    copy: boolean,
    copyMesh: boolean,
  ) => OccTransformBuilder
  /** BRepBuilderAPI_Copy(shape, copyGeom, copyMesh): independent deep copy of a
   *  shape (the defensive copy used to isolate checkpoint snapshots). */
  BRepBuilderAPI_Copy_2: new (shape: OccShape, copyGeom: boolean, copyMesh: boolean) => OccCopyBuilder

  // ─── import_step (STEP read + write) ───
  // Emscripten in-memory filesystem (write the STEP bytes here, then ReadFile).
  FS: {
    writeFile(path: string, data: Uint8Array | string): void
    unlink(path: string): void
    readFile(path: string, opts: { encoding: string }): string
    readFile(path: string): Uint8Array
  }
  STEPControl_Reader_1: new () => OccStepReader
  // The colour-aware import reader (oversolved-occt helper, not OCCT API).
  OversolvedStepCaf: new () => OccStepCafReader
  // STEPControl_Writer: serialise a shape to the emscripten FS.
  STEPControl_Writer_1: new () => OccStepWriter
  STEPControl_StepModelType: {
    STEPControl_AsIs: OccEnumValue
  }
  // StlAPI_Writer: serialise a shape to an STL file on the emscripten FS.
  StlAPI_Writer: new () => OccStlWriter
  IFSelect_ReturnStatus: {
    IFSelect_RetDone: OccEnumValue
  }

  // ─── optional bindings (probed, never assumed) ───
  // The pinned release does not bind either of these. Declaring them optional
  // keeps move-face's capability probe a typed lookup (`typeof oc.GeomLib?.X`)
  // instead of an erased double cast, and a release bump that binds one flips
  // the rung on without a code change.
  GeomLib?: OccOptionalNamespace
  BRepOffset_MakeOffset?: new (...args: never[]) => OccFaceOffsetMaker
}

/** A namespace of optional OCCT functions: a pinned release may not bind it,
 *  so every member is optional and a caller must probe with `typeof`. */
export interface OccOptionalNamespace {
  [member: string]: ((...args: never[]) => unknown) | undefined
}

/** BRepOffset_MakeOffset's per-face offset API (rung 4 of move-face). */
export interface OccFaceOffsetMaker {
  SetOffsetOnFace?: (...args: never[]) => void
  MakeOffset?: (...args: never[]) => void
}

/** A face shape exposes its orientation (FORWARD/REVERSED) via Orientation_1. */
export interface OccOrientedShape extends OccShape {
  Orientation_1(): OccEnumValue
}

/** A shape handle that can flip its orientation (TopoDS_Shape::Reversed). */
export interface OccOrientableShape extends OccShape {
  Reversed(): OccShape
}

/** BRepTools_ReShape: record shape substitutions, then rebuild the ancestors.
 *  Also covers ShapeBuild_ReShape (its subclass, the ShapeFix context). */
export interface OccReShape extends OccDisposable {
  Replace(oldShape: OccShape, newShape: OccShape): void
  Remove(shape: OccShape): void
  Apply(shape: OccShape, until: OccShapeEnumValue): OccShape
}

/** Handle_ShapeBuild_ReShape: get() borrows the fixer's substitution context. */
export interface OccReShapeHandle extends OccDisposable {
  get(): OccReShape | null
}

/** ShapeFix_Shape: the general healer (here: project missing face pcurves).
 *  `progress` is a Message_ProgressRange (a null indicator handle until OCCT 7.5). */
export interface OccShapeFixShape extends OccDisposable {
  Perform(progress: OccDisposable): boolean
  Shape(): OccShape
  Context(): OccReShapeHandle
}

/** BRepCheck_Analyzer: whole-shape validity gate. */
export interface OccShapeAnalyzer extends OccDisposable {
  IsValid_2(): boolean
}

/**
 * gp_Trsf: a rigid/scale transform. `Multiply(T)` composes in place (this = this
 * * T), mirroring Python's `combined.Multiply(...)`. SetMirror_3 mirrors across
 * the plane of a gp_Ax2.
 */
export interface OccTrsf extends OccDisposable {
  SetTranslation_1(vec: OccVec): void
  SetRotation_1(axis: OccDisposable, angle: number): void
  SetScale(center: OccPnt, factor: number): void
  SetMirror_3(ax2: OccDisposable): void
  Multiply(other: OccTrsf): void
  /** One entry of the 3x4 matrix: 1-based row 1..3 and column 1..4 (column 4
   *  is the translation). The imported-solid tie-break reads all twelve
   *  exact values. */
  Value(row: number, col: number): number
}

export interface OccTransformBuilder extends OccDisposable {
  Build(progress: OccDisposable): void
  IsDone(): boolean
  Shape(): OccShape
  Modified(s: OccShape): OccListOfShape
  /** The single transformed counterpart of `s`. `Modified()` returns a list
   *  whose `Extent()` this build does not bind, so this is the usable form. */
  ModifiedShape(s: OccShape): OccShape
  IsDeleted(s: OccShape): boolean
}

export interface OccCopyBuilder extends OccDisposable {
  Shape(): OccShape
}

/**
 * An OCC `Handle(...)` as embind hands it back: a smart-pointer wrapper whose
 * `.get()` reaches the object. Not to be confused with `handleTable`'s
 * `OccHandle`, which is our own integer shape slot.
 *
 * Measured (occ/primitivesReal.test.ts, wave 10 D2): `.get()` returns a FRESH
 * embind wrapper per call, so two results are never the same JS object. Each is
 * a borrowed view of a C++ object the handle owns: do not `.delete()` a result
 * (that frees the object out from under the handle, as `forEachTransferredFace`
 * in stepIo.ts notes); the per-call cost is only a small JS-side wrapper
 * registration.
 */
export interface OccTransientHandle<T> extends OccDisposable {
  get(): T
  IsNull(): boolean
}

/**
 * `OversolvedStepCaf.Colors`' result, one `0xRRGGBB` sRGB value or -1 (no
 * colour) per entry. `faceColor` is per face of the shape in explorer order and
 * already EFFECTIVE (the face's own colour, else the nearest owner's: shell,
 * solid, part label, referring instance, parent assembly); `solidColor` is per
 * solid in explorer order and only the solid's own colour.
 */
export interface OccStepCafColors {
  faceColor: Int32Array
  solidColor: Int32Array
}

/**
 * OversolvedStepCaf (oversolved-occt r3): STEPCAFControl_Reader transferring
 * into a private XCAF document, colour and name modes on. `OneShape`, `Model`
 * and `WS` come from the inner STEPControl_Reader after that transfer, so the
 * transfer-map walk reads it exactly as it reads a plain reader.
 */
export interface OccStepCafReader extends OccDisposable {
  ReadFile(path: string): OccEnumValue
  Transfer(): boolean
  OneShape(): OccShape
  WS(): OccTransientHandle<OccWorkSession>
  Model(): OccTransientHandle<OccInterfaceModel>
  // `shape` is `OneShape()` or a sub-shape of it; colours are sRGB.
  Colors(shape: OccShape): OccStepCafColors
  // Per solid in explorer order, the product name (empty when none).
  Names(shape: OccShape): string[]
}

/** STEPControl_Reader: read a STEP file from the emscripten FS into a shape. */
export interface OccStepReader extends OccDisposable {
  // `_1` on STEPControl_Reader; `_2` takes DESTEP_Parameters.
  ReadFile_1(path: string): OccEnumValue
  TransferRoots(progress: OccDisposable): number
  OneShape(): OccShape
  // The work session, the way through to the transfer reader.
  WS(): OccTransientHandle<OccWorkSession>
  // The parsed STEP model, which owns the entity -> `#N` labels.
  Model(): OccTransientHandle<OccInterfaceModel>
}

/** XSControl_WorkSession: only the transfer reader is used here. */
export interface OccWorkSession {
  TransferReader(): OccTransientHandle<OccTransferReader>
}

/**
 * XSControl_TransferReader: the file entity <-> result shape map built during
 * `TransferRoots`. It knows ONLY the shapes the transfer itself produced -- a
 * later `BRepBuilderAPI_Transform` copy is invisible to it.
 *
 * Its convenience `EntityFromShapeResult(shape, -1)` is deliberately NOT
 * declared here: it answers by scanning the whole transfer map, so calling it
 * per face is O(faces x map) and cost ~10 s on a 1200-face import. Walk
 * `TransientProcess()` once instead.
 */
export interface OccTransferReader {
  TransientProcess(): OccTransientHandle<OccTransientProcess>
}

/**
 * Transfer_TransientProcess: the transfer map itself, as parallel 1-based
 * arrays -- `Mapped(i)` is the source file entity, `MapItem(i)` the binder
 * holding what it produced.
 */
export interface OccTransientProcess {
  NbMapped(): number
  Mapped(index: number): OccTransientHandle<unknown>
  MapItem(index: number): OccTransientHandle<OccTransferBinder>
}

/**
 * One entry of the transfer map. embind hands back the most-derived registered
 * type, so a shape binder's `Result()` yields a `TopoDS_Shape` while other
 * binder kinds yield something else -- narrow on the RESULT, not on the binder.
 */
export interface OccTransferBinder extends OccDisposable {
  Result?: () => OccMaybeShape
}

/** Narrowing shim: only a shape carries `ShapeType`. */
export interface OccMaybeShape extends OccDisposable {
  ShapeType?: () => OccEnumValue
}

/** Interface_InterfaceModel: entity -> the `#N` id the file wrote it under. */
export interface OccInterfaceModel {
  IdentLabel(entity: OccTransientHandle<unknown>): number
}

/** STEPControl_Writer: serialise a shape to a STEP file on the emscripten FS. */
export interface OccStepWriter extends OccDisposable {
  // `_2` takes DESTEP_Parameters.
  Transfer_1(shape: OccShape, mode: OccEnumValue, compound: boolean, progress: OccDisposable): OccEnumValue
  Write(path: string): OccEnumValue
}

/** StlAPI_Writer: serialise a shape to an STL file on the emscripten FS. `_2`
 *  writes to a stream, which has no JS form. */
export interface OccStlWriter extends OccDisposable {
  Write_1(shape: OccShape, path: string, progress: OccDisposable): boolean
}
