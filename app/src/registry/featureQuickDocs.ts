// The one quick-doc text for every feature and editor: the edit card's
// hover tip and the /docs Features page both read it. Plain strings instead of
// markup so either surface can render the same content without a shared parser.

export type QuickDocCategory = 'part' | 'assembly' | 'drawing'

export interface FeatureQuickDoc {
  // The human kind name, read as "About <label>".
  label: string
  category: QuickDocCategory
  summary: string
  steps: readonly string[]
  notes?: readonly string[]
}

export const QUICK_DOCS: Record<string, FeatureQuickDoc> = {
  wrap: {
    label: 'wrap',
    category: 'part',
    summary: 'Wraps a sketch footprint around a cylinder, cone, sphere or torus, raised or sunk by the height.',
    steps: [
      'Sketch the footprint on a plane tangent to the target.',
      'Project a circular edge of the target as a point (its centre is on the axis) and dimension the footprint to it.',
      'Pick the profile, then the cylinder, cone, sphere or torus face.',
      'Set the height and choose Add, Cut or New.',
    ],
    notes: [
      'Wraps about the face\'s axis (a sphere: its centre); lengths hold at the footprint\'s centre.',
      'The height raises an add or sinks a cut.',
      'The chip accepts sketch areas only; a picked part face or edge cannot be a profile here.',
    ],
  },
  mirror: {
    label: 'mirror',
    category: 'part',
    summary: 'Mirrors a whole part or earlier features across a plane, keeping or merging the reflection.',
    steps: [
      'Choose Subject: Part mirrors a whole part, Feature mirrors earlier features.',
      'For Part, pick the part and the mirror plane; for Feature, pick one or more source features, the target part and the mirror plane.',
      'Leave Keep Original or Merge on to keep the source body or fuse the reflection.',
    ],
    notes: [
      'Reflected in feature-log order; a feature source keeps its own copy.',
      'A feature mirror reapplies each source\'s own add or cut reflected inside the target part.',
      'Source features are picked from the tree or from a face they made; chip order is presentation only.',
      'Keep Original and Merge apply to a part mirror only.',
    ],
  },
  linear_pattern: {
    label: 'linear pattern',
    category: 'part',
    summary: 'Repeats a part or earlier features in one or two directions.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Choose Direction type, pick the direction, then set Count and Pitch (or the directive length or manual step).',
      'Optionally enable Centered, Invert, a second direction or Skip.',
    ],
    notes: [
      'Repeated in feature-log order; the earliest source heads the seed slot.',
      'Count includes the source\'s own slot: 2 makes one copy, 1 keeps only the original.',
      'Direction + Distance uses Pitch; Directive length uses the picked straight edge, cylinder or cone length; Manual uses Step X/Y/Z.',
      'Centered generates the reverse side too, so Count 2 makes three instances.',
      'Skip takes integers such as 2, 5 or -1, or a grid cell like 2:-1; instance 0 is the source and cannot be skipped.',
    ],
  },
  circular_pattern: {
    label: 'circular pattern',
    category: 'part',
    summary: 'Repeats a part or earlier features around an axis.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Pick the axis (an edge, face or plane), set Count and Angle.',
      'Choose Equal spacing, Invert axis, Centered or Skip as needed.',
    ],
    notes: [
      'Equal spacing treats Angle as the full sweep; with it off, Angle is the step between neighbours.',
      'Centered places copies on both sides of the seed.',
      'Sources repeat in feature-log order and the earliest heads the seed slot.',
      'Skip takes signed instance indices such as 2, 5 or 2:-1; the seed cannot be skipped.',
    ],
  },
  curve_pattern: {
    label: 'curve pattern',
    category: 'part',
    summary: 'Repeats a part or earlier features along a curve path.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Pick the path curves, set Count and choose Equal spacing or Distance.',
      'Choose Orientation: Tangential to curve, Normal to (pick a plane, flat face or straight edge) or Fixed.',
    ],
    notes: [
      'Equal spacing splits the path length: the last instance lands on an open path\'s end, while a closed path splits by Count. Distance is the arc length between neighbours.',
      'Tangential to curve follows a rotation-minimizing frame, so sign-changing curvature does not flip the copies.',
      'Fixed translates the copies without turning them.',
      'A path has a start, not a middle, so there is no Centered option.',
      'Skip takes signed instance indices or column:row entries; the seed cannot be skipped.',
    ],
  },
  instance_pattern: {
    label: 'instance pattern',
    category: 'part',
    summary: 'Places copies of a part or earlier features at picked target points, turning each copy onto its target normal.',
    steps: [
      'Choose Subject: Part copies a whole part, Feature repeats earlier features.',
      'Pick the source part or source features and, for Feature, the target part.',
      'Pick Points: one or more body point sites through the checkerballs, sketch vertices, whole sketches (every non-construction point) or the origin.',
      'Choose Operation Add, Cut or New; Cut subtracts the copies from Target part.',
      'Pick a Reference point for the copies to measure from; leaving it empty uses the origin.',
      'Choose Orientation Normal or Fixed, optionally Flip normal, Delete original for a New operation, and fill Skip.',
    ],
    notes: [
      'Each copy is the source moved so the reference point lands on a target; an empty Reference is the origin `[0, 0, 0]` (`@builtin_origin` is a valid pick for it), and there is no centroid default.',
      'Points are body vertices, straight edges (midpoint), circular edges (centre), cylinder/cone faces (free-end axis point), flat faces with one outline point (circle centre or clean rectangle crossing), sketch vertices, whole sketch rows of point entities, or `@builtin_origin`; a plane, body or face without a point is refused.',
      'A Reference is a body point site, a sketch vertex or `@builtin_origin`; a whole sketch is refused with `pick one of its points`. Without a reference normal, a Feature subject takes the first source sketch plane normal, else the first target with a normal.',
      'Normal turns each copy onto its target\'s normal; Fixed translates only. Flip normal reverses the target normal.',
      'Cut needs Target part, which may be the source itself; the target keeps its body id and the source stays untouched.',
      'Cut copies are cutting tools only, never new bodies; a skipped-out cut is a no-op and a cut that consumes the target deletes it with a warning.',
      'Delete original removes the source part after the copies are built, only for a Part subject with New operation; Add and Cut ignore it.',
      'Pick points; the source goes on every one. Skip removes chosen copies with signed indices such as 2, 5 or -1, or a grid cell such as 2:-1.',
    ],
  },
  derive_part: {
    label: 'derive part',
    category: 'part',
    summary: 'Copies another workspace part\'s live solids into this part once at the origin as new bodies.',
    steps: [
      'Pick the source part with the Derive Part picker, or Relink the card to change its live source.',
      'Each derive makes one copy at this part\'s origin. Place further copies with Instance Pattern on points or a sketch.',
    ],
    notes: [
      'The source is a live workspace reference: editing it updates this derive on the next solve.',
      'Derive of a derive is allowed; a derive cycle is refused by name.',
      'Units convert from the source document into this part\'s unit.',
    ],
  },
  sheet_edge_flange: {
    label: 'edge flange',
    category: 'part',
    summary: 'Adds a flange along picked outline edges of a sheet-metal panel, or along straight sketch lines lying on them.',
    steps: [
      'Pick one or more outline edges of a panel, on either skin, or a straight sketch line lying on one.',
      'Set the length, angle, direction and radius.',
      'Optionally trim the Start offset and End offset from each picked edge.',
      'Choose how Length from measures the flange: Outer, Inner or Tangent.',
    ],
    notes: [
      'Pick outline edges of a panel, on either skin, or a straight sketch line on an outline edge. A bend line or a thickness edge is refused with the nearest outline edge offered.',
      'A sketch line gives a flange exactly its span; its names follow the sketch entity, so moving the line keeps them. An arc or spline is refused.',
      'The Start offset trims the end the panel outline reaches first walking counter-clockwise seen from the A skin (a sketch line trims from its own ends); the End offset trims the other end.',
      'Outer and inner use the virtual sharp up to 90 degrees; above 90 they measure to the outer or inner skin tangent. Tangent measures from the tangent at any angle.',
      'Up is A inner and Down is A outer.',
      'Radius left empty uses the deduced value.',
    ],
  },
  sheet_bend: {
    label: 'sheet bend',
    category: 'part',
    summary: 'Bends a sheet-metal panel along a straight sketch line that crosses it, without adding material.',
    steps: [
      'Pick a straight sketch line lying on a panel skin that crosses the panel from edge to edge.',
      'Set Angle, Direction (Up makes A the inner surface), Radius and Fixed side.',
      'Choose where the line sits in the bend zone: Start, Middle or End.',
    ],
    notes: [
      'The line is clipped to the panel outline and must cross it completely; an arc or spline is refused.',
      'Left and Right are seen from the A skin along the line as drawn; the fixed side stays put and the other side rotates.',
      'Line is Start, Middle or End places the bend zone from the line toward the moving side, straddling it, or from the fixed side to the line.',
      'Radius left empty uses Convert\'s default bend radius; the flat pattern is preserved.',
      'The bend zone may not cross a hole, form, rip or existing bend, and the panel must be long enough for the strip.',
    ],
  },
  extrude: {
    label: 'extrude',
    category: 'part',
    summary: 'Extrudes a sketch profile or flat face along a direction, adding, cutting or creating a new part.',
    steps: [
      'Pick one or more profiles from sketch areas or flat part faces.',
      'Choose Termination: Blind takes Distance, Up to stops at a picked plane, point or face, Up to next stops at the next face, Through all cuts through everything.',
      'Choose Operation: Add fuses into the merge target (or the first part it reaches), Cut removes from it (or every part it reaches), New makes a new part.',
      'Optionally add Taper or Twist on a one-sided blind extrude, or Offset and Emboss on an up-to termination.',
    ],
    notes: [
      'Emboss builds only the slab between the stop surface and its offset.',
      'Symmetric splits Distance both ways and hides Taper and Twist.',
      'Merge Target is shown for Add and Cut and may stay empty: an empty Add target fuses the first part reached, an empty Cut reaches every part.',
      'Up to takes a plane, point or face; Up to next and Through all need no target pick.',
    ],
  },
  revolve: {
    label: 'revolve',
    category: 'part',
    summary: 'Revolves a sketch profile about an axis by an angle, adding, cutting or creating a new part.',
    steps: [
      'Pick one or more profiles from sketch areas or flat part faces.',
      'Pick the Axis (a straight or circular edge, sketch line or circle/arc, cylinder face or plane) and set Angle.',
      'Choose Direction: Normal, Reverse or Symmetric.',
      'Choose Operation and, for Add or Cut, a Merge Target.',
    ],
    notes: [
      'An axis is required; there is no default world axis.',
      'A cylinder face turns about its own axis; a flat face gives a direction, not an axis.',
      'A plane is an axis too: its normal through its origin.',
      'Direction Reverse turns the sweep the other way.',
    ],
  },
  sweep: {
    label: 'sweep',
    category: 'part',
    summary: 'Sweeps a sketch profile along a path, optionally blending between multiple sections.',
    steps: [
      'Pick one or more Path curves.',
      'Pick one or more Profile sketch areas.',
      'Choose Corners Mitre or Round, Operation, and a Merge Target for Add or Cut.',
      'Enable Sections to use each outer loop as a section the path pierces.',
    ],
    notes: [
      'The profile must be a sketch area; part faces and edges are refused here.',
      'Path and Profile are picked one curve or area at a time.',
      'Sections blends between same-plane outer loops; without it a same-plane multi-profile sweep keeps its old body.',
    ],
  },
  fillet: {
    label: 'fillet',
    category: 'part',
    summary: 'Rounds the picked edges with a constant radius.',
    steps: [
      'Pick one or more named edges; a face pick expands to its edges.',
      'Set the Radius.',
    ],
    notes: [
      'A picked edge rounds its whole tangent chain.',
      'An edge without a named query is refused; pick the named edge or a face.',
      'Edges the kernel cannot blend stay listed and are marked on the feature.',
      'The radius must be positive.',
    ],
  },
  chamfer: {
    label: 'chamfer',
    category: 'part',
    summary: 'Bevels the picked edges with a distance, two distances or an angle and distance.',
    steps: [
      'Pick one or more named edges; a face pick expands to its edges.',
      'Choose Kind: Distance, Two distances or Angle + Distance.',
      'Set the Distance and the second distance or angle the kind asks for.',
      'Toggle Reverse to swap the measuring face on the asymmetric kinds.',
    ],
    notes: [
      'A plain Distance chamfer is symmetric, so Reverse stays hidden there.',
      'Reverse swaps which face measures Distance on Two distances and Angle + Distance.',
      'An edge without a named query is refused; pick the named edge or a face.',
    ],
  },
  shell: {
    label: 'shell',
    category: 'part',
    summary: 'Hollows a part to a thickness, optionally leaving picked faces open.',
    steps: [
      'Pick Open Faces to remove from the hollow shell, or leave the list empty and pick the Part instead.',
      'Set the Thickness and Direction Inward or Outward.',
      'Choose Corners Sharp or Round.',
    ],
    notes: [
      'A face pick names the part for a closed hollow, so the Part row appears only while Open Faces is empty.',
      'Thickness must be positive.',
      'Round corners fit arcs where the geometry allows them.',
    ],
  },
  move_face: {
    label: 'move face',
    category: 'part',
    summary: 'Moves analytic faces along their own normal, adding or removing material.',
    steps: [
      'Pick one or more faces (plane, cylinder, cone, sphere or torus).',
      'Set the signed Distance: positive adds material, negative removes it.',
    ],
    notes: [
      'Only analytic faces move; a freeform face is refused.',
      'Zero distance is a no-op.',
      'Adjacent faces rebuild to close the body; a face the kernel refuses is reported, not dropped.',
    ],
  },
  delete_face: {
    label: 'delete face',
    category: 'part',
    summary: 'Removes picked faces and heals the gap, like a defeature.',
    steps: [
      'Pick one or more faces to remove.',
      'Review the solve; faces it cannot heal are reported on the feature.',
    ],
    notes: [
      'Any face is accepted at the chip; the kernel refuses faces it cannot heal and lists them.',
      'Edges, vertices and whole parts are refused at the chip.',
      'Healing rebuilds the surrounding faces to close the gap.',
    ],
  },
  boolean: {
    label: 'boolean',
    category: 'part',
    summary: 'Combines parts with union, subtract or intersect; the target is kept and the tools are the other operands.',
    steps: [
      'Choose Operation: Union, Subtract or Intersect.',
      'Pick the Target part.',
      'Pick one or more Tools parts.',
      'For Subtract, optionally set Clearance and Keep tools.',
    ],
    notes: [
      'Subtract removes the tools from the target; Intersect keeps only their overlap.',
      'Clearance shrinks or grows the subtract cut, and Keep tools keeps the tool parts in the result.',
      'Target and Tools take whole parts, not faces.',
      'Tangent or non-manifold cases are refused with a status message naming the cause.',
    ],
  },
  hole: {
    label: 'hole',
    category: 'part',
    summary: 'Drills holes at picked sketch points, vertices or sketches with optional widening and a cosmetic thread.',
    steps: [
      'Pick Locations: sketch points, vertices or whole sketches, all on one sketch.',
      'Set Diameter, Depth mode and Depth, and choose the drill Direction.',
      'Choose Style: Simple, Counterbore or Countersink and set the mouth fields it shows.',
      'For a blind hole choose Bottom Flat or Drill point and set Point angle.',
      'Toggle Threaded, pick a Thread and set Thread depth or Full depth.',
    ],
    notes: [
      'All locations must lie on one sketch; that sketch sets the drill axis and plane.',
      'A circle curve pick is refused; pick its centre point or the sketch row instead.',
      'Threaded is cosmetic: it draws the thread but cuts no thread shape. Picking one sets Diameter to its tap drill.',
      'Mouth dia. and Cone angle apply to a counterbore or countersink; Step depth is the counterbore step.',
    ],
  },
  transform: {
    label: 'transform',
    category: 'part',
    summary: 'Moves, rotates and scales picked parts, creating new parts or replacing the source.',
    steps: [
      'Pick one or more Parts.',
      'Choose Operation: New adds a transformed copy, Replace rewrites the source part in place.',
      'Choose the translation kind: Manual enters X/Y/Z, Target picks a Reference point and a Target point, Direction + Distance picks a Direction and enters Distance, and Directive length takes the direction and length from its pick.',
      'Optionally set a rotation Angle about a picked Axis or the Euler X/Y/Z triple, and a scale Factor with an optional Origin.',
    ],
    notes: [
      'Target points use the checkerballs on body points and the origin, or sketch vertices; a whole sketch is refused, pick one of its points.',
      'In Direction + Distance the pick gives the direction and Distance the length; Directive length uses the pick\'s own length and ignores Distance. Invert flips the direction.',
      'Leave Origin empty to scale about the world origin.',
      'Use either the axis-angle Angle with a picked Axis or the Euler triple, never both.',
      'A face pick counts as an axis too: a cylinder face\'s axis or a flat face\'s normal.',
    ],
  },
  split: {
    label: 'split',
    category: 'part',
    summary: 'Splits picked parts with a plane, keeping one side or both.',
    steps: [
      'Pick one or more Parts.',
      'Pick the Split Plane (a plane or a flat face).',
      'Choose Keep: Above, Below or Both.',
    ],
    notes: [
      'Both replaces the part with two sibling parts.',
      'The split plane must be a plane or flat face; other picks are refused.',
      'A face pick counts as the plane when it is flat.',
    ],
  },
  delete_body: {
    label: 'delete part',
    category: 'part',
    summary: 'Deletes picked parts from the feature result.',
    steps: [
      'Pick one or more Parts.',
      'Review the solve; the remaining features rebuild without them.',
    ],
    notes: [
      'A feature ref means every part that feature made, split siblings included.',
      'A face pick is body-exact and resolves to its part.',
      'Deleting a part can make downstream features fail if they refer to it.',
    ],
  },
  variable: {
    label: 'expression',
    category: 'part',
    summary: 'Defines a named value or formula that later number fields can use in expressions.',
    steps: [
      'Add Expression and name it in the tree.',
      'Type an Expression over numbers and names defined above it.',
      'Optionally add a unit word for the tree display.',
    ],
    notes: [
      'An expression may be zero or negative; it adds no geometry.',
      'Later number fields read it by bare name; a forward reference is refused as defined below.',
      'Named sketch dimensions are expressions too: later features read the name set in the dimension value dialog, and a driven dimension publishes its measured value. The other dimensions of the same sketch can use the name too while the dimension drives.',
      'The tree shows the evaluated value beside the name, and the document keeps the expression.',
    ],
  },
  surface_mark: {
    label: 'surface mark',
    category: 'part',
    summary: 'Declares a cosmetic thread or knurl on picked cylinder faces, a shaft outside or a bore wall, changing no geometry.',
    steps: [
      'Choose Thread or Knurl at the top of the card, then pick one or more cylinder faces.',
      'For a thread pick a Size entry, or type a Diameter and Pitch in millimetres. Choose Own name for a thread the numbers do not name.',
      'For a knurl pick a Pattern, set a Pitch in millimetres, and add a Name only for anything else.',
      'Leave Full length on, or turn it off to set a Length from one end and Reverse to count from the other.',
    ],
    notes: [
      'The face decides internal or external: material inside the cylinder is a shaft, outside a bore.',
      'A thread accepts any positive nominal and pitch with pitch smaller than nominal; the diameter warning never changes the geometry.',
      'A knurl takes the face as its finished diameter; its text is DIN 82 RAA, RBL, RBR or RGE plus the pitch unless named.',
      'Marking a face that already has a mark replaces it; deleting the mark brings an earlier one back.',
    ],
  },
  helix: {
    label: 'helix',
    category: 'part',
    summary: 'Creates a helix about a cylinder, circular edge, circle, line or plane.',
    steps: [
      'Pick the Reference: a cylinder face, circular edge, circle, line or plane.',
      'Choose Radius From reference or Enter, then choose how to define it: Pitch + Turns, Pitch + Height, Turns + Height, Angle + Turns or Angle + Height.',
      'Set the shown values, plus Start angle, Offset, Hand and Direction.',
    ],
    notes: [
      'A helix sits on a cylinder face, circular edge, circle, line or plane; flat, cone, sphere and torus faces and ellipses are refused.',
      'From reference measures the height from the picked reference face instead of the profile start.',
      'Right and Left set the winding; Direction flips the axis.',
      'When the reference is a cylinder face, From reference is offered alongside the height fields.',
    ],
  },
  sheet_metal_start: {
    label: 'convert to sheet metal',
    category: 'part',
    summary: 'Converts a fixed-face part into a tracked sheet-metal model with thickness, bend radius and K-factor.',
    steps: [
      'Pick the Fixed face that stays fixed.',
      'Leave Thickness, K-factor or Bend radius empty to use the deduced values, or type overrides.',
      'Choose View Folded or Flat.',
      'Add Rips to open closed loops the recognizer cannot unfold.',
    ],
    notes: [
      'Thickness and bend radius show the last solve\'s deduced values beside the empty box; entering a value overrides them.',
      'K-factor is the neutral-axis ratio between 0 and 1; it defaults to 0.5 and every bend in the sheet uses it.',
      'Rips opens closed loops that Convert cannot unfold; suggested rip targets appear after a closed-loop refusal.',
      'Flat view shows the unfolded blank.',
    ],
  },
  sheet_metal_end: {
    label: 'end sheet metal',
    category: 'part',
    summary: 'Leaves sheet-metal mode and keeps a plain B-rep, either bent or flat.',
    steps: [
      'Optionally name the Sheet start feature; leave it blank when one tracked sheet exists.',
      'Choose Result: Bent keeps the folded body; Flat installs the flat body.',
    ],
    notes: [
      'After End the part has no sheet state: no bend table, flat view or sheet tools.',
      'Bent keeps the folded B-rep; Flat makes the flat pattern the part itself.',
      'Leave Sheet start blank when only one tracked sheet exists; an ambiguous part needs the start named.',
    ],
  },
  sketch: {
    label: 'sketch',
    category: 'part',
    summary: 'A 2D profile drawn on a plane or flat face; 3D features use it as their footprint.',
    steps: [
      'Pick the sketch plane: a datum plane or a flat face.',
      'Edit the sketch to draw geometry and constraints in 2D.',
      'Leave the sketch edit before adding a 3D feature that uses it.',
    ],
    notes: [
      'A sketch should be fully constrained; an underconstrained sketch is a build warning, never a failed export.',
      'Name a dimension in its value dialog to use its value by that name in later features, and in the other dimensions of the sketch while it drives; a driven dimension publishes its measured value to later features.',
      'Suppressed or hidden sketches are not drawn and do not pick.',
      'Sketch edits commit per entity or constraint, unlike a feature card that commits on OK.',
    ],
  },
  plane: {
    label: 'plane',
    category: 'part',
    summary: 'A datum plane placed from another plane, points, a line, a face or an origin and rotation.',
    steps: [
      'Choose Type: Offset from plane, Mid plane, Plane through point, Three-point plane, Rotate on line, Line and point, On face, or Origin and rotation.',
      'Pick the reference plane, line, face, points or origin the Type asks for.',
      'Set Offset, Angle or Rotation where the Type shows them.',
    ],
    notes: [
      'Offset is a signed distance along the reference plane\'s normal; Mid plane sits halfway between two planes.',
      'Three-point plane fits a plane through P1, P2 and P3; Line and point rotates a line through a point.',
      'Origin and rotation takes an X, Y or Z axis letter and an Angle; a vector axis authored through drive shows as vector and is left untouched.',
      'A built-in plane has no editor; only authored planes open this card.',
    ],
  },
  fixed: {
    label: 'Fixed',
    category: 'assembly',
    summary: 'Locks B to A at the picked references, fixing all relative translation and rotation.',
    steps: [
      'Pick Reference A and Reference B, each a face, edge, vertex or frame anchor.',
      'Set the Offset vector in A\'s local frame.',
      'Optionally set Angle and Flip.',
    ],
    notes: [
      'Offset is a 3D vector in A\'s local frame; a legacy scalar box is distance along A\'s axis, and clearing it switches to the X/Y/Z boxes.',
      'Angle sets the absolute roll in degrees; leave it empty for a free roll.',
      'Flip is a half turn about the line drawn through Reference B, not a mirror; adding 90 degrees to Angle turns that line a quarter turn relative to A.',
    ],
  },
  sliding: {
    label: 'Sliding',
    category: 'assembly',
    summary: 'Lets B slide along A\'s axis with one free translation.',
    steps: [
      'Pick Reference A and Reference B.',
      'Optionally set Flip, an absolute roll Angle, and Min and Max distance bounds.',
    ],
    notes: [
      'Sliding does not read Offset; use the Min and Max distance bounds to limit travel.',
      'Leave a bound empty for an open end; Min must not exceed Max.',
      'Bounds are distances along A\'s axis in document units.',
      'Flip is a half turn about the line drawn through Reference B, not a mirror; adding 90 degrees to Angle turns that line a quarter turn relative to A.',
    ],
  },
  rotating: {
    label: 'Rotating',
    category: 'assembly',
    summary: 'A hinge that rotates B about A\'s axis.',
    steps: [
      'Pick Reference A and Reference B.',
      'Set the signed Offset along A\'s axis.',
      'Optionally set an Angle lock, Flip, and Min and Max angle bounds.',
    ],
    notes: [
      'Offset is a signed distance along A\'s axis.',
      'Leave Angle empty for a free hinge, or set it to lock the roll at that angle.',
      'Bounds are signed degrees in (-180, 180] about the canonical roll zero; leave a bound empty for an open end.',
      'With Angle set, Flip is a half turn about the line drawn through Reference B, not a mirror; adding 90 degrees to Angle turns that line a quarter turn relative to A.',
    ],
  },
  sliding_rotating: {
    label: 'Sliding + Rotating',
    category: 'assembly',
    summary: 'A cylindrical joint that lets B slide and rotate about A\'s axis.',
    steps: [
      'Pick Reference A and Reference B.',
      'Use Flip when the axes point opposite ways.',
    ],
    notes: [
      'It has two degrees of freedom and no offset, angle or limit boxes.',
      'Flip swaps which side of A\'s axis B sits on.',
    ],
  },
  spherical: {
    label: 'Spherical',
    category: 'assembly',
    summary: 'A ball joint that holds a point of B on a point of A while leaving rotation free.',
    steps: [
      'Pick point-like references such as vertices, the origin or frame anchors on both sides.',
    ],
    notes: [
      'It has no parameters; it removes three translation degrees of freedom.',
      'Pick a vertex or frame origin rather than a face or edge, which carry no single point.',
    ],
  },
  parallel: {
    label: 'Parallel',
    category: 'assembly',
    summary: 'Makes B\'s axis parallel to A\'s axis.',
    steps: [
      'Pick Reference A and Reference B.',
      'Toggle Flip when the axes point opposite ways.',
    ],
    notes: [
      'It constrains direction only; use Parallel at distance for a separation.',
      'Flip swaps which side of A\'s axis B sits on.',
    ],
  },
  parallel_plane_distance: {
    label: 'Parallel at distance',
    category: 'assembly',
    summary: 'Keeps B parallel to A at a measured offset distance.',
    steps: [
      'Pick plane or face references A and B.',
      'Set the signed Offset along A\'s normal.',
      'Toggle Flip if the separation needs the other side.',
    ],
    notes: [
      'Offset is a single signed distance along A\'s normal; positive moves B along A\'s axis from A.',
      'A vector authored on this kind uses only the component along A\'s axis; clearing the scalar switches to the X/Y/Z boxes.',
      'Flip swaps which side of A\'s axis B sits on.',
    ],
  },
  tangential: {
    label: 'Tangential',
    category: 'assembly',
    summary: 'Brings B into tangency with A with an optional clearance offset and radius fallback.',
    steps: [
      'Pick Reference A and Reference B.',
      'Set Offset for added clearance and Radius when an anchor carries none.',
    ],
    notes: [
      'Offset is a single signed clearance along A\'s axis; positive widens the gap between the surfaces.',
      'A vector authored on this kind uses only the component along A\'s axis.',
      'Radius is the mate-side fallback when an anchor has no radius; point and sphere anchor pairs use a point-only contact.',
    ],
  },
  copy_rotation: {
    label: 'Copy rotation',
    category: 'assembly',
    summary: 'Copies A\'s rotation onto B, scaled by a ratio.',
    steps: [
      'Pick Reference A and Reference B.',
      'Set Ratio to scale the copied rotation; leave it empty for the unscaled copy.',
    ],
    notes: [
      'Ratio is a true ratio with no unit.',
      'The axes of the two references set the rotation frame.',
    ],
  },
  part_instance: {
    label: 'Part instance',
    category: 'assembly',
    summary: 'Places a part document in the assembly with fixed, position and rotation settings.',
    steps: [
      'Use Part, or Replace part in the right-click menu, to pick another document; a missing one is marked.',
      'Toggle Fixed to stop the triad gizmo from moving the part.',
      'Edit Position X/Y/Z and Rotation X/Y/Z; rotation is extrinsic XYZ degrees.',
    ],
    notes: [
      'Position and Rotation edit the posed transform on screen, not just the placement seed.',
      'A fixed instance refuses the triad gizmo, so these rotation boxes are its orientation control.',
      'An instance name comes from its part document; the card has no label to rename.',
    ],
  },
  sheet: {
    label: 'Sheet',
    category: 'drawing',
    summary: 'A drawing sheet with a size, orientation, scale and title block.',
    steps: [
      'Choose the sheet Size or Custom and enter its Width and Height.',
      'Choose Orientation Landscape or Portrait and set Scale.',
      'Fill the title block fields: title, subtitle, material, general tolerances, surface finish, drawing number, revision, and who drew, checked and approved it.',
    ],
    notes: [
      'Custom sheet sizes are in millimetres.',
      'Sheet scale is the default for views that use sheet scale; each view can override it.',
      'The sheet owns its views and notes; changing it moves their paper.',
    ],
  },
  base_view: {
    label: 'Base view',
    category: 'drawing',
    summary: 'A projected drawing view of a part or assembly placed on a sheet.',
    steps: [
      'Pick the source Part document with the Part chip.',
      'Choose a named Orientation or Custom and enter Direction and Up vectors.',
      'Set Scale and configure Hidden lines, Tangent edges and Algorithm.',
      'Drag the label on the sheet to move it; it then keeps its place beside the view.',
    ],
    notes: [
      'The label always shows the name and scale of the view; rename the view to change it.',
      'Custom orientation takes direction and up vectors; named views use standard projections.',
      'Hidden lines show or hide occluded edges and are off unless enabled; Tangent edges chooses Hidden, Thin or Visible.',
      'Exact HLR follows analytic curves; Polygonal is faster.',
      'No part or assembly notice means the workspace has nothing to view yet.',
    ],
  },
  projected_view: {
    label: 'Projected view',
    category: 'drawing',
    summary: 'A view projected from a base view on an axis side or a diagonal quadrant.',
    steps: [
      'Start Projected view and click any view; the new view projects from its base view.',
      'Move the pointer to the side (or diagonal quadrant) to project on and click to place it.',
      'Edit Hidden lines and Tangent edges in the card.',
    ],
    notes: [
      'With one view selected the click is skipped and placement starts from that view\'s base view.',
      'The parent is always a base view; a projected view is never projected from another view.',
      'Hidden lines are off by default and follow the base view until changed here.',
      'The parent and From side are fixed at creation; re-create the view to change them.',
      'The projected view follows its parent when the parent moves.',
      'A side view drags along its line from the parent; a diagonal (isometric) view drags anywhere and keeps the corner it looks from.',
    ],
  },
  section_view: {
    label: 'Section view',
    category: 'drawing',
    summary: 'A cut view of a parent view along a section line.',
    steps: [
      'Start Section View (S) and click where to cut in a base or projected view.',
      'Move to where the section goes and click: beside the view cuts it vertically, above or below it horizontally.',
      'Set the Direction, a Label, Hidden lines and the parts that are Not cut.',
    ],
    notes: [
      'The cut line snaps to a centre, an axis or the end or middle of an edge and then follows it; hold Alt to place it freely.',
      'Drag the cut line by its stroke or arrows to move the cut; drag a label at its end or the title above the section to move the text alone.',
      'The second end, the lower one of a vertical line or the right one of a horizontal line, reads A\', and the title A-A\'.',
      'Direction is the way the arrows point; changing it moves the section to the other side.',
      'Not cut lists parts drawn whole, such as bolts and shafts: click the field, then an edge of the part in the section or its parent.',
      'Drag an end of the selected section line inward to stop the section there; double-click the end to make that side complete again.',
      'Drag the section out of line to place it anywhere on the sheet, or back near its line to snap in.',
      'Label tags the section view; leave it empty for the default.',
      'Hidden lines is off unless enabled.',
    ],
  },
  local_cut: {
    label: 'Local cut',
    category: 'drawing',
    summary: 'An area of a view cut open to show what is inside; the rest of the view stays as it is.',
    steps: [
      'Start Local Cut (L) and click the corners of the area in a base or projected view; three or more.',
      'Click the first corner again or press Enter to close the border.',
      'Type the Depth in the card: how far behind the front of the part the cut goes.',
    ],
    notes: [
      'The border is made of straight lines between the corners, drawn thin where it crosses material and with no label.',
      'Click the border on the sheet to select the cut, Ctrl-click to add it or double-click to open its card; a cut with no visible break line shows its border dashed and dim on screen only.',
      'Closing the border makes the cut at once, half way through the part, and opens its card with Depth ready to type over.',
      'Drag a corner to move it, or a line to add a corner. Drop a corner on its neighbour to remove it.',
      'Escape backs out one corner at a time while drawing the border.',
      'Not cut lists parts drawn whole, such as bolts and shafts: click the field, then an edge of the part in the view.',
    ],
  },
  detail_view: {
    label: 'Detail view',
    category: 'drawing',
    summary: 'A magnified view of a circular region of a parent view.',
    steps: [
      'Start Detail View (Z) and click the middle of the spot in a base, projected or section view.',
      'Move out and click to set the size of the circle, then click where the enlarged picture goes.',
      'Set the Scale, a Label and the Radius of the circle.',
    ],
    notes: [
      'Another sheet can be opened before the last click; the detail then goes there.',
      'Scale is the detail\'s own and does not follow the sheet. Dimensions in the detail keep the true size.',
      'On the parent, drag the circle\'s line to resize it. To move it, select the detail and drag the middle of its circle.',
      'Radius is a size on the part, so the circle keeps its spot when the parent\'s scale changes.',
      'Label tags the detail; leave it empty for the default.',
      'Drag the label beside the circle, or the title above the detail, to move the text alone. Each then follows its circle or its detail.',
    ],
  },
  note: {
    label: 'Note',
    category: 'drawing',
    summary: 'A text with a leader line that points at a spot on the drawing.',
    steps: [
      'Click where the note points, then click where its text goes.',
      'Type the Text.',
    ],
    notes: [
      'Drag the text to move it, or drag the tip to point the note elsewhere.',
      'A tip on an edge or face follows it when the part changes; hold Alt while dragging for a free tip.',
      'The leader ends in an arrow on a line and in a dot anywhere else; Leader picks an arrow, a dot or nothing instead.',
      'A tip whose target is gone draws no line; select the note, then drag the tip from where it was onto something else.',
    ],
  },
  text: {
    label: 'Text',
    category: 'drawing',
    summary: 'A plain text placed on a sheet or a view, without a leader.',
    steps: [
      'Click where the text goes.',
      'Type the Text.',
    ],
    notes: [
      'A text placed inside a view moves with that view.',
      'Drag the text to move it.',
    ],
  },
  dimension: {
    label: 'Dimension',
    category: 'drawing',
    summary: 'A measured drawing dimension bound to one or two anchors in a view.',
    steps: [
      'Create a dimension by picking one or two anchors in a view and placing its text.',
      'Optionally enter Text to override the measured value, and set Decimals.',
    ],
    notes: [
      'A dimension stays in one view; both anchors must belong to it.',
      'A full circle defaults to diameter and an arc to radius.',
      'Click a thread\'s three-quarter arc or one of its outer lines to print the thread, such as M6x1, or a knurl patch to print its DIN 82 name. The thread end line to the entry edge gives the tapped depth.',
      'Text overrides the measured value when set, and <> in it stands for that value; Decimals sets how many decimals print, and empty means automatic, shown as auto.',
      'A dimension that lost its reference stays drawn in red with its last value; drag its lost side to a new place, or delete it.',
      'Dimension rename and per-dimension hide stay on MCP only.',
    ],
  },
  centre_mark: {
    label: 'Centre mark',
    category: 'drawing',
    summary: 'A centre cross or centre line attached to a view element.',
    steps: [
      'Create a centre mark with the Centre mark tool on a face-on circle (cross) or side-on cylinder edge (line).',
    ],
    notes: [
      'The anchor role chooses a centre mark or a centre line.',
      'Kind and View are read-only; the mark is stored under its view.',
      'A mark that lost its target stays drawn in red where it last was; delete it and insert a new one.',
    ],
  },
}

export function quickDocFor(kind: string): FeatureQuickDoc | undefined {
  return Object.prototype.hasOwnProperty.call(QUICK_DOCS, kind) ? QUICK_DOCS[kind] : undefined
}

export const QUICK_DOC_GROUPS: readonly { id: QuickDocCategory; label: string }[] = [
  { id: 'part', label: 'Part features' },
  { id: 'assembly', label: 'Assembly' },
  { id: 'drawing', label: 'Drawing' },
]
