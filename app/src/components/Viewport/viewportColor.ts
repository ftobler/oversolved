// The colour model of the part viewport canvas: the page colour behind it, the
// output transform its shader applies, and what a resolved MSAA pixel presents
// as. The beauty target is cleared to the inverse of the output transform at
// the CSS background, so the canvas paints that background itself and every
// edge pixel is one opaque layer instead of a coverage mix the output shader
// cannot undo. Keeping the transform here lets a test run a pixel through it
// without a GPU.
//
// The port is ACES plus the sRGB OETF because that is what the app renders
// through (R3F's defaults, which the presenter's OutputPass mirrors). A change
// to the renderer's tone mapping or output colour space invalidates the
// inverse and has to change this module with it.
//
// The background model is grey. The ACES matrices preserve the neutral axis, so
// one channel carries it; the tests still check all three channels. The marks
// section below is the one coloured use: the transform run backwards.

// The outer R3F `Canvas` div of both viewports paints this (their CANVAS_STYLE).
// The part presenter clears its opaque beauty target to the same colour, so the
// part canvas paints it itself. The assembly canvas (no presenter) has it as its
// scene background. The thumbnail capture stays transparent in both for its
// empty-frame alpha check.
export const VIEWPORT_BACKGROUND_CSS = '#0b0b0b'

export const VIEWPORT_BACKGROUND_SRGB = parseInt(VIEWPORT_BACKGROUND_CSS.slice(1, 3), 16) / 255

export type Rgb = readonly [number, number, number]

// GLSL's mat3 lists its columns, and these are three's ACESInputMat and
// ACESOutputMat exactly as `tonemapping_pars_fragment.glsl.js` declares them.
type Mat3 = readonly [Rgb, Rgb, Rgb]

const ACES_INPUT: Mat3 = [
  [0.59719, 0.07600, 0.02840],
  [0.35458, 0.90834, 0.13383],
  [0.04823, 0.01566, 0.83777],
]

const ACES_OUTPUT: Mat3 = [
  [1.60475, -0.10208, -0.00327],
  [-0.53108, 1.10813, -0.07276],
  [-0.07367, -0.00605, 1.07602],
]

const rgb = (r: number, g: number, b: number): Rgb => [r, g, b]

function multiply(m: Mat3, v: Rgb): Rgb {
  return rgb(
    m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2],
    m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2],
    m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2],
  )
}

// RRTAndODTFit and the sRGB OETF's constants, not 2.4: the shader uses 0.41666.
const rrtAndOdt = (v: number) => (v * (v + 0.0245786) - 0.000090537)
  / (v * (0.983729 * v + 0.4329510) + 0.238081)

const srgbOetf = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 0.41666) - 0.055)

/**
 * The sRGB 0..1 colour the output pass draws for a linear colour: three's
 * ACESFilmicToneMapping at `exposure`, then the sRGB OETF. This mirrors
 * OutputShader plus PREMULTIPLIED_OUTPUT_FRAGMENT, whose divide and re-multiply
 * do nothing to an opaque texel.
 */
export function outputSrgb(linear: Rgb, exposure = 1): Rgb {
  const scale = exposure / 0.6
  const aces = multiply(ACES_INPUT, rgb(linear[0] * scale, linear[1] * scale, linear[2] * scale))
  const mapped = multiply(ACES_OUTPUT, rgb(rrtAndOdt(aces[0]), rrtAndOdt(aces[1]), rrtAndOdt(aces[2])))
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return rgb(srgbOetf(clamp(mapped[0])), srgbOetf(clamp(mapped[1])), srgbOetf(clamp(mapped[2])))
}

// ─── marks drawn as authored ───
// A selection mark must show its token exactly, as the chip beside it does in
// CSS. A material's `toneMapped={false}` cannot say that in the part viewport:
// the scene renders into the presenter's target, where three tone-maps no
// material, and the output pass then tone-maps the whole frame. So the mark is
// handed the linear colour the output transform carries onto the token, which
// holds in both viewports because the assembly's per-material chain is the same
// ACES + sRGB at the same exposure. The values leave 0..1 (a saturated token
// needs a channel above 1 or below 0), which the half-float target and a direct
// draw both keep; the 8-bit fallback target clamps them and shows a paler mark.

const transpose = (m: Mat3): Mat3 => [
  rgb(m[0][0], m[1][0], m[2][0]),
  rgb(m[0][1], m[1][1], m[2][1]),
  rgb(m[0][2], m[1][2], m[2][2]),
]

