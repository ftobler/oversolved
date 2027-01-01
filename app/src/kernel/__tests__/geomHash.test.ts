import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import fixture from "../occ/__fixtures__/geomHashes.json"
import { geometryClassifiers } from "../geomHash"
import { sha256Hex } from "../sha256"

// The classifier golden is a frozen snapshot of the Python kernel's tokens; its
// generator was removed with the Python kernel in phase 4d. Geometry hashes
// were dropped from the kernel entirely, so this module now exports only the
// spatial classifier helper.

describe("sha256Hex", () => {
  it("matches known FIPS-180-4 vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    )
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )
  })

  it("matches the multi-block FIPS-180-4 vector", () => {
    // 56 bytes forces the padding into a second 64-byte block, exercising the
    // message loop (sha256.ts) beyond the two single-block vectors above.
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
  })
})

describe("geomHash source contract", () => {
  it("exports only the spatial classifier helper", () => {
    // Scan the exported identifiers, not the word "hash" in comments: the
    // module's filename and comments still describe its old fingerprint role.
    const source = readFileSync(fileURLToPath(new URL("../geomHash.ts", import.meta.url)), "utf8")
    const exported = [...source.matchAll(/^export\s+(?:function|const|let|var|class|interface|type)\s+([A-Za-z0-9_]+)/gm)]
      .map((match) => match[1])
    expect(exported).toEqual(["geometryClassifiers"])
  })
})

describe("geometry classifiers match Python", () => {
  for (const c of fixture.classifiers) {
    it(`classifiers ${JSON.stringify(c.classifiers)}`, () => {
      expect(geometryClassifiers(c.point, c.center, c.half_extents)).toEqual(c.classifiers)
    })
  }
})

describe("geometryClassifiers boundary policy", () => {
  // The threshold `offset === rel*h` is a knife-edge: strict comparisons mint no
  // token there, so a face sitting exactly on the classifier boundary (e.g. the
  // 45 deg rotated square prism side faces) used to mint no classifiers at all.
  // The boundary is inclusive (>= / <=): an offset exactly at rel*h is
  // deterministically "on that side" and never silently minted as nothing.
  it("an offset exactly at rel*h mints the + axis token", () => {
    expect(geometryClassifiers([5, 0, 0], [0, 0, 0], [10, 10, 5])).toEqual(["cls_xp"])
    expect(geometryClassifiers([0, 5, 0], [0, 0, 0], [10, 10, 5])).toEqual(["cls_yp"])
    expect(geometryClassifiers([0, 0, 2.5], [0, 0, 0], [10, 10, 5])).toEqual(["cls_zp"])
  })

  it("an offset exactly at -rel*h mints the - axis token", () => {
    expect(geometryClassifiers([-5, 0, 0], [0, 0, 0], [10, 10, 5])).toEqual(["cls_xn"])
    expect(geometryClassifiers([0, -5, 0], [0, 0, 0], [10, 10, 5])).toEqual(["cls_yn"])
    expect(geometryClassifiers([0, 0, -2.5], [0, 0, 0], [10, 10, 5])).toEqual(["cls_zn"])
  })

  it("an offset just inside the boundary still mints nothing", () => {
    expect(geometryClassifiers([5 - 1e-6, 0, 0], [0, 0, 0], [10, 10, 5])).toEqual([])
    expect(geometryClassifiers([-5 + 1e-6, 0, 0], [0, 0, 0], [10, 10, 5])).toEqual([])
  })
})

describe("world-frame classifier minting (best-effort contract)", () => {
  // The cls_* tokens are minted against the WORLD-FRAME body AABB (`bodyFrame`
  // in tessellation.ts), never a body-local frame, so a given solid's tokens
  // depend on its orientation in the document: the 45 deg and 60 deg rotations
  // of one square prism mint different sets. This is accepted and documented:
  // the classifier tier is secondary, and every element also carries a
  // construction `@u|` UUID, the primary tier, so a rotated body still resolves
  // when its classifiers collapse (pinned in query.test.ts).
  function rotatedSquareSideCentroids(s: number, angleDeg: number): number[][] {
    const th = (angleDeg * Math.PI) / 180
    const c = Math.cos(th)
    const sn = Math.sin(th)
    const rot = (x: number, y: number): number[] => [x * c - y * sn, x * sn + y * c]
    const verts = [rot(s / 2, s / 2), rot(-s / 2, s / 2), rot(-s / 2, -s / 2), rot(s / 2, -s / 2)]
    const mids: number[][] = []
    for (let i = 0; i < 4; i++) {
      const a = verts[i]
      const b = verts[(i + 1) % 4]
      mids.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0])
    }
    return mids
  }

  function worldHalfExtents(s: number, h: number, angleDeg: number): number[] {
    const th = (angleDeg * Math.PI) / 180
    const span = Math.abs(Math.cos(th)) + Math.abs(Math.sin(th))
    const r = (s * span) / 2
    return [r, r, h / 2]
  }

  it("the 45 deg rotated square prism side faces sit exactly on the rel*h boundary and mint on the inclusive policy", () => {
    const s = 2
    const half = worldHalfExtents(s, 1, 45)
    const tokens = rotatedSquareSideCentroids(s, 45).map(m =>
      geometryClassifiers(m, [0, 0, 0], half).sort(),
    )
    expect(tokens).toEqual([
      ["cls_xn", "cls_yp"],
      ["cls_xn", "cls_yn"],
      ["cls_xp", "cls_yn"],
      ["cls_xp", "cls_yp"],
    ])
  })

  it("the 60 deg rotated square prism side faces mint a distinct rotation-dependent set", () => {
    const s = 2
    const half = worldHalfExtents(s, 1, 60)
    const tokens = rotatedSquareSideCentroids(s, 60).map(m =>
      geometryClassifiers(m, [0, 0, 0], half).sort(),
    )
    // Every side-face centroid has one component at 0.25s (inside rel*h =
    // 0.342s, no token) and one at 0.433s (outside, one token), so each side
    // face mints exactly one rotation-dependent token and none mint zero.
    // Different from the 45 deg set above (two tokens per face), which is
    // exactly why the uuid tier must be the primary identity.
    expect(tokens).toEqual([
      ["cls_xn"],
      ["cls_yn"],
      ["cls_xp"],
      ["cls_yp"],
    ])
  })
})
