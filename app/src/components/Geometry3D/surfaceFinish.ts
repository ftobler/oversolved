// Pure helpers for the per-body procedural surface finish. The stored value is
// optional on PartStyleEntry (absent means smooth); the shader only reads
// `kind`, `up` and the document's millimetre scale.
import type { Axis3, PartFinish } from '@/types/cad'

// The FDM layer height is millimetres, as are the textured grain cells.
export const FINISH_FDM_LAYER = '0.2'
export const FINISH_FDM_AMPLITUDE = '0.012'
export const FINISH_FDM_GROOVE_SHADE = '0.12'
export const FINISH_TEXTURED_CELL_1 = '0.6'
export const FINISH_TEXTURED_CELL_2 = '0.25'
export const FINISH_TEXTURED_AMPLITUDE_1 = '0.06'
export const FINISH_TEXTURED_AMPLITUDE_2 = '0.03'
export const FINISH_TEXTURED_PIT_SHADE = '0.06'
export const FINISH_STRENGTH = '0.55'
// A period spans about three pixels at the end of the fade; the derivative is
// unconditionally evaluated and the finish is a mask, never a branch.
export const FINISH_FADE_START = '0.15'
export const FINISH_FADE_END = '0.35'

export const FINISH_VERTEX_VARYING = 'varying vec3 vFinishPos;\n'
export const FINISH_VERTEX_ASSIGN = 'vFinishPos = transformed;'
export const FINISH_FRAGMENT_DECLARATIONS = 'varying vec3 vFinishPos;\n'
  + 'uniform vec3 uFinishUp;\n'
  + 'uniform float uMmPerUnit;\n'
  + 'uniform mat3 normalMatrix;\n'

/** The screen-fade mask: one octave or wave fades out once its period spans
 *  under about three pixels. `pixelSize` is `length(fwidth(p_mm))`. */
const FADE = (period: string) =>
  `1.0 - smoothstep( ${FINISH_FADE_START}, ${FINISH_FADE_END}, finishPixel / ${period} )`

// Textured finish: 3D gradient noise, quintic fade, analytic derivative, two
// octaves. The hash is integer-style mod 289 arithmetic over floor(p), so it
// stays precise at large coordinates; fract(sin(...)) would band there.
export const FINISH_TEXTURED_PARS_GLSL = `
float finishHash( float x, float y, float z ) {
  float h = mod( x, 289.0 );
  h = mod( ( h + y ) * 34.0 + 1.0, 289.0 );
  h = mod( ( h * 34.0 + 1.0 ) + z * 57.0, 289.0 );
  return mod( ( h + 13.0 ) * 34.0 + 1.0, 289.0 );
}
vec3 finishHashGrad( vec3 cell ) {
  float h1 = finishHash( cell.x, cell.y, cell.z );
  float h2 = finishHash( cell.z + 17.0, cell.x + 37.0, cell.y + 71.0 );
  vec3 g = vec3( mod( h1, 19.0 ), mod( floor( h1 / 19.0 ), 19.0 ), mod( h2, 19.0 ) ) - 9.0;
  return g / max( length( g ), 0.001 );
}
vec4 finishNoise( vec3 p ) {
  vec3 cell = floor( p );
  vec3 f = p - cell;
  vec3 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  vec3 du = 30.0 * f * f * ( 1.0 - f ) * ( 1.0 - f );
  float value = 0.0;
  vec3 grad = vec3( 0.0 );
  for ( int ix = 0; ix < 2; ix++ ) {
    for ( int iy = 0; iy < 2; iy++ ) {
      for ( int iz = 0; iz < 2; iz++ ) {
        vec3 o = vec3( float( ix ), float( iy ), float( iz ) );
        vec3 w3 = ( 1.0 - u ) + o * ( 2.0 * u - 1.0 );
        vec3 dw3 = du * ( 2.0 * o - 1.0 );
        float w = w3.x * w3.y * w3.z;
        vec3 dw = vec3( dw3.x * w3.y * w3.z, w3.x * dw3.y * w3.z, w3.x * w3.y * dw3.z );
        vec3 g = finishHashGrad( cell + o );
        vec3 d = f - o;
        float n = dot( g, d );
        value += w * n;
        grad += dw * n + w * g;
      }
    }
  }
  return vec4( value, grad );
}
`

