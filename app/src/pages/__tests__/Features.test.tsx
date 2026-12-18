import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import Features from '@/pages/Features'
import { QUICK_DOCS } from '@/registry/featureQuickDocs'

describe('Docs Features page', () => {
  it('lists the wrap entry from the shared quick-doc table', () => {
    render(<Features />)
    const doc = QUICK_DOCS.wrap
    expect(screen.getByRole('heading', { name: 'wrap' })).toBeInTheDocument()
    expect(screen.getByText(doc.summary)).toBeInTheDocument()
    for (const step of doc.steps) expect(screen.getByText(step)).toBeInTheDocument()
  })
})
