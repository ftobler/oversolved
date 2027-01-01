// The analysis material: a patch over the body's normal material rather than a
// second material instance. Swapping instances per toggle would leak one
// compiled program per body on every flip, and the highlight painter writes the
// `color` attribute on the geometry, not on the material, so the SAME material
// has to read it in both modes.
//
// The patch runs after `normal_fragment_begin` because that include is what
// defines the view-space `normal` the zebra reflection needs. Values that move
// while the mode stays on (stripe count, base colour, curvature range) are
// uniforms, so a slider never recompiles a shader; only the mode itself changes
// `customProgramCacheKey`.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { WebGLProgramParametersWithUniforms } from 'three'
import type { CurvatureKind } from '@/adapters/preferences'
import type { PartFinish } from '@/types/cad'
import { aoUniforms } from '@/components/Viewport/ambientOcclusion'
import {
  FINISH_FDM_GLSL,
  FINISH_FRAGMENT_DECLARATIONS,
  FINISH_TEXTURED_GLSL,
  FINISH_TEXTURED_PARS_GLSL,
  FINISH_VERTEX_ASSIGN,
  FINISH_VERTEX_VARYING,
  finishKey,
  finishUpVector,
} from '@/components/Geometry3D/surfaceFinish'

export type PartAnalysisMode = 'none' | 'zebra' | 'curvature'

export interface PartAnalysisPatch {
  onBeforeCompile: (shader: WebGLProgramParametersWithUniforms) => void
  customProgramCacheKey: () => string
  uniforms: {
    // Zebra's stripe count only: the programs without a live slider carry no
    // uniform record at all.
    uStripeFrequency?: { value: number }
    uBaseColor?: { value: THREE.Color }
    uCurvatureRange?: { value: THREE.Vector2 }
    uCurvatureKind?: { value: number }
    uFinishUp?: { value: THREE.Vector3 }
    uMmPerUnit?: { value: number }
  }
  // Named for the dropdown and for tests; it is also the material's `name`.
  name: string
  // Each setter answers whether a uniform moved, so the hook asks for a frame
  // only when the picture can differ.
  setStripeCount?: (value: number) => boolean
  setBaseColor?: (hex: string) => boolean
  setCurvature?: (kind: CurvatureKind, range: [number, number]) => boolean
  setFinish?: (finish: PartFinish | null, mmPerUnit: number) => boolean
}

function writeNumber(uniform: { value: number }, next: number): boolean {
  if (uniform.value === next) return false
  uniform.value = next
  return true
}

function writeColor(uniform: { value: THREE.Color }, hex: string): boolean {
  const next = new THREE.Color(hex)
  if (uniform.value.equals(next)) return false
  uniform.value.copy(next)
  return true
}

// How much a vertex colour has to move before it counts as a highlight. The
// painter writes exact palette RGB values, so the base colour matches to float
// error and a hover/selection is far outside this.
const HIGHLIGHT_EPSILON = 0.002

// The stripes come from the reflected view direction, so a G1 break in the
// surface kinks them and a G0 break jumps them. Black and white are deliberate:
// ACES shifts them, but it cannot hide a discontinuity.
export const ZEBRA_GLSL = `
  vec3 zebraViewDir = normalize( vViewPosition );
  vec3 zebraReflect = reflect( -zebraViewDir, normal );
  float zebraWave = sin( dot( zebraReflect, vec3( 0.0, 1.0, 0.0 ) ) * uStripeFrequency );
  vec3 zebraColor = mix( vec3( 0.02 ), vec3( 1.0 ), smoothstep( -0.25, 0.25, zebraWave ) );
`

/** The highlight half of the zebra patch, split out because the assembly has no
 *  vertex-colour highlight (its selection is an overlay) and must not reference
 *  an attribute it never uploads. Three declares `vColor` as a `vec4` whenever
 *  the colour attribute is enabled, so every comparison and mix takes `.rgb`:
 *  `distance` and `mix` have no vec4/vec3 overload. */
