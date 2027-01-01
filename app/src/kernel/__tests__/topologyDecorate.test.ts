import { describe, it, expect } from "vitest"
import { decorateTopology, solveTopology, stampAreaBuildability } from "../topologyDecorate"
import { makeAncestryQuery } from "../query"
import { CENTROID_ARC_SAMPLES, loopCentroid, loopInteriorPoint, pointInLoop } from "../profileLoops"
import topologyFixture from "../occ/__fixtures__/topology.json"

type Edge = Record<string, unknown>

function line(id: string, start: number[], end: number[]): Edge {
  return { kind: "line", id, start, end }
}

// A unit square traced CCW out of four line edges, centroid at (cx, cy).
// `divId` labels the bottom edge so two stacked squares can share the same
// dividing line id, which is what drives the line-division classifier.
function squareBoundary(
  x0: number,
  y0: number,
  w: number,
  h: number,
  divId: string,
  divIdx: number,
  prefix: string,
): Record<string, unknown>[] {
  const corners = [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + h],
    [x0, y0 + h],
  ]
  return corners.map((c, i) => {
    const next = corners[(i + 1) % corners.length]
    return {
      kind: "line",
      id: i === divIdx ? divId : `${prefix}_${i}`,
      start: c,
      end: next,
    }
  })
}

/** A collinear loop: its probe finds no interior point. */
function degenerateBoundary(prefix: string): Edge[] {
  return [
    line(`${prefix}_0`, [0, 0], [1, 0]),
    line(`${prefix}_1`, [1, 0], [2, 0]),
    line(`${prefix}_2`, [2, 0], [0, 0]),
  ]
}

/** Wire-complete arc edge: the probe samples the loop, so every field is present. */
function arcEdge(
  id: string,
  center: number[],
  radius: number,
  startDeg: number,
  endDeg: number,
  ccw: boolean,
  start: number[],
  end: number[],
): Edge {
  return {
    kind: "arc",
    id,
    center,
    radius,
    angle_start_deg: startDeg,
    angle_end_deg: endDeg,
    ccw,
    start,
    end,
  }
}

