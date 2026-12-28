import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { RosterStatsRibbon } from '@/components/dashboard/RosterStatsRibbon'

describe('RosterStatsRibbon', () => {
  it('reports the permitted population and zero preparing without a misleading shortcut', () => {
    render(<RosterStatsRibbon total={5} count={5} preparingCount={0} preparing={false} onToggle={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent('5 charts')
    expect(screen.getByText('Preparing now · 0')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('reports filtered scope, exposes selection and toggles the exact preparing predicate', () => {
    const toggle = vi.fn()
    render(<RosterStatsRibbon total={5} count={2} preparingCount={2} preparing onToggle={toggle} />)
    expect(screen.getByRole('status')).toHaveTextContent('2 of 5 charts')
    const shortcut = screen.getByRole('button', { name: 'Preparing now · 2' })
    expect(shortcut).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(shortcut)
    expect(toggle).toHaveBeenCalledOnce()
  })
})