function inverse(m: Mat3): Mat3 {
  // Row-major cofactors of the column-major matrix, then back to columns.
  const [[a, b, c], [d, e, f], [g, h, i]] = transpose(m)
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  return transpose([
    rgb((e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det),
    rgb((f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det),
    rgb((d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det),
  ])
}

const ACES_INPUT_INVERSE = inverse(ACES_INPUT)
const ACES_OUTPUT_INVERSE = inverse(ACES_OUTPUT)

// RRTAndODTFit solved for its input: the fit is a ratio of two quadratics, so
// y = fit(v) is one quadratic in v whose larger root is the positive branch.
function rrtAndOdtInverse(y: number): number {
  const a = 1 - 0.983729 * y
  const b = 0.0245786 - 0.4329510 * y
  const c = -(0.000090537 + 0.238081 * y)
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a)
}

const srgbOetfInverse = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 1 / 0.41666))

/**
 * The linear colour `outputSrgb` draws as `srgb` at `exposure`: its exact
 * inverse, for every colour whose tone-mapped value stays below the fit's
 * asymptote (every token: white needs about 15).
 */
export function linearForOutput(srgb: Rgb, exposure = 1): Rgb {
  const mapped = multiply(ACES_OUTPUT_INVERSE, rgb(srgbOetfInverse(srgb[0]), srgbOetfInverse(srgb[1]), srgbOetfInverse(srgb[2])))
  const aces = multiply(ACES_INPUT_INVERSE, rgb(rrtAndOdtInverse(mapped[0]), rrtAndOdtInverse(mapped[1]), rrtAndOdtInverse(mapped[2])))
  const scale = 0.6 / Math.max(exposure, 1e-6)
  return rgb(aces[0] * scale, aces[1] * scale, aces[2] * scale)
}

/** A `#rrggbb` token as sRGB 0..1. */
export function hexSrgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

// ACES is monotonic on positive input, so bisection finds the one linear value
// whose encoded output is the background. 48 steps land on a float64 exactly.
function inverseBackground(): number {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2
    if (outputSrgb(rgb(mid, mid, mid))[1] < VIEWPORT_BACKGROUND_SRGB) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

// The 8-bit fallback target (no EXT_color_buffer_float) quantises this clear to
// 3/255 linear; it still encodes to the background within one output level.
export const VIEWPORT_BACKGROUND_LINEAR = inverseBackground()

/**
 * The beauty target's clear at the renderer's current exposure. Exposure scales
 * the ACES input, so its inverse divides straight back out; the Brightness row
 * moves the exposure at runtime and a fixed constant would leave the canvas
 * darker or brighter than the page around it after a slider move.
 */
export function backgroundLinearForExposure(exposure: number): number {
  return VIEWPORT_BACKGROUND_LINEAR / Math.max(exposure, 1e-6)
}

/** A premultiplied MSAA sample: the colour the fragment shader left times its coverage. */
export interface PremultipliedSample {
  rgb: number
  alpha: number
}

const over = (src: PremultipliedSample, dst: PremultipliedSample): PremultipliedSample => ({
  rgb: src.rgb + dst.rgb * (1 - src.alpha),
  alpha: src.alpha + dst.alpha * (1 - src.alpha),
})

/**
 * What one resolved pixel presents as, in sRGB 0..1: each sample composites over
 * the target's clear, the resolve averages them, the output shader divides the
 * coverage out, tone-maps, encodes and multiplies it back, and the browser
 * composites the canvas over the CSS background.
 *
 * Over a transparent clear a pixel holding a line sample and a fill sample
 * overshoots both neighbours; over an opaque clear it lands between them. That
 * is the whole reason the beauty target is opaque.
 */
export function presentedEdge(
  samples: readonly PremultipliedSample[],
  clear: PremultipliedSample,
  exposure = 1,
): number {
  const resolved = samples.map(s => over(s, clear))
  const alpha = resolved.reduce((sum, s) => sum + s.alpha, 0) / resolved.length
  const rgbMean = resolved.reduce((sum, s) => sum + s.rgb, 0) / resolved.length
  const color = alpha > 0 ? rgbMean / alpha : 0
  const encoded = outputSrgb(rgb(color, color, color), exposure)[0]
  return encoded * alpha + VIEWPORT_BACKGROUND_SRGB * (1 - alpha)
}