describe("decorateTopology", () => {
  // Edges gain an ancestry query, drop the `edge_type` hint, and keep geometry.
  it("decorates edges and strips the edge_type hint", () => {
    const structural = {
      intersection_points: {},
      vertices: {},
      edges: [
        { edge_type: "straightedge", entity_id: "e1", edge_index: 0, length: 5 },
        { edge_type: "edge", entity_id: "e2", edge_index: 1, length: 7 },
      ],
      surfaces: [],
    }
    const out = decorateTopology(structural, "F1")
    expect(out.edges).toHaveLength(2)
    for (const e of out.edges) {
      expect(typeof e.query).toBe("string")
      expect(e.query as string).not.toBe("")
      expect(e).not.toHaveProperty("edge_type")  // decoration hint is stripped
    }
    expect(out.edges[0].length).toBe(5)  // non-hint fields pass through
    expect(out.edges[1].length).toBe(7)
  })

  // Surfaces gain a `flatface` query and drop the `face_entity_ids` hint.
  it("decorates surfaces and strips the face_entity_ids hint", () => {
    const structural = {
      intersection_points: {},
      vertices: {},
      edges: [],
      surfaces: [
        { face_entity_ids: ["a"], boundary: [], normal: [0, 0, 1] },
      ],
    }
    const out = decorateTopology(structural, "F1")
    expect(out.surfaces).toHaveLength(1)
    const s = out.surfaces[0]
    expect(typeof s.query).toBe("string")
    expect(s).not.toHaveProperty("face_entity_ids")  // hint is stripped
    expect(s.normal).toEqual([0, 0, 1])  // other fields pass through
  })

  // intersection_points and vertices are carried over verbatim.
  it("passes through intersection_points and vertices", () => {
    const structural = {
      intersection_points: { i0: { x: 1, y: 2 } },
      vertices: { v0: { x: 3, y: 4 } },
      edges: [],
      surfaces: [],
    }
    const out = decorateTopology(structural, "F1")
    expect(out.intersection_points).toEqual({ i0: { x: 1, y: 2 } })
    expect(out.vertices).toEqual({ v0: { x: 3, y: 4 } })
  })

  /** Two surfaces that share a source entity (same face_entity_ids) form a
   *  line-division group: each gains side classifiers, with opposite signs on
   *  the shared dividing edge. A surface alone in its group gets none. */
  it("attaches opposite-side classifiers to a shared dividing line", () => {
    const structural = {
      intersection_points: {},
      vertices: {},
      edges: [],
      surfaces: [
        // upper square: its bottom edge (idx 0) is the y=0 dividing line "L"
        { face_entity_ids: ["L"], boundary: squareBoundary(0, 0, 4, 2, "L", 0, "up") },
        // lower square: its top edge (idx 2) is the same y=0 dividing line "L"
        { face_entity_ids: ["L"], boundary: squareBoundary(0, -2, 4, 2, "L", 2, "lo") },
        // lone surface, different source entity, no group partner
        { face_entity_ids: ["Z"], boundary: squareBoundary(10, 0, 1, 1, "Z", 0, "alone") },
      ],
    }
    const out = decorateTopology(structural, "F1")
    const upper = out.surfaces[0].classifiers as string[]
    const lower = out.surfaces[1].classifiers as string[]
    const alone = out.surfaces[2]

    expect(upper).toContain("cls_ld_L_p")
    expect(lower).toContain("cls_ld_L_n")
    // the dividing line resolves to opposite sides for the two surfaces
    expect(upper).not.toContain("cls_ld_L_n")
    expect(lower).not.toContain("cls_ld_L_p")
    // every side token matches the centroid read: the probe returns the centroid
    // whenever it verifies, so convex loops are bit-identical to the old rule
    expect(upper).toEqual([
      "cls_ld_L_p",
      "cls_ld_up_1_p",
      "cls_ld_up_2_n",
      "cls_ld_up_3_n",
    ])
    expect(lower).toEqual([
      "cls_ld_L_n",
      "cls_ld_lo_0_p",
      "cls_ld_lo_1_p",
      "cls_ld_lo_3_n",
    ])
    // a surface with no group partner gets no classifiers
    expect(alone).not.toHaveProperty("classifiers")

    // the attached tokens are folded back into the surface query
    for (const tok of upper) expect(out.surfaces[0].query as string).toContain(tok)
  })

  // A C-shaped area split by a vertical line in its back bar: the right piece's
  // centroid falls in the mouth (its notch), outside the area, while a verified
  // interior point remains on the back-bar side of the inner line. The line-side
  // tokens must follow the interior point, not the centroid.
  it("line-side tokens follow the interior point of a concave split area", () => {
    const left = [
      line("l_bottom", [0, 0], [1, 0]),
      line("L", [1, 0], [1, 10]),
      line("l_top", [1, 10], [0, 10]),
      line("l_left", [0, 10], [0, 0]),
    ]
    const right = [
      line("inner", [2, 2], [2, 8]),
      line("r_arm_t", [2, 8], [10, 8]),
      line("r_tr", [10, 8], [10, 10]),
      line("r_top", [10, 10], [1, 10]),
      line("L", [1, 10], [1, 0]),
      line("r_bottom", [1, 0], [10, 0]),
      line("r_br", [10, 0], [10, 2]),
      line("r_arm_b", [10, 2], [2, 2]),
    ]
    // Fixture premise: the right area's centroid is in the notch and outside it.
    const centroid = loopCentroid(right)
    expect(pointInLoop(centroid, right, CENTROID_ARC_SAMPLES)).toBe(false)
    expect(centroid[0]).toBeGreaterThan(2)  // the centroid sits on the notch side of the inner line

    const structural = {
      intersection_points: {},
      vertices: {},
      edges: [],
      surfaces: [
        { face_entity_ids: ["L"], boundary: left },
        { face_entity_ids: ["L"], boundary: right },
      ],
    }
    const out = decorateTopology(structural, "F1")
    const leftCls = out.surfaces[0].classifiers as string[]
    const rightCls = out.surfaces[1].classifiers as string[]
    expect(leftCls).toContain("cls_ld_L_p")
    expect(rightCls).toContain("cls_ld_L_n")
    expect(leftCls).not.toContain("cls_ld_L_n")
    expect(rightCls).not.toContain("cls_ld_L_p")
    // The notch edge's token names the back-bar side the verified point lies on;
    // the centroid in the notch would have given the opposite sign.
    expect(rightCls).toContain("cls_ld_inner_p")
    expect(rightCls).not.toContain("cls_ld_inner_n")
  })

  // A null probe invalidates the whole group: attaching tokens to the probed
  // mate alone would leave an asymmetric partial separation behind.
  it("skips a mixed line-division group when one member has no interior point", () => {
    const structural = {
      intersection_points: {},
      vertices: {},
      edges: [],
      surfaces: [
        { face_entity_ids: ["G"], boundary: squareBoundary(0, 0, 4, 4, "L", 0, "ok") },
        { face_entity_ids: ["G"], boundary: degenerateBoundary("deg") },
      ],
    }
    const out = decorateTopology(structural, "F1")
    for (const s of out.surfaces) {
      expect(s).not.toHaveProperty("classifiers")
      expect(s.query as string).not.toContain("cls_ld_")
    }
  })

  it("returns no line-side tokens for a degenerate boundary without throwing", () => {
    const structural = {
      intersection_points: {},
      vertices: {},
      edges: [],
      surfaces: [
        { face_entity_ids: ["D"], boundary: degenerateBoundary("d1") },
        { face_entity_ids: ["D"], boundary: degenerateBoundary("d2") },
      ],
    }
    const out = decorateTopology(structural, "F1")
    for (const s of out.surfaces) {
      expect(s).not.toHaveProperty("classifiers")
      expect(s.query as string).not.toContain("cls_ld_")
    }
  })
})