export const ZEBRA_HIGHLIGHT_GLSL = `
  float zebraHighlight = step( ${HIGHLIGHT_EPSILON}, distance( vColor.rgb, uBaseColor ) );
  diffuseColor.rgb = mix( zebraColor, vColor.rgb, zebraHighlight );
`

/**
 * One zebra program. The class exists so the live uniform writes happen through
 * methods on a stable object rather than by reaching into a memo result from an
 * effect: the uniforms are the patch's mutable channel and the object is the
 * owner of that channel.
 */
export class ZebraProgram implements PartAnalysisPatch {
  readonly name = 'zebra-material'
  readonly uniforms: PartAnalysisPatch['uniforms']
  private readonly mixVertexColor: boolean

  constructor(mixVertexColor: boolean) {
    this.mixVertexColor = mixVertexColor
    this.uniforms = {
      uStripeFrequency: { value: 12 },
      ...(mixVertexColor ? { uBaseColor: { value: new THREE.Color('#ffffff') } } : {}),
    }
  }

  customProgramCacheKey = (): string => `zebra-${this.mixVertexColor ? 'vc' : 'plain'}`

  setStripeCount = (value: number): boolean => writeNumber(this.uniforms.uStripeFrequency!, value)

  setBaseColor = (hex: string): boolean =>
    this.uniforms.uBaseColor !== undefined && writeColor(this.uniforms.uBaseColor, hex)

  onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    const declarations = 'uniform float uStripeFrequency;\n'
      + (this.mixVertexColor ? 'uniform vec3 uBaseColor;\n' : '')
    const part = ZEBRA_GLSL + (this.mixVertexColor ? ZEBRA_HIGHLIGHT_GLSL : '  diffuseColor.rgb = zebraColor;\n')
    shader.uniforms.uStripeFrequency = this.uniforms.uStripeFrequency!
    if (this.mixVertexColor && this.uniforms.uBaseColor) shader.uniforms.uBaseColor = this.uniforms.uBaseColor
    shader.fragmentShader = declarations + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n${part}`,
    )
  }
}

// A diverging ramp: concave (negative) on the blue side, flat neutral, convex
// (positive) on the red side. The auto range is symmetric, so a plane lands
// exactly on the neutral middle.
export const CURVATURE_GLSL = `
  float curvatureValue = uCurvatureKind < 0.5 ? vCurvature.x : vCurvature.y;
  float curvatureSpan = max( uCurvatureRange.y - uCurvatureRange.x, 1e-9 );
  float curvatureT = clamp( ( curvatureValue - uCurvatureRange.x ) / curvatureSpan, 0.0, 1.0 );
  vec3 curvatureCold = vec3( 0.16, 0.36, 0.86 );
  vec3 curvatureFlat = vec3( 0.70, 0.70, 0.70 );
  vec3 curvatureHot = vec3( 0.90, 0.24, 0.18 );
  vec3 curvatureColor = curvatureT < 0.5
    ? mix( curvatureCold, curvatureFlat, curvatureT * 2.0 )
    : mix( curvatureFlat, curvatureHot, ( curvatureT - 0.5 ) * 2.0 );
`

// Same vec4 `vColor` as the zebra highlight, so the same RGB swizzle.
export const CURVATURE_HIGHLIGHT_GLSL = `
  float curvatureHighlight = step( ${HIGHLIGHT_EPSILON}, distance( vColor.rgb, uBaseColor ) );
  diffuseColor.rgb = mix( curvatureColor, vColor.rgb, curvatureHighlight );
`

/**
 * The curvature program: a vertex attribute carries the two scalars and the
 * fragment maps the selected one through the range uniform. Like zebra, the
 * range and the kind are uniforms, so changing either repaints without a
 * recompile.
 */
export class CurvatureProgram implements PartAnalysisPatch {
  readonly name = 'curvature-material'
  readonly uniforms: PartAnalysisPatch['uniforms']
  private readonly mixVertexColor: boolean

  constructor(mixVertexColor: boolean) {
    this.mixVertexColor = mixVertexColor
    this.uniforms = {
      uCurvatureRange: { value: new THREE.Vector2(-1, 1) },
      uCurvatureKind: { value: 0 },
      ...(mixVertexColor ? { uBaseColor: { value: new THREE.Color('#ffffff') } } : {}),
    }
  }

  customProgramCacheKey = (): string => `curvature-${this.mixVertexColor ? 'vc' : 'plain'}`

  setBaseColor = (hex: string): boolean =>
    this.uniforms.uBaseColor !== undefined && writeColor(this.uniforms.uBaseColor, hex)

  setCurvature = (kind: CurvatureKind, range: [number, number]): boolean => {
    const kindMoved = writeNumber(this.uniforms.uCurvatureKind!, kind === 'gaussian' ? 1 : 0)
    const current = this.uniforms.uCurvatureRange!.value
    const rangeMoved = current.x !== range[0] || current.y !== range[1]
    current.set(range[0], range[1])
    return kindMoved || rangeMoved
  }

  onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    const vertexDeclarations = 'attribute vec2 aCurvature;\nvarying vec2 vCurvature;\n'
    const fragmentDeclarations = 'varying vec2 vCurvature;\nuniform vec2 uCurvatureRange;\nuniform float uCurvatureKind;\n'
      + (this.mixVertexColor ? 'uniform vec3 uBaseColor;\n' : '')
    const part = CURVATURE_GLSL + (this.mixVertexColor ? CURVATURE_HIGHLIGHT_GLSL : '  diffuseColor.rgb = curvatureColor;\n')

    shader.vertexShader = vertexDeclarations + shader.vertexShader
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vCurvature = aCurvature;',
    )
    shader.fragmentShader = fragmentDeclarations + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n${part}`,
    )
    shader.uniforms.uCurvatureRange = this.uniforms.uCurvatureRange!
    shader.uniforms.uCurvatureKind = this.uniforms.uCurvatureKind!
    if (this.mixVertexColor && this.uniforms.uBaseColor) shader.uniforms.uBaseColor = this.uniforms.uBaseColor
  }
}

