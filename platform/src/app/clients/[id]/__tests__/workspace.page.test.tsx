/**
 * /clients/[id] — Jātaka chart workspace (Jātaka chart workspace, Task 3).
 *
 * Access control + composition contract: shared readiness (never
 * pyramid_layers), D1 from this chart's own L1 rows (never the canonical
 * snapshot), permission-aware capability deck, reviewed service summaries without recent conversations.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

vi.mock('server-only', () => ({}))

const { mockQuery, mockResolveAccess, mockRedirect, mockReadinessMap, mockWorkspaceSummary } =
  vi.hoisted(() => ({
    mockQuery: vi.fn(),
    mockResolveAccess: vi.fn(),
    mockRedirect: vi.fn(() => {
      throw new Error('NEXT_REDIRECT')
    }),
    mockReadinessMap: vi.fn(),
    mockWorkspaceSummary: vi.fn(),
  }))

vi.mock('@/lib/db/client', () => ({ query: mockQuery }))
vi.mock('@/lib/auth/chart-page-guard', () => ({ resolveChartPageAccess: mockResolveAccess }))
vi.mock('next/navigation', () => ({
  redirect: mockRedirect,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/lib/charts/readiness', () => ({
  getChartReadinessMap: mockReadinessMap,
  emptyChartReadiness: () => readinessFixture('not-built'),
  isDerivedChartReady: (r: { state: string }) => r.state === 'ready',
}))
vi.mock('@/lib/charts/workspaceSummary', () => ({ getChartWorkspaceSummary: mockWorkspaceSummary }))
vi.mock('@/components/sharing/SharingPanel', () => ({ SharingPanel: () => null }))
vi.mock('@/components/dialogs/DeleteChartDialog', () => ({ DeleteChartDialog: () => null }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>{children}</a>
  ),
}))

const TEST_CHART_ID = 'test-chart'

function readinessFixture(state: string, ganita: 'lit' | 'dim' = 'dim') {
  return {
    state,
    percent: state === 'ready' ? 100 : 0,
    label: state,
    layerPips: [
      { layer: 'brahmagyan', state: 'lit' },
      { layer: 'ganita', state: ganita },
      { layer: 'bodha', state: 'dim' },
      { layer: 'kala', state: 'dim' },
      { layer: 'phala', state: 'dim' },
      { layer: 'mimamsa', state: 'dim' },
    ],
    lastActivity: null,
    activeRunId: null,
    latestRunId: null,
    latestError: null,
  }
}

const EMPTY_SUMMARY = {
  d1: {
    chartId: TEST_CHART_ID,
    lagnaSign: '',
    lagnaDegreeDms: '',
    houses: Array.from({ length: 12 }, (_, i) => ({ house: i + 1, sign: '', planets: [] })),
    topYogas: [],
    currentDasha: null,
    isEmpty: true,
  },
  currentDasha: null,
  confirmedYogas: [],
  flags: [],
}

const CHART_ROW = {
  id: TEST_CHART_ID,
  name: 'Test Native',
  birth_date: '1990-01-02',
  birth_time: '06:30:00',
  birth_place: 'Puri',
  timezone_id: 'Asia/Kolkata',
  owner_id: 'owner-uid',
  client_id: 'owner-uid',
}

function setAccess(permission: 'all' | 'view' | 'deny', role: 'super_admin' | 'guest' = 'guest') {
  mockResolveAccess.mockResolvedValue({ user: { uid: 'viewer-uid' }, role, permission, canBuild: permission === 'all' })
}

function setReadiness(state: string, ganita: 'lit' | 'dim' = 'dim') {
  mockReadinessMap.mockResolvedValue(new Map([[TEST_CHART_ID, readinessFixture(state, ganita)]]))
}

function setQueries(conversations: unknown[] = []) {
  mockQuery.mockImplementation(async (sql?: string) => {
    if (typeof sql !== 'string') return { rows: [] }
    if (sql.includes('FROM charts')) return { rows: [CHART_ROW] }
    if (sql.includes('FROM conversations')) return { rows: conversations }
    return { rows: [] }
  })
}

async function renderPage() {
  const { default: ClientPage } = await import('../page')
  const jsx = await ClientPage({ params: Promise.resolve({ id: TEST_CHART_ID }) })
  const { container } = render(jsx)
  return { html: container.innerHTML, doc: document }
}

const byTestId = (doc: Document, id: string) => doc.querySelector(`[data-testid="${id}"]`)

beforeEach(() => {
  cleanup()
  mockQuery.mockReset()
  mockResolveAccess.mockReset()
  mockRedirect.mockClear()
  mockReadinessMap.mockReset()
  mockWorkspaceSummary.mockReset()
  mockWorkspaceSummary.mockResolvedValue(EMPTY_SUMMARY)
  setReadiness('ready', 'lit')
  setQueries()
})

describe('clients/[id] workspace — access control', () => {
  it('redirects to /login when no session', async () => {
    mockResolveAccess.mockResolvedValue(null)
    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/login')
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockReadinessMap).not.toHaveBeenCalled()
    expect(mockWorkspaceSummary).not.toHaveBeenCalled()
  })

  it('redirects a caller without access to /dashboard', async () => {
    setAccess('deny')
    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/dashboard')
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockReadinessMap).not.toHaveBeenCalled()
    expect(mockWorkspaceSummary).not.toHaveBeenCalled()
  })

  it('redirects when an authorized chart disappears before the identity read', async () => {
    setAccess('all')
    mockQuery.mockResolvedValueOnce({ rows: [] })

    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/dashboard')
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(mockReadinessMap).not.toHaveBeenCalled()
    expect(mockWorkspaceSummary).not.toHaveBeenCalled()
  })

  it('propagates an identity query failure before loading any other chart data', async () => {
    setAccess('all')
    const failure = new Error('Chart identity unavailable')
    mockQuery.mockRejectedValueOnce(failure)

    await expect(renderPage()).rejects.toBe(failure)
    expect(mockRedirect).not.toHaveBeenCalled()
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(mockReadinessMap).not.toHaveBeenCalled()
    expect(mockWorkspaceSummary).not.toHaveBeenCalled()
  })

  it.each([
    ['owner', 'all', 'guest'],
    ['super admin', 'all', 'super_admin'],
    ['view grantee', 'view', 'guest'],
  ] as const)('reads the authorized chart for a %s before loading its data', async (_actor, permission, role) => {
    setAccess(permission, role)
    mockQuery.mockImplementationOnce(async () => {
      await Promise.resolve()
      expect(mockQuery).toHaveBeenCalledTimes(1)
      expect(mockReadinessMap).not.toHaveBeenCalled()
      expect(mockWorkspaceSummary).not.toHaveBeenCalled()
      return { rows: [CHART_ROW] }
    })

    const { doc } = await renderPage()
    expect(mockResolveAccess).toHaveBeenCalledExactlyOnceWith(TEST_CHART_ID)
    expect(mockResolveAccess).toHaveBeenCalledBefore(mockQuery)
    expect(mockQuery).toHaveBeenNthCalledWith(
      1,
      'SELECT id,name,birth_date::text,birth_time::text,birth_place,timezone_id,ayanamsa FROM charts WHERE id=$1',
      [TEST_CHART_ID],
    )
    expect(mockQuery.mock.calls.map(([, args]) => args)).toEqual([
      [TEST_CHART_ID],
      [TEST_CHART_ID, 'lahiri_chitrapaksha'],
      [TEST_CHART_ID],
    ])
    expect(mockReadinessMap).toHaveBeenCalledExactlyOnceWith([TEST_CHART_ID])
    expect(mockWorkspaceSummary).toHaveBeenCalledExactlyOnceWith(TEST_CHART_ID, 'lahiri_chitrapaksha')
    expect(doc.querySelector('.j1-chart-info h2')?.textContent).toBe(CHART_ROW.name)
  })

  it('a view grantee gets Paripraśna and Pañcāṅga but no Nirmāṇa and no secondary actions', async () => {
    setAccess('view')
    const { doc } = await renderPage()
    expect(byTestId(doc, 'build-room-card')).toBeNull()
    expect(byTestId(doc, 'consult-room-card')).not.toBeNull()
    expect(byTestId(doc, 'panchang-room-card')).not.toBeNull()
    expect(doc.querySelector('[data-permission="view"]')).not.toBeNull()
    expect(doc.body.textContent).not.toMatch(/Chart actions/)
  })

  it('an owner gets Nirmāṇa and the chart actions control', async () => {
    setAccess('all')
    const { doc } = await renderPage()
    expect(byTestId(doc, 'build-room-card')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}/nirmana`)
    expect(doc.body.textContent).toMatch(/Chart actions/)
  })
})

describe('clients/[id] workspace — composition', () => {
  it('reads readiness from the shared resolver and never queries pyramid_layers', async () => {
    setAccess('all')
    const { doc } = await renderPage()
    expect(mockReadinessMap).toHaveBeenCalledWith([TEST_CHART_ID])
    expect(byTestId(doc, 'chart-readiness-band')).not.toBeNull()
    for (const [sql] of mockQuery.mock.calls) {
      if (typeof sql === 'string') expect(sql).not.toMatch(/pyramid_layers/)
    }
  })

  it('renders D1 from this chart’s own summary — never the canonical snapshot', async () => {
    setAccess('all')
    const { doc } = await renderPage()
    expect(mockWorkspaceSummary).toHaveBeenCalledWith(TEST_CHART_ID, 'lahiri_chitrapaksha')
    expect(byTestId(doc, 'varga-chart')).not.toBeNull()
  })

  it('places identity, readiness and available actions together before the D1 controls', async () => {
    setAccess('all')
    const { doc, html } = await renderPage()
    expect(doc.querySelector('a[href="/dashboard"]')?.textContent).toContain('Back to results')
    expect(html.indexOf('Test Native')).toBeLessThan(html.indexOf('data-testid="chart-readiness-band"'))
    expect(html.indexOf('data-testid="chart-readiness-band"')).toBeLessThan(html.indexOf('data-testid="consult-room-card"'))
    expect(html.indexOf('data-testid="consult-room-card"')).toBeLessThan(html.indexOf('data-testid="varga-chart"'))
    expect(byTestId(doc, 'consult-room-card')?.getAttribute('aria-describedby')).toBe('consultation-availability')
    expect(doc.querySelector('#consultation-availability')?.textContent).toMatch(/depends on your question/)
    expect(byTestId(doc, 'varga-chart')?.querySelector('input[type="range"]')).not.toBeNull()
    expect(doc.querySelector('h1')?.textContent).toBe('Jātaka DarśanaChart Overview')
    expect(doc.querySelector('.j1-chart-info h2')?.textContent).toBe('Test Native')
    expect(doc.body.textContent).toMatch(/06:30 Asia\/Kolkata/)
    expect(doc.body.textContent).toMatch(/Puri/)
  })

  it.each([
    ['all', 'super_admin', 6],
    ['all', 'guest', 6],
    ['view', 'guest', 5],
  ] as const)('keeps blocked readings separate from preparation rights for %s', async (permission, role, links) => {
    setAccess(permission, role)
    mockReadinessMap.mockResolvedValue(new Map([[TEST_CHART_ID, {
      ...readinessFixture('failed'), preparationDataUnavailable: true, latestAttemptState: 'completed',
    }]]))
    const { doc, html } = await renderPage()
    expect(doc.querySelector('#consultation-availability')?.textContent).toContain('New readings are paused')
    expect(byTestId(doc, 'consult-room-card')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}/pariprashna`)
    const nav = doc.querySelector('nav[aria-label="Chart workspace"]')
    expect(nav?.querySelectorAll('a')).toHaveLength(links + 1)
    expect(nav?.querySelector(`a[href="/clients/${TEST_CHART_ID}/pratikruti"]`)).not.toBeNull()
    expect(nav?.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}`)
    expect(html.includes('View preparation details')).toBe(links === 6)
    expect(html.includes('Ask the chart owner')).toBe(links === 5)
    if (links === 5) expect(html).not.toMatch(/nirmana/i)
  })

  it('omits recent conversations and does not fetch them', async () => {
    setAccess('all')
    const { doc } = await renderPage()
    expect(mockQuery.mock.calls.some(([sql]) => typeof sql === 'string' && sql.includes('FROM conversations'))).toBe(false)
    expect(doc.body.textContent).not.toMatch(/recent conversations/i)
    expect(doc.querySelector(`a[href="/clients/${TEST_CHART_ID}/samiksha"]`)).not.toBeNull()
    expect(doc.querySelector(`a[href="/clients/${TEST_CHART_ID}/timeline"]`)).not.toBeNull()
    // Reports is still in discovery. Its bookmark is supported separately.
    expect(doc.querySelector(`a[href="/clients/${TEST_CHART_ID}/reports"]`)).toBeNull()
  })

  it.each([
    ['building', 'dim'],
    ['needs-rebuild', 'dim'],
    ['failed', 'lit'],
    ['partially-built', 'lit'],
    ['not-built', 'dim'],
    ['ready', 'lit'],
  ] as const)('readiness %s (Gaṇita %s) preserves service links', async (state, ganita) => {
    setAccess('all')
    setReadiness(state, ganita)
    const { doc } = await renderPage()
    expect(byTestId(doc, 'consult-room-card')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}/pariprashna`)
    expect(byTestId(doc, 'panchang-room-card')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}/panchang`)
    // Nirmāṇa stays reachable so the owner can inspect or retry any build.
    expect(byTestId(doc, 'build-room-card')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}/nirmana`)
  })

  it('keeps Paripraśna linked during recomputation while the readiness band remains visible', async () => {
    setAccess('all')
    setReadiness('needs-rebuild')
    const { doc } = await renderPage()
    expect(byTestId(doc, 'consult-room-card')?.getAttribute('href')).toBe(`/clients/${TEST_CHART_ID}/pariprashna`)
    expect(byTestId(doc, 'chart-readiness-band')).not.toBeNull()
  })

  it('does not render the disabled Timeline placeholder or an invented daśā/yoga claim', async () => {
    setAccess('all')
    const { doc } = await renderPage()
    expect(doc.body.textContent).not.toMatch(/timeline room/i)
    expect(doc.body.textContent).not.toMatch(/Kalpadruma|Mercury/)
    expect(doc.body.textContent).toMatch(/Current daśā[\s\S]*Not yet computed/)
  })

  it('shows current daśā and confirmed yogas when this chart has them', async () => {
    setAccess('all')
    mockWorkspaceSummary.mockResolvedValue({
      ...EMPTY_SUMMARY,
      currentDasha: { md: 'Venus', ad: 'Moon', adEnd: '2027-03-04' },
      confirmedYogas: [{ id: 'gajakesari', name: 'Gajakesari Yoga' }],
    })
    const { doc } = await renderPage()
    expect(doc.body.textContent).toMatch(/Venus/)
    expect(doc.body.textContent).toMatch(/Gajakesari Yoga/)
  })
})


describe('workspace independent lookup degradation', () => {
  const completed = () => ({
    ...EMPTY_SUMMARY,
    d1: { ...EMPTY_SUMMARY.d1, isEmpty: false, lagnaSign: 'Aries', lagnaDegreeDms: '1°' },
    currentDasha: { md: 'Sun', ad: 'Moon', adEnd: '2026-12-01' },
    confirmedYogas: [{ id: 'synthetic-yoga', name: 'Synthetic completed yoga' }],
    flags: [],
  })
  it('readiness failure preserves independently completed chart, periods and yoga data', async () => {
    setAccess('view')
    mockReadinessMap.mockRejectedValue(new Error('SYNTHETIC_PRIVATE_LOOKUP_ERROR'))
    mockWorkspaceSummary.mockResolvedValue(completed())
    const { html, doc } = await renderPage()
    expect(html).toContain('Chart preparation status is temporarily unavailable.')
    expect(html).toContain('Lagna · Aries 1°')
    expect(html).toContain('Sun mahādaśā · Moon antardaśā')
    expect(html).toContain('Synthetic completed yoga')
    expect(html).not.toContain('SYNTHETIC_PRIVATE_LOOKUP_ERROR')
    expect(html).not.toContain('No computed data yet')
    expect(byTestId(doc, 'build-room-card')).toBeNull()
  })
  it('position lookup failure is unavailable rather than not computed', async () => {
    setAccess('all')
    mockWorkspaceSummary.mockResolvedValue({ ...EMPTY_SUMMARY, flags: ['positions_unresolved'] })
    const { html, doc } = await renderPage()
    expect(html).toContain('Lagna temporarily unavailable')
    expect(byTestId(doc, 'varga-chart')?.textContent).toContain('D1 · Rāśi is temporarily unavailable.')
    expect(byTestId(doc, 'varga-chart')?.querySelector('svg')).toBeNull()
    expect(html).not.toContain('Lagna not yet computed')
  })
  it('dasha lookup failure is unavailable while successful chart data stays visible', async () => {
    setAccess('all')
    mockWorkspaceSummary.mockResolvedValue({ ...completed(), currentDasha: null, flags: ['dasha_unresolved'] })
    const { html } = await renderPage()
    expect(html).toContain('Daśā temporarily unavailable')
    expect(html).toContain('Lagna · Aries 1°')
    expect(html).toContain('Synthetic completed yoga')
  })
  it('failed divisional lookup does not hide completed D1 and is explicit when D9 is selected', async () => {
    setAccess('all')
    mockWorkspaceSummary.mockResolvedValue(completed())
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM charts')) return { rows: [CHART_ROW] }
      if (sql.includes('FROM chart_divisionals')) throw new Error('SYNTHETIC_PRIVATE_DIVISIONAL_ERROR')
      return { rows: [] }
    })
    const { html, doc } = await renderPage()
    expect(html).toContain('Lagna · Aries 1°')
    fireEvent.change(doc.querySelector('#varga-slider')!, { target: { value: '1' } })
    expect(byTestId(doc, 'varga-chart')?.textContent).toContain('D9 · Navāṃśa is temporarily unavailable.')
    expect(doc.body.textContent).not.toContain('SYNTHETIC_PRIVATE_DIVISIONAL_ERROR')
  })
  it('successful empty lookups retain not-computed and none-confirmed wording', async () => {
    setAccess('all')
    const { html, doc } = await renderPage()
    expect(html).toContain('Lagna not yet computed')
    expect(byTestId(doc, 'varga-chart')?.textContent).toContain('Not yet computed')
    expect(html).toContain('None confirmed yet')
    expect(html).not.toContain('temporarily unavailable')
  })
})