describe("solveTopology carried failure details", () => {
  const bytesOf = (payload: Record<string, unknown>) => (): Uint8Array =>
    new TextEncoder().encode(JSON.stringify({
      intersection_points: {},
      vertices: {},
      edges: [],
      surfaces: [],
      ...payload,
    }))

  it("carries unclear areas only when there are any", () => {
    const plain = solveTopology({}, "sk", bytesOf({}))
    expect(plain).not.toHaveProperty("unclear_areas")
    const unclear = [{ entities: ["ln", "arc"], at: [1, 2] }]
    const out = solveTopology({}, "sk", bytesOf({ unclear_areas: unclear }))
    expect(out.unclear_areas).toEqual(unclear)
  })
})

describe("stampAreaBuildability", () => {
  const closedSquare = squareBoundary(0, 0, 4, 4, "d", 0, "a")
  const base = { intersection_points: {}, vertices: {}, edges: [] }

  it("marks a closed area buildable and carries no reason", () => {
    const out = stampAreaBuildability({
      ...base,
      surfaces: [{ boundary: closedSquare, query: "?a" }],
    })
    expect(out.surfaces[0].buildable).toBe(true)
    expect(out.surfaces[0]).not.toHaveProperty("reason")
    expect(out.surfaces[0]).not.toHaveProperty("reason_code")
  })

  it("marks an area the loop chainer would drop unbuildable, with a reason", () => {
    // 5e-6: merged by the area builder at 1e-5, refused by the chainer at 1e-6.
    const gapped = closedSquare.map((e) => ({ ...e }))
    gapped[0].end = [4, 5e-6]
    const out = stampAreaBuildability({ ...base, surfaces: [{ boundary: gapped, query: "?a" }] })
    expect(out.surfaces[0].buildable).toBe(false)
    expect(out.surfaces[0].reason as string).toContain("TOL_LOOP_CLOSURE")
    // The prose may be reworded; this dict is persisted in _topo_<fid>, so the
    // token is what a later reader switches on.
    expect(out.surfaces[0].reason_code).toBe("loop_not_chained")
  })

  it("leaves the input untouched and passes every other key through", () => {
    const surface = { boundary: closedSquare, query: "?a", normal: [0, 0, 1] }
    const input = { ...base, surfaces: [surface] }
    const out = stampAreaBuildability(input)
    expect(surface).not.toHaveProperty("buildable")
    expect(out.surfaces[0].normal).toEqual([0, 0, 1])
    expect(out.surfaces[0].query).toBe("?a")
    expect(out.edges).toBe(input.edges)
  })

  it("names same-curve areas by membership classifiers, and stamping again changes nothing", () => {
    const fx = (topologyFixture as unknown as Record<string, {
      expected: { surfaces: { boundary: Record<string, unknown>[]; query: string }[] }
    }>).two_circles_intersecting.expected
    const input = {
      ...base,
      surfaces: fx.surfaces.map((s) => ({ ...s, boundary: s.boundary.map((e) => ({ ...e })) })),
    }
    const out = stampAreaBuildability(input)
    const queries = out.surfaces.map((s) => s.query as string)
    expect(new Set(queries).size).toBe(queries.length)
    for (const q of queries) expect(q).toContain("cls_ar_")
    for (let i = 0; i < fx.surfaces.length; i++) expect(input.surfaces[i].query).toBe(fx.surfaces[i].query)
    const again = stampAreaBuildability(out)
    expect(again.surfaces.map((s) => s.query)).toEqual(queries)
  })

  /** The C-shaped area with an arc-shaped inner bulge: its arc sits on the
   *  circle centred (0, 5) with radius sqrt(13), and the verified interior probe
   *  lands inside that circle while the centroid falls in the notch outside it. */
  const concaveArcArea = (): { boundary: Edge[]; query: string } => {
    const angle = (Math.atan2(3, 2) * 180) / Math.PI
    const boundary = [
      line("a_l", [0, 0], [0, 10]),
      line("a_t", [0, 10], [10, 10]),
      line("a_tr", [10, 10], [10, 8]),
      line("a_armt", [10, 8], [2, 8]),
      arcEdge("a1", [0, 5], Math.sqrt(13), angle, -angle, false, [2, 8], [2, 2]),
      line("a_armb", [2, 2], [10, 2]),
      line("a_br", [10, 2], [10, 0]),
      line("a_b", [10, 0], [0, 0]),
    ]
    return { boundary, query: makeAncestryQuery(["@sk/a1", "surface:0", "@sk"], "flatface") }
  }

  it("area-membership tokens follow the interior point of a concave area", () => {
    const angle = (Math.atan2(3, 2) * 180) / Math.PI
    const inside = concaveArcArea()
    const centroid = loopCentroid(inside.boundary)
    const probe = loopInteriorPoint(inside.boundary, CENTROID_ARC_SAMPLES)
    expect(probe).not.toBeNull()
    // Premise: the centroid is outside both the area and the arc's supporting
    // circle, while the verified probe is inside the circle.
    expect(pointInLoop(centroid, inside.boundary, CENTROID_ARC_SAMPLES)).toBe(false)
    expect(Math.hypot(centroid[0], centroid[1] - 5)).toBeGreaterThan(Math.sqrt(13))
    expect(Math.hypot(probe![0], probe![1] - 5)).toBeLessThan(Math.sqrt(13))

    // The other side of the shared arc: outside the supporting circle.
    const outside = {
      boundary: [
        line("b_b", [2, 2], [10, 2]),
        line("b_r", [10, 2], [10, 8]),
        line("b_t", [10, 8], [2, 8]),
        arcEdge("a1", [0, 5], Math.sqrt(13), angle, -angle, false, [2, 8], [2, 2]),
      ],
      query: makeAncestryQuery(["@sk/a1", "surface:1", "@sk"], "flatface"),
    }
    const out = stampAreaBuildability({
      ...base,
      surfaces: [inside, outside],
    })
    const [inQuery, outQuery] = out.surfaces.map((s) => s.query as string)
    expect(inQuery).toContain("@cls_ar_a1_in")
    expect(inQuery).not.toContain("cls_ar_a1_out")
    expect(outQuery).toContain("@cls_ar_a1_out")
    expect(outQuery).not.toContain("cls_ar_a1_in")
  })

  it("keeps centroid-verified area-membership tokens bit-identical", () => {
    const arc = (startDeg: number, endDeg: number, ccw: boolean, start: number[], end: number[]): Edge =>
      arcEdge("c1", [0, 0], 4, startDeg, endDeg, ccw, start, end)
    const inner = [
      arc(-60, 60, true, [2, -2 * Math.sqrt(3)], [2, 2 * Math.sqrt(3)]),
      line("chord", [2, 2 * Math.sqrt(3)], [2, -2 * Math.sqrt(3)]),
    ]
    const outer = [
      line("o_b", [2, -2 * Math.sqrt(3)], [10, -5]),
      line("o_r", [10, -5], [10, 5]),
      line("o_t", [10, 5], [2, 2 * Math.sqrt(3)]),
      arc(60, -60, false, [2, 2 * Math.sqrt(3)], [2, -2 * Math.sqrt(3)]),
    ]
    for (const loop of [inner, outer]) {
      expect(loopInteriorPoint(loop, CENTROID_ARC_SAMPLES)).toEqual(loopCentroid(loop))
    }
    const out = stampAreaBuildability({
      ...base,
      surfaces: [
        { boundary: inner, query: makeAncestryQuery(["@sk/c1", "surface:0", "@sk"], "flatface") },
        { boundary: outer, query: makeAncestryQuery(["@sk/c1", "surface:1", "@sk"], "flatface") },
      ],
    })
    expect(out.surfaces[0].query as string).toContain("@cls_ar_c1_in")
    expect(out.surfaces[1].query as string).toContain("@cls_ar_c1_out")
  })

  it("skips a mixed area-membership group when one member has no interior point", () => {
    const valid = concaveArcArea()
    const out = stampAreaBuildability({
      ...base,
      surfaces: [
        valid,
        {
          boundary: degenerateBoundary("deg"),
          query: makeAncestryQuery(["@sk/a1", "surface:1", "@sk"], "flatface"),
        },
      ],
    })
    for (const s of out.surfaces) {
      expect(s).not.toHaveProperty("classifiers")
      expect(s.query as string).not.toContain("cls_ar_")
    }
  })

  it("returns no area-membership tokens for degenerate boundaries without throwing", () => {
    const out = stampAreaBuildability({
      ...base,
      surfaces: [
        { boundary: degenerateBoundary("d1"), query: makeAncestryQuery(["@sk/a1", "surface:0", "@sk"], "flatface") },
        { boundary: degenerateBoundary("d2"), query: makeAncestryQuery(["@sk/a1", "surface:1", "@sk"], "flatface") },
      ],
    })
    for (const s of out.surfaces) {
      expect(s).not.toHaveProperty("classifiers")
      expect(s.query as string).not.toContain("cls_ar_")
    }
  })
})