// The cosmetic thread: a procedural normal map on a tapped bore. The phase
// `s - theta / 2pi` is constant along a right-hand helix advancing one pitch per
// turn, so sin(2pi phase) is a smooth flank profile and its sign tilts the
// normal up or down the bore axis. The angle comes from the interpolated
// (u, v) per fragment, which is continuous across the cylinder seam, and so is
// the analytic phase derivative used for the fade: fwidth of atan2 itself would
// spike on the seam and draw a plain stripe there.
//
// Strength is how far a flank tilts the normal (tuned by eye until the bore
// still reads as a cylinder); root shade is the darkening in the groove.
const THREAD_STRENGTH = '0.55'
const THREAD_ROOT_SHADE = '0.18'

//
// No branch: derivatives are undefined in non-uniform control flow (a 2x2 quad
// straddling the run's end would read garbage), so everything is computed for
// every fragment and the plain wall is a zero mask, not a skipped block. Every
// factor is finite for any input, untapped vertices included (sMax = -1 and a
// zero axis), so a 0 mask can never meet a NaN. The floors are 1e-4 or larger
// so they survive mediump, where 1e-12 flushes to 0 and the untapped wall's
// phase derivative would become 0/0.
//
// Line by line: the phase and its screen derivative; the fade once a pitch is
// under about three pixels (moire); the mask to the tapped run with short end
// fades (sMax <= 0 marks an untapped vertex); the guarded axis; the tilt, where
// faceDirection undoes the back-face flip normal_fragment_begin applied so a
// bore seen from behind (a section view) tilts its flanks the same way; and the
// root darkening, which sells the depth the tilted normal alone cannot.
//
// The string itself carries no comments: some GLSL ES front ends reject
// characters outside the GLSL character set even inside a comment, and a
// refused program silently leaves the plain material.
export const THREAD_GLSL = `
  float threadR2 = max( dot( vThreadCoord.xy, vThreadCoord.xy ), 1e-4 );
  float threadPhase = vThreadCoord.z - atan( vThreadCoord.y, vThreadCoord.x + 1e-4 ) / 6.28318530718;
  vec2 threadDu = vec2( dFdx( vThreadCoord.x ), dFdy( vThreadCoord.x ) );
  vec2 threadDv = vec2( dFdx( vThreadCoord.y ), dFdy( vThreadCoord.y ) );
  vec2 threadDs = vec2( dFdx( vThreadCoord.z ), dFdy( vThreadCoord.z ) );
  vec2 threadDphase = threadDs - ( vThreadCoord.x * threadDv - vThreadCoord.y * threadDu ) / ( threadR2 * 6.28318530718 );
  float threadWidth = abs( threadDphase.x ) + abs( threadDphase.y );
  float threadVisible = 1.0 - smoothstep( 0.15, 0.35, threadWidth );
  threadVisible *= step( 0.0, vThreadCoord.w ) * smoothstep( 0.0, 0.2, vThreadCoord.z )
    * smoothstep( 0.0, 0.2, vThreadCoord.w - vThreadCoord.z );
  threadVisible *= 1.0 - step( 0.5, vMark.x );
  float threadAxisLength = length( vThreadAxis );
  threadVisible *= step( 1e-3, threadAxisLength );
  vec3 threadAxis = vThreadAxis / max( threadAxisLength, 1e-3 );
  float threadWave = 6.28318530718 * threadPhase;
  normal = normalize( normal + faceDirection * ${THREAD_STRENGTH} * threadVisible * sin( threadWave ) * threadAxis );
  diffuseColor.rgb *= 1.0 - ${THREAD_ROOT_SHADE} * threadVisible * ( 0.5 - 0.5 * cos( threadWave ) );
`

