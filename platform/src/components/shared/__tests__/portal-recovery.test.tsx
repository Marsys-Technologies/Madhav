import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AdminError from '@/app/admin/error'
import SystemError from '@/app/cockpit/error'
import EntryError from '@/app/error'
import PreparationError from '@/app/clients/[id]/nirmana/error'
import PanchangError from '@/app/panchang/error'
import UnavailableReading from '@/app/share/[slug]/not-found'

afterEach(cleanup)
it.each([AdminError, SystemError, EntryError, PreparationError, PanchangError])('recovers a failed %s without disclosing server details', Boundary => {
  const retry = vi.fn()
  const reset = vi.fn()
  render(<Boundary unstable_retry={retry} reset={reset} error={new Error('internal message')} />)
  expect(screen.queryByText(/internal message/)).toBeNull()
  expect(screen.getByRole('alert')).toBeVisible()
  expect(screen.getByRole('link')).toHaveAttribute('href')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(retry).toHaveBeenCalledOnce()
  expect(reset).not.toHaveBeenCalled()
})
it('keeps an unavailable share neutral and provides a return route', () => {
  render(<UnavailableReading />)
  expect(screen.getByRole('alert')).toHaveTextContent('Check the link')
  expect(screen.getByRole('link')).toHaveAttribute('href', '/dashboard')
})
