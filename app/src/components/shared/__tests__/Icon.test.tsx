// <Icon> draws a generated SVG as the mask of a currentColor span (the Lit
// study's icon tint). jsdom applies no stylesheet, so these pin the markup: the
// URL rides on --icon-url, the caller's class is kept for its sizing rules, and
// the accessibility split between decorative and standalone icons.
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Icon } from '@/components/shared/Icon'
import { iconMaskSrc, iconMaskUrl } from '@/components/shared/iconMask'
import okIcon from '@/assets/icons/dialog-ok.svg'

describe('Icon', () => {
  it('carries the icon URL as the mask property, quoted', () => {
    const { container } = render(<Icon src={okIcon} />)
    const span = container.querySelector('span') as HTMLElement
    expect(span.style.getPropertyValue('--icon-url')).toBe(iconMaskUrl(okIcon))
    expect(iconMaskSrc(span)).toBe(okIcon)
  })

  it('quotes a URL with a double quote in it so the url() token survives', () => {
    expect(iconMaskUrl('data:image/svg+xml,<svg a="b"/>')).toBe('url("data:image/svg+xml,<svg a=%22b%22/>")')
  })

  it('keeps the caller class beside the shared one', () => {
    const { container } = render(<Icon src={okIcon} className="feature-icon" />)
    const span = container.querySelector('span') as HTMLElement
    expect(span.className).toBe('icon feature-icon')
  })

  it('is decorative without a label', () => {
    const { container } = render(<Icon src={okIcon} />)
    const span = container.querySelector('span') as HTMLElement
    expect(span.getAttribute('aria-hidden')).toBe('true')
    expect(span.getAttribute('role')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('names a standalone icon as an image, so an icon-only button keeps its name', () => {
    render(<button><Icon src={okIcon} label="OK" /></button>)
    const image = screen.getByRole('img', { name: 'OK' })
    expect(image.getAttribute('aria-hidden')).toBeNull()
    expect(screen.getByRole('button', { name: 'OK' })).toBeInTheDocument()
  })

  it('sizes by prop for callers that sized the old <img> by attribute', () => {
    const { container } = render(<Icon src={okIcon} size={14} />)
    const span = container.querySelector('span') as HTMLElement
    expect(span.style.width).toBe('14px')
    expect(span.style.height).toBe('14px')
  })

  it('paints nothing without a URL instead of a solid colour square', () => {
    const { container } = render(<Icon src={undefined} />)
    const span = container.querySelector('span') as HTMLElement
    expect(span.style.getPropertyValue('--icon-url')).toBe('')
    expect(span.style.visibility).toBe('hidden')
  })
})