// The knurl pattern: ridges around the wall at a whole number of turns, so
// sin(ridges * theta) meets itself at the seam. Straight knurls vary only
// around the wall, the two diagonal patterns follow one 30-degree helix with
// axial part s * tan(30 deg), and the diamond pattern crosses both hands. The
// fade uses the analytic phase derivative so the wall shades plain once the
// ridges are narrower than about three pixels. No branch and no comment, for
// the same reason as THREAD_GLSL.
export const KNURL_GLSL = `
  float knurlR2 = max( dot( vThreadCoord.xy, vThreadCoord.xy ), 1e-4 );
  float knurlTheta = atan( vThreadCoord.y, vThreadCoord.x + 1e-4 );
  vec2 knurlDu = vec2( dFdx( vThreadCoord.x ), dFdy( vThreadCoord.x ) );
  vec2 knurlDv = vec2( dFdx( vThreadCoord.y ), dFdy( vThreadCoord.y ) );
  vec2 knurlDs = vec2( dFdx( vThreadCoord.z ), dFdy( vThreadCoord.z ) );
  vec2 knurlDtheta = ( vThreadCoord.x * knurlDv - vThreadCoord.y * knurlDu ) / knurlR2;
  float knurlPattern = vMark.x;
  float knurlRidges = max( vMark.y, 1.0 );
  float knurlDiag = step( 1.5, knurlPattern );
  float knurlDiamond = step( 3.5, knurlPattern );
  float knurlDirection = 1.0 - 2.0 * step( 2.5, knurlPattern );
  float knurlTilt = 0.577350269 * knurlDiag * knurlDirection;
  float knurlBase = knurlRidges * knurlTheta / 6.28318530718;
  float knurlPhaseA = knurlBase + knurlTilt * vThreadCoord.z;
  float knurlPhaseB = knurlBase - knurlTilt * vThreadCoord.z;
  vec2 knurlDphaseA = knurlRidges * knurlDtheta / 6.28318530718 + knurlTilt * knurlDs;
  vec2 knurlDphaseB = knurlRidges * knurlDtheta / 6.28318530718 - knurlTilt * knurlDs;
  float knurlWidthA = abs( knurlDphaseA.x ) + abs( knurlDphaseA.y );
  float knurlWidthB = abs( knurlDphaseB.x ) + abs( knurlDphaseB.y );
  float knurlWidth = mix( knurlWidthA, max( knurlWidthA, knurlWidthB ), knurlDiamond );
  float knurlVisible = 1.0 - smoothstep( 0.15, 0.35, knurlWidth );
  knurlVisible *= step( 0.5, knurlPattern );
  knurlVisible *= step( 0.0, vThreadCoord.w ) * smoothstep( 0.0, 0.2, vThreadCoord.z )
    * smoothstep( 0.0, 0.2, vThreadCoord.w - vThreadCoord.z );
  float knurlAxisLength = length( vThreadAxis );
  knurlVisible *= step( 1e-3, knurlAxisLength );
  vec3 knurlAxis = vThreadAxis / max( knurlAxisLength, 1e-3 );
  float knurlWaveA = sin( 6.28318530718 * knurlPhaseA );
  float knurlWaveB = sin( 6.28318530718 * knurlPhaseB );
  float knurlWave = mix( knurlWaveA, 0.5 * ( knurlWaveA + knurlWaveB ), knurlDiamond );
  vec3 knurlRadial = normal * faceDirection;
  vec3 knurlTangent = cross( knurlAxis, knurlRadial );
  knurlTangent = normalize( knurlTangent + vec3( 1e-4 ) );
  vec3 knurlRidgeNormal = normalize( knurlTangent + knurlAxis * knurlTilt );
  normal = normalize( normal + faceDirection * 0.5 * knurlVisible * knurlWave * knurlRidgeNormal );
  diffuseColor.rgb *= 1.0 - 0.18 * knurlVisible * ( 0.5 - 0.5 * cos( 6.28318530718 * knurlPhaseA ) );
`

