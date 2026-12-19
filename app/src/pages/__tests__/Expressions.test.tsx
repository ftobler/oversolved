import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import Expressions from '@/pages/Expressions'

describe('Expressions docs page', () => {
  it('states the bare-name syntax the report could not guess', () => {
    render(<Expressions />)
    expect(screen.getByRole('heading', { name: 'Expressions' })).toBeInTheDocument()
    const example = document.querySelector('.expressions-example')
    expect(example?.textContent).toContain('width * 2')
    expect(screen.getByText(/no prefix and no braces/i)).toBeInTheDocument()
  })

  it('names the report spellings that do not work', () => {
    render(<Expressions />)
    const mistakes = document.querySelector('.expressions-mistakes')
    expect(mistakes?.textContent).toContain('#var')
    expect(mistakes?.textContent).toContain('$var')
    expect(mistakes?.textContent).toContain('{var}')
  })

  it('explains that only expressions above the feature are visible', () => {
    render(<Expressions />)
    expect(screen.getByText(/defined below this feature/i)).toBeInTheDocument()
  })

  it('describes an expression feature and its Add Expression button', () => {
    render(<Expressions />)
    expect(screen.getByText(/An expression is a named value or formula/)).toBeInTheDocument()
    expect(screen.getByText('Add Expression', { selector: 'strong' })).toBeInTheDocument()
    expect(document.body.textContent ?? '').not.toMatch(/\bAdd Variable\b/i)
  })
})
