import { useId } from 'react'
import { OS_GLYPH_PATH, OS_VIEWBOX } from '@/components/brand/osGlyphs'
import { waveLift } from '@/components/brand/waveLift'
import './BrandMark.css'

// The brand study's values (brand/Brand.dc.html): the slash is the line through
// the mark's centre at -37.8 degrees, green above it, pink below.
export const BRAND_GREEN = '#81c784'
export const BRAND_PINK = '#f06292'
// The hover pair, revealed under the shutters: the two stops the text logo's
// hover gradient used, laid flat on the halves.
export const BRAND_GREEN_HOVER = '#c7c781'
export const BRAND_PINK_HOVER = '#dd62f0'
// The wave's ink: a grey just off the black page, so the unloaded part of the
// letters still reads as letters.
const WAVE_INK = '#34353B'
const SLASH = 'translate(100,100) rotate(-37.8)'

// The triangle-wave edge from the study: teeth 20 wide and 20 tall, its grey
// body filling everything above. waveLift.ts says how far progress lifts it.
const WAVE_PATH =
  'M-80,170 L-60,150 L-40,170 L-20,150 L0,170 L20,150 L40,170 L60,150 L80,170 L100,150 ' +
  'L120,170 L140,150 L160,170 L180,150 L200,170 L220,150 L240,170 L260,150 L280,170 ' +
  'L280,-300 L-80,-300 Z'

// useId yields characters (":", "«") that do not belong in a url(#...) fragment.
function useMaskId(prefix: string): string {
  return `${prefix}-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`
}

interface BrandMarkProps {
  className?: string
}

interface StaticBrandMarkProps extends BrandMarkProps {
  // Lay the hover colours under the halves, which then act as the study's two
  // shutters: hovering the closest `.brand-mark-host` slides them off.
  hover?: boolean
}

// The letters minus the slash, as one mask. A mask, not a clipPath: the layers
// inside are composited first and cut once, so the halves under the wave or
// the shutters cannot bleed through their antialiased edges as a coloured
// fringe (a clip is applied per layer, and the edge coverage stacks). The
// slash is cut out rather than painted, so it always shows the surface behind
// the mark, whatever its colour.
function LetterMask({ id }: { id: string }) {
  const [x, y, width, height] = OS_VIEWBOX.split(' ')
  return (
    <mask id={id} maskUnits="userSpaceOnUse" x={x} y={y} width={width} height={height}>
      <path d={OS_GLYPH_PATH} fill="#fff" />
      <g transform={SLASH}>
        <rect x="-250" y="-4" width="500" height="8" fill="#000" />
      </g>
    </mask>
  )
}

// The two halves. Their seam lies inside the cut, so it never shows.
function Halves() {
  return (
    <g transform={SLASH}>
      <rect x="-250" y="-300" width="500" height="300" fill={BRAND_GREEN} />
      <rect x="-250" y="0" width="500" height="300" fill={BRAND_PINK} />
    </g>
  )
}

// "Reveal: two shutters": the halves are shutters over the hover colours. The
// CSS transform sits on an inner group because a CSS transform on an SVG
// element replaces its transform attribute, which holds the slash rotation.
// Each shutter reaches the centre line, so at rest it covers the hover colour
// right into the cut and no edge of it lines up with the cut's edge.
function Shutters() {
  return (
    <>
      <g transform={SLASH}>
        <rect x="-250" y="-300" width="500" height="300" fill={BRAND_GREEN_HOVER} />
        <rect x="-250" y="0" width="500" height="300" fill={BRAND_PINK_HOVER} />
      </g>
      <g transform={SLASH}>
        <g className="brand-shutter brand-shutter-green">
          <rect x="-250" y="-300" width="500" height="300" fill={BRAND_GREEN} />
        </g>
        <g className="brand-shutter brand-shutter-pink">
          <rect x="-250" y="0" width="500" height="300" fill={BRAND_PINK} />
        </g>
      </g>
    </>
  )
}

/**
 * The OS mark, "Colour on black" variant: decorative, since every placement
 * carries the product name itself (the header logo's label).
 */
export function BrandMark({ className, hover = false }: StaticBrandMarkProps) {
  const mask = useMaskId('os-mark')
  return (
    <svg
      className={className ? `brand-mark ${className}` : 'brand-mark'}
      viewBox={OS_VIEWBOX}
      aria-hidden="true"
      focusable="false"
      data-testid="brand-mark"
    >
      <defs>
        <LetterMask id={mask} />
      </defs>
      <g mask={`url(#${mask})`}>{hover ? <Shutters /> : <Halves />}</g>
    </svg>
  )
}

interface MonoBrandMarkProps extends BrandMarkProps {
  // Lay the coloured halves under a white cover, which fades on hover so the
  // mark colours up instead of staying white.
  hover?: boolean
}

/**
 * The OS mark in one ink: the README's white twin, for a surface that is dark
 * whatever the OS colour scheme says (the welcome dialog). One plate cut by the
 * same letter mask, so the slash stays a hole and the surface shows through it.
 * With `hover`, the coloured halves sit under the white plate and the plate
 * fades away on hover.
 */
export function MonoBrandMark({ className, hover = false }: MonoBrandMarkProps) {
  const mask = useMaskId('os-mono')
  const [x, y, width, height] = OS_VIEWBOX.split(' ')
  return (
    <svg
      className={className ? `brand-mark ${className}` : 'brand-mark'}
      viewBox={OS_VIEWBOX}
      aria-hidden="true"
      focusable="false"
      data-testid="brand-mono-mark"
    >
      <defs>
        <LetterMask id={mask} />
      </defs>
      {hover ? (
        <g mask={`url(#${mask})`}>
          <Halves />
          <rect className="brand-mono-cover" x={x} y={y} width={width} height={height} fill="#fff" />
        </g>
      ) : (
        <rect x={x} y={y} width={width} height={height} fill="#fff" mask={`url(#${mask})`} />
      )}
    </svg>
  )
}

interface BrandLoadingMarkProps extends BrandMarkProps {
  // The load done, 0 to 1. It is the wave's height and nothing else moves it.
  progress: number
}

/**
 * The loading mark, "Loading: triangle wave", as a gauge: the grey wave sits
 * over the letters and its edge rises with `progress`, uncovering the colour
 * from the bottom. Only the teeth's sideways flow runs on its own, so a stage
 * without byte progress (compiling) still reads as alive.
 */
export function BrandLoadingMark({ className, progress }: BrandLoadingMarkProps) {
  const mask = useMaskId('os-wave')
  const lift = waveLift(progress)
  return (
    <svg
      className={className ? `brand-mark ${className}` : 'brand-mark'}
      viewBox={OS_VIEWBOX}
      aria-hidden="true"
      focusable="false"
      data-testid="brand-loading-mark"
    >
      <defs>
        <LetterMask id={mask} />
      </defs>
      <g mask={`url(#${mask})`}>
        <Halves />
        {/* A CSS transform, not the attribute, so the stylesheet can ease
            between progress reports; its px are the viewBox's units. */}
        <g
          className="brand-wave-rise"
          data-testid="brand-wave-rise"
          style={{ transform: `translateY(${-lift}px)` }}
        >
          <g className="brand-wave-flow">
            <path d={WAVE_PATH} fill={WAVE_INK} />
          </g>
        </g>
      </g>
    </svg>
  )
}
