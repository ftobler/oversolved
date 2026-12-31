import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Icons from '@/pages/Icons'
import { appFamily, appIcons, groupByFamily, matchIcons, type IconFile } from '@/pages/icons/iconFiles'

// The docs icon catalogue is how an icon designer checks a generator change
// (`just icons`, then /docs/icons?q=<name>). These pin that it lists exactly the
// generator's output, that the name filter and the URL agree, and that each
// card is addressable by name for a one-card screenshot.

const ICON_DIR = join(__dirname, '..', '..', 'assets', 'icons')

const file = (name: string): IconFile => ({ name, url: `/${name}.svg`, family: appFamily(name) })

describe('iconFiles', () => {
  it('lists every SVG the generator wrote, and nothing else', () => {
    const onDisk = readdirSync(ICON_DIR).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)).sort()
    expect(appIcons.map((i) => i.name)).toEqual(onDisk)
  })

  it('takes the family from the name before the first dash', () => {
    expect(appFamily('feature-fillet')).toBe('feature')
    expect(appFamily('constraint-line-swap')).toBe('constraint')
    expect(appFamily('drawing')).toBe('drawing')
  })

  it('filters case-insensitively and needs every word', () => {
    const icons = [file('feature-fillet'), file('toolbar-line'), file('feature-extrude')]
    expect(matchIcons(icons, 'FILLET').map((i) => i.name)).toEqual(['feature-fillet'])
    expect(matchIcons(icons, 'feature ext').map((i) => i.name)).toEqual(['feature-extrude'])
    expect(matchIcons(icons, '  ')).toHaveLength(3)
  })

  it('groups by family in order of first appearance', () => {
    const groups = groupByFamily([file('feature-a'), file('toolbar-b'), file('feature-c')])
    expect(groups.map(([family, list]) => [family, list.length])).toEqual([['feature', 2], ['toolbar', 1]])
  })
})

describe('Icons page', () => {
  it('shows the icons the URL filter names, each as an addressable card', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/docs/icons?q=feature-fillet']}>
        <Icons />
      </MemoryRouter>,
    )
    expect(container.querySelectorAll('[data-icon]')).toHaveLength(1)
    expect(container.querySelector('[data-icon="feature-fillet"]')).not.toBeNull()
    expect(screen.getByText(`1 of ${appIcons.length}`)).toBeTruthy()
  })

  it('narrows the cards as the filter is typed', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/docs/icons']}>
        <Icons />
      </MemoryRouter>,
    )
    expect(container.querySelectorAll('[data-icon]')).toHaveLength(appIcons.length)
    fireEvent.change(screen.getByPlaceholderText('Filter by name'), { target: { value: 'toolbar-line' } })
    expect([...container.querySelectorAll('[data-icon]')].map((n) => n.getAttribute('data-icon'))).toEqual(['toolbar-line'])
  })

  it('has no study comparison view', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/docs/icons?study=1']}>
        <Icons />
      </MemoryRouter>,
    )
    expect(screen.queryByText(/Designer's take/i)).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(container.querySelectorAll('[data-icon]')).toHaveLength(appIcons.length)
  })
})