export const FINISH_TEXTURED_GLSL = `
  vec3 finishP = vFinishPos * uMmPerUnit;
  float finishPixel = length( fwidth( finishP ) );
  vec4 finishN1 = finishNoise( finishP / ${FINISH_TEXTURED_CELL_1} );
  vec4 finishN2 = finishNoise( finishP / ${FINISH_TEXTURED_CELL_2} );
  float finishFade1 = ${FADE(FINISH_TEXTURED_CELL_1)};
  float finishFade2 = ${FADE(FINISH_TEXTURED_CELL_2)};
  float finishVisible = max( finishFade1, finishFade2 );
  float finishHeight = finishN1.x * finishFade1 + 0.5 * finishN2.x * finishFade2;
  vec3 finishG = ( ${FINISH_TEXTURED_AMPLITUDE_1} / ${FINISH_TEXTURED_CELL_1} ) * finishN1.yzw * finishFade1
    + ( ${FINISH_TEXTURED_AMPLITUDE_2} / ${FINISH_TEXTURED_CELL_2} ) * finishN2.yzw * finishFade2;
  vec3 finishTilt = normalMatrix * finishG;
  finishTilt -= dot( finishTilt, normal ) * normal;
  normal = normalize( normal - faceDirection * ${FINISH_STRENGTH} * finishTilt );
  diffuseColor.rgb *= 1.0 - ${FINISH_TEXTURED_PIT_SHADE} * finishVisible
    * ( 0.5 - 0.5 * clamp( finishHeight * 4.0, -1.0, 1.0 ) );
`

// FDM finish: layer planes perpendicular to the part axis `up`. A wave the
// gradient of `A sin(2 pi dot(p, up) / layer)`; faces perpendicular to `up`
// project the gradient onto their normal and stay plain, so top and bottom
// skins read smooth while walls show the layers.
export const FINISH_FDM_GLSL = `
  vec3 finishP = vFinishPos * uMmPerUnit;
  vec3 finishUp = normalize( uFinishUp );
  float finishWave = 6.28318530718 * dot( finishP, finishUp ) / ${FINISH_FDM_LAYER};
  float finishPixel = length( fwidth( finishP ) );
  float finishVisible = ${FADE(FINISH_FDM_LAYER)};
  vec3 finishG = ${FINISH_FDM_AMPLITUDE} * ( 6.28318530718 / ${FINISH_FDM_LAYER} ) * cos( finishWave ) * finishUp;
  vec3 finishTilt = normalMatrix * finishG;
  finishTilt -= dot( finishTilt, normal ) * normal;
  normal = normalize( normal - faceDirection * ${FINISH_STRENGTH} * finishVisible * finishTilt );
  diffuseColor.rgb *= 1.0 - ${FINISH_FDM_GROOVE_SHADE} * finishVisible * ( 0.5 - 0.5 * cos( finishWave ) );
`

/** The menu label for a stored finish; null or absent is Smooth. */
export function finishLabel(finish: PartFinish | null | undefined): string {
  if (finish === null || finish === undefined) return 'Smooth'
  if (finish.kind === 'textured') return 'Textured'
  return `FDM, ${finish.up.toUpperCase()} up`
}

/** The unit axis an FDM build direction names. */
export function finishUpVector(up: Axis3): [number, number, number] {
  if (up === 'x') return [1, 0, 0]
  if (up === 'y') return [0, 1, 0]
  return [0, 0, 1]
}

/** The compile-time program key for a finish (one program per kind). */
export function finishKey(finish: PartFinish | null | undefined): string {
  if (finish === null || finish === undefined) return ''
  return finish.kind === 'textured' ? 'finish:textured' : 'finish:fdm'
}