/**
 * The surface-mark program: the body's own material with tapped bores shaded
 * as threads and marked walls shaded with the knurl patterns, so hover and
 * selection colours, section clipping and transparency keep working on the
 * wall. Analysis modes replace it (they must show the true surface), so it is
 * installed only while no analysis mode is on. The class keeps its thread name
 * so existing callers and cache keys stay stable.
 */
export class ThreadProgram implements PartAnalysisPatch {
  readonly name = 'thread-material'
  readonly uniforms: PartAnalysisPatch['uniforms'] = {}

  customProgramCacheKey = (): string => 'thread'

  onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    shader.vertexShader = 'attribute vec4 aThreadCoord;\nattribute vec3 aThreadAxis;\nattribute vec2 aMark;\n'
      + 'varying vec4 vThreadCoord;\nvarying vec3 vThreadAxis;\nvarying vec2 vMark;\n' + shader.vertexShader
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      // View space, the space `normal` lives in at normal_fragment_begin. The
      // axis is a direction along the surface, not a normal, so it takes the
      // model-view matrix (the normal matrix is only equal under uniform scale).
      '#include <begin_vertex>\n  vThreadCoord = aThreadCoord;\n  vThreadAxis = mat3( modelViewMatrix ) * aThreadAxis;'
      + '\n  vMark = aMark;',
    )
    shader.fragmentShader = 'varying vec4 vThreadCoord;\nvarying vec3 vThreadAxis;\nvarying vec2 vMark;\n' + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n${THREAD_GLSL}\n${KNURL_GLSL}`,
    )
  }
}

/**
 * The surface-finish program: a procedural normal tilt plus a little albedo
 * shading. The finish kind is compile-time (each program carries one noise
 * block); the build direction and millimetre scale are uniforms so FDM X/Y/Z
 * share one program and switching directions never recompiles.
 */
export class FinishProgram implements PartAnalysisPatch {
  readonly name: string
  readonly uniforms: PartAnalysisPatch['uniforms']
  private readonly finish: PartFinish

  constructor(finish: PartFinish, mmPerUnit: number) {
    this.finish = finish
    this.name = `finish-${finish.kind}-material`
    this.uniforms = {
      uFinishUp: { value: new THREE.Vector3(0, 0, 1) },
      uMmPerUnit: { value: mmPerUnit },
    }
    this.setFinish(finish, mmPerUnit)
  }

  customProgramCacheKey = (): string => finishKey(this.finish)

  setFinish = (finish: PartFinish | null, mmPerUnit: number): boolean => {
    const up = finish?.kind === 'fdm' ? finishUpVector(finish.up) : [0, 0, 1]
    const current = this.uniforms.uFinishUp!.value
    const upMoved = current.x !== up[0] || current.y !== up[1] || current.z !== up[2]
    current.set(up[0], up[1], up[2])
    const scaleMoved = writeNumber(this.uniforms.uMmPerUnit!, mmPerUnit)
    return upMoved || scaleMoved
  }

  onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    const pars = this.finish.kind === 'textured' ? FINISH_TEXTURED_PARS_GLSL : ''
    const block = this.finish.kind === 'textured' ? FINISH_TEXTURED_GLSL : FINISH_FDM_GLSL
    shader.vertexShader = FINISH_VERTEX_VARYING + shader.vertexShader
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\n  ${FINISH_VERTEX_ASSIGN}`,
    )
    shader.fragmentShader = pars + FINISH_FRAGMENT_DECLARATIONS + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n${block}`,
    )
    shader.uniforms.uFinishUp = this.uniforms.uFinishUp!
    shader.uniforms.uMmPerUnit = this.uniforms.uMmPerUnit!
  }
}

export const AO_GLSL = `
  float aoSample = texture2D( tAO, gl_FragCoord.xy / uResolution ).r;
  float aoFactor = mix( 1.0, aoSample, uAoStrength );
  reflectedLight.indirectDiffuse *= aoFactor;
  reflectedLight.indirectSpecular *= aoFactor;
