import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import Login from '../page'
import { RecoveryForm } from '@/components/auth/ForgotPasswordModal'
import { RequestAccessForm } from '@/components/auth/RequestAccessModal'

const { push, logout, login } = vi.hoisted(() => ({
  push: vi.fn(),
  logout: vi.fn(async () => {}),
  login: vi.fn(async () => ({ user: { getIdToken: async () => 'fixture' } })),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }))
vi.mock('@/lib/firebase/client', () => ({ auth: { signOut: logout } }))
vi.mock('firebase/auth', () => ({ signInWithEmailAndPassword: login }))

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/login')
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function fill() {
  render(<Login />)
  fireEvent.change(screen.getByLabelText('Username'), {target:{value:'example'}})
  fireEvent.change(screen.getByLabelText('Password'), {target:{value:'test-only'}})
}

it('preserves an active method and clears and masks secrets on a real mode change', () => {
  fill()
  fireEvent.click(screen.getByRole('button', {name:'Show password'}))
  fireEvent.click(screen.getByRole('button', {name:'Username'}))
  expect(screen.getByLabelText('Username')).toHaveValue('example')
  fireEvent.click(screen.getByRole('button', {name:'Email'}))
  expect(screen.getByLabelText('Password')).toHaveValue('')
  expect(screen.getByLabelText('Password')).toHaveAttribute('type','password')
  expect(screen.getByRole('link',{name:'Forgotten password'})).toHaveAttribute('href','/login/recovery?mode=email')
  expect(location.search).toBe('?mode=email')
  cleanup()
  for (const form of [<RecoveryForm key="recover"/>, <RequestAccessForm key="request"/>]) {
    render(form)
    expect(screen.getByRole('link',{name:/Back to sign in/})).toHaveAttribute('href','/login?mode=email')
    cleanup()
  }
  render(<Login/>)
  expect(screen.getByLabelText('Email')).toHaveValue('')
})

it.each([[404,/Check your sign-in details/],[429,/Too many/],[503,/connection/],[0,/connection/]] as const)(
  'handles username resolution %s without leaking identities', async (status, message) => {
    vi.stubGlobal('fetch',vi.fn(async () => {if (!status) throw new TypeError('network'); return {ok:false,status}}))
    fill()
    fireEvent.submit(screen.getByRole('form'))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button',{name:'Sign in'})).toBeEnabled()
    expect(login).not.toHaveBeenCalled()
  }
)

it.each(['missing-response','malformed','pending'])('cleans up after failed session creation (%s)', async (kind) => {
  vi.stubGlobal('fetch',vi.fn(async () => {
    if (kind === 'missing-response') throw new TypeError('network')
    return {ok:kind==='malformed', json:async()=>kind==='pending'?{error:{detail:'account_pending'}}:{}}
  }))
  window.history.replaceState(null,'','/login?mode=email')
  render(<Login/>)
  fireEvent.change(screen.getByLabelText('Email'),{target:{value:'synthetic@example.invalid'}})
  fireEvent.change(screen.getByLabelText('Password'),{target:{value:'test-only'}})
  fireEvent.submit(screen.getByRole('form'))
  fireEvent.submit(screen.getByRole('form'))
  expect(await screen.findByRole('alert')).toHaveTextContent(kind==='pending'?/approval/:/confirm your session/)
  await waitFor(()=>expect(logout).toHaveBeenCalledTimes(1))
  expect(login).toHaveBeenCalledTimes(1)
  expect(push).not.toHaveBeenCalled()
})

it.each([
  ['auth/invalid-credential', /Check your sign-in details/],
  ['auth/user-not-found', /Check your sign-in details/],
  ['auth/too-many-requests', /Too many attempts/],
  ['auth/network-request-failed', /connection/],
] as const)('can retry %s once without disclosing an account', async (code, message) => {
  const fetcher = vi.fn(async (url: string) => ({ ok: true, json: async () =>
    url.endsWith('session') ? { ok: true } : { email: 'demo@example.invalid' } }))
  vi.stubGlobal('fetch', fetcher)
  login.mockRejectedValueOnce({ code })
  fill()
  const form = screen.getByRole('form')
  fireEvent.submit(form)
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(screen.getByRole('alert')).not.toHaveTextContent('example')
  fireEvent.submit(form)
  expect(screen.getByRole('button', { name: 'Show password' })).toBeDisabled()
  fireEvent.submit(form)
  await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('session'))).toHaveLength(1)
  expect(login).toHaveBeenCalledTimes(2)
})