`

/**
 * Ambient-occlusion patch: multiplies the indirect light by the denoised
 * occlusion the presenter wrote, leaving direct light and every overlay
 * untouched. The texture, its size and the fixed strength are the shared
 * uniforms, so enabling AO never recompiles a program to change them.
 */
export class AoProgram implements PartAnalysisPatch {
  readonly name = 'body-material'
  readonly uniforms: PartAnalysisPatch['uniforms'] = {}

  customProgramCacheKey = (): string => 'ao'

  onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    const declarations = 'uniform sampler2D tAO;\nuniform vec2 uResolution;\nuniform float uAoStrength;\n'
    shader.uniforms.tAO = aoUniforms.tAO
    shader.uniforms.uResolution = aoUniforms.uResolution
    shader.uniforms.uAoStrength = aoUniforms.uAoStrength
    shader.fragmentShader = declarations + shader.fragmentShader
    // Before three's own chunk, not instead of it: aomap_fragment carries the
    // material's aoMap and the clearcoat/sheen indirect scaling, and replacing
    // the include would silently drop both.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <aomap_fragment>',
      `${AO_GLSL}\n#include <aomap_fragment>`,
    )
  }
}

/** Compose multiple patches by chaining their onBeforeCompile calls. */
export class CompositePatch implements PartAnalysisPatch {
  readonly patches: PartAnalysisPatch[]
  readonly name: string
  readonly uniforms: PartAnalysisPatch['uniforms']

  constructor(patches: PartAnalysisPatch[]) {
    this.patches = patches
    this.name = patches.map(p => p.name).join('+') || 'body-material'
    this.uniforms = patches.reduce<PartAnalysisPatch['uniforms']>((acc, p) => ({ ...acc, ...p.uniforms }), {})
  }

  customProgramCacheKey = (): string => this.patches.map(p => p.customProgramCacheKey()).filter(Boolean).join('+')

  onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    // Every block inserts immediately after the `#include` it targets, so a
    // forward pass would push later blocks in front of earlier ones. Applying
    // in reverse keeps `this.patches` order (finish, thread, AO) in the final
    // fragment source.
    for (let i = this.patches.length - 1; i >= 0; i -= 1) {
      this.patches[i].onBeforeCompile(shader)
    }
  }

  setStripeCount = (value: number): boolean =>
    this.writeAll(patch => patch.setStripeCount?.(value))

  setBaseColor = (hex: string): boolean =>
    this.writeAll(patch => patch.setBaseColor?.(hex))

  setCurvature = (kind: CurvatureKind, range: [number, number]): boolean =>
    this.writeAll(patch => patch.setCurvature?.(kind, range))

  setFinish = (finish: PartFinish | null, mmPerUnit: number): boolean =>
    this.writeAll(patch => patch.setFinish?.(finish, mmPerUnit))

  // Every patch is written before the answers are read: `some` over the writes
  // themselves would stop at the first one that moved.
  private writeAll(write: (patch: PartAnalysisPatch) => boolean | undefined): boolean {
    return this.patches.map(write).some(moved => moved === true)
  }
}

/** A standalone patch for a caller that has no hook (tests, one-off previews). */
export function makeZebraPatch(opts: {
  stripes: number
  baseColor: string
  mixVertexColor: boolean
}): PartAnalysisPatch {
  const patch = new ZebraProgram(opts.mixVertexColor)
  patch.setStripeCount(opts.stripes)
  patch.setBaseColor(opts.baseColor)
  return patch
}

// Restoring an unpatched material means putting back three's own defaults, not
// merely a no-op closure with the previous key still baked into the program.
const NO_PATCH = () => {}
const NO_KEY = () => ''

export interface PartAnalysisParams {
  mode: PartAnalysisMode
  mixVertexColor: boolean
  baseColor: string
  zebraStripes: number
  curvatureKind: CurvatureKind
  curvatureRange: [number, number]
  // The geometry carries surface-mark attributes (a tapped bore or a knurl).
  // Optional so a caller with none to shade need not say so.
  threaded?: boolean
  // The body's procedural surface finish; absent or null is smooth.
  finish?: PartFinish | null
  // Millimetres per document unit; the part editor is in document units and
  // the assembly bundle is already millimetres.
  mmPerUnit?: number
  // Ambient occlusion on this body, already resolved by the caller through
  // isAoActive. The flag is the whole decision; the patch only needs the answer.
  ao?: boolean
  // A transparent or transmissive body takes no AO sample: the occlusion of
  // what is in front of it would darken the thing behind it.
  transparent?: boolean
}

/** Which program a body material runs: an analysis mode wins, since it must
 *  show the true surface; the thread shading is the plain view's patch, and AO
 *  composes with it because both shade the body's own material. */
export function selectPartPatch(params: PartAnalysisParams): PartAnalysisPatch | null {
  const { mode, mixVertexColor } = params
  if (mode === 'zebra') return new ZebraProgram(mixVertexColor)
  if (mode === 'curvature') return new CurvatureProgram(mixVertexColor)
  const ao = params.ao === true && params.transparent !== true
  const patches: PartAnalysisPatch[] = []
  if (params.finish) patches.push(new FinishProgram(params.finish, params.mmPerUnit ?? 1))
  if (params.threaded) patches.push(new ThreadProgram())
  if (ao) patches.push(new AoProgram())
  if (patches.length === 0) return null
  return patches.length === 1 ? patches[0] : new CompositePatch(patches)
}

/**
 * Install the analysis patch on a material and keep its uniforms current.
 * `mode`, `mixVertexColor`, `threaded`, `ao` and `transparent` are the only
 * compile-time inputs; every other field updates the already compiled program
 * through its uniforms.
 *
 * The returned `attachMaterial` is a callback ref, not a ref object: the face
 * mesh unmounts while Shading is off and returns with a fresh material when it
 * comes back, and a ref object's identity cannot reveal that swap. The install
 * follows every attached instance.
 *
 * `invalidate` asks the viewport for a frame. The frame a store change asks for
 * is drawn before these effects run, and neither a uniform nor a swapped
 * program is a prop R3F can see, so each effect asks again after its write. It
 * must be stable: a new identity reinstalls the program.
 */
export function usePartAnalysisMaterial(
  params: PartAnalysisParams,
  invalidate: () => void,
): PartAnalysisMaterialAttachment {
  const { mode, mixVertexColor } = params
  const threaded = params.threaded ?? false
  const ao = params.ao ?? false
  const transparent = params.transparent ?? false
  const finishKind = params.finish?.kind ?? null
  const patch = useMemo<PartAnalysisPatch | null>(
    () => selectPartPatch(params),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, mixVertexColor, threaded, ao, transparent, finishKind],
  )

  useEffect(() => {
    if (patch?.setStripeCount?.(params.zebraStripes)) invalidate()
  }, [patch, params.zebraStripes, invalidate])

  useEffect(() => {
    if (patch?.setBaseColor?.(params.baseColor)) invalidate()
  }, [patch, params.baseColor, invalidate])

  useEffect(() => {
    if (patch?.setCurvature?.(params.curvatureKind, params.curvatureRange)) invalidate()
  }, [patch, params.curvatureKind, params.curvatureRange, invalidate])

  useEffect(() => {
    if (patch?.setFinish?.(params.finish ?? null, params.mmPerUnit ?? 1)) invalidate()
  }, [patch, params.finish, params.mmPerUnit, invalidate])

  const materialRef = useRef<THREE.Material | null>(null)
  const installedRef = useRef<{ material: THREE.Material; patch: PartAnalysisPatch | null } | null>(null)
  // The attach callback stays stable across patch changes so React does not
  // detach and reattach the mesh on every mode switch; the effect below swaps
  // the program on the already-attached instance instead.
  const patchRef = useRef(patch)
  patchRef.current = patch

  const restore = useCallback((material: THREE.Material) => {
    // The material is leaving or recompiling; leave it in a state a recycled
    // instance would not paint with a stale program.
    material.onBeforeCompile = NO_PATCH as THREE.Material['onBeforeCompile']
    material.customProgramCacheKey = NO_KEY
  }, [])

  const install = useCallback((material: THREE.Material, nextPatch: PartAnalysisPatch | null) => {
    material.onBeforeCompile = nextPatch?.onBeforeCompile ?? (NO_PATCH as THREE.Material['onBeforeCompile'])
    material.customProgramCacheKey = nextPatch?.customProgramCacheKey ?? NO_KEY
    // three keeps the uniform list of the last *new* compile on the material
    // (WebGLRenderer.getProgram assigns materialProperties.uniforms only in the
    // else branch) and skips onBeforeCompile when the program cache already
    // holds the key. Swapping patches on one long-lived material therefore
    // leaves the new program's uniforms unregistered after an A -> B -> A
    // round trip: a float reads 0, and a sampler reads texture unit 0, which is
    // the environment map. Disposing drops the renderer's per-material
    // properties, so the next render takes the fresh-compile path and runs
    // onBeforeCompile again. The GLSL program itself stays in the shared
    // program cache only while another material still uses it; at zero users
    // three deletes it, so a toggle would recompile. The shader warm-up's live
    // materials are that other user, which is what keeps this a cache hit. A
    // DOM render (no R3F) hands the ref a plain element, which has no such
    // state.
    if (typeof material.dispose === 'function') material.dispose()
    material.needsUpdate = true
    installedRef.current = { material, patch: nextPatch }
    invalidate()
  }, [invalidate])

  const attachMaterial = useCallback((material: THREE.Material | null) => {
    const previous = materialRef.current
    if (previous === material) return
    if (previous) restore(previous)
    materialRef.current = material
    installedRef.current = null
    if (material) install(material, patchRef.current)
  }, [install, restore])

  useEffect(() => {
    const material = materialRef.current
    if (!material) return
    if (installedRef.current?.material === material && installedRef.current.patch === patch) return
    install(material, patch)
  }, [patch, install])

  useEffect(() => () => {
    if (materialRef.current) restore(materialRef.current)
    installedRef.current = null
  }, [restore])

  return { attachMaterial, patch }
}

export interface PartAnalysisMaterialAttachment {
  attachMaterial: (material: THREE.Material | null) => void
  patch: PartAnalysisPatch | null
}

/** The material name the components show: one place for the testable tag. */
export function analysisMaterialName(mode: PartAnalysisMode): string {
  if (mode === 'zebra') return 'zebra-material'
  if (mode === 'curvature') return 'curvature-material'
  return 'body-material'
}
