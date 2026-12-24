import { describe, expect, it } from 'vitest'
import { ASSETS } from '../../../../scripts/seed/asset_registry_seed'
import { computeDownstreamClosure, computeWaves } from '../plan'

const consumer = 'bo_vargottama_dhana'
const producer = 'ga_structural'
const registry = ASSETS.filter(a => a.is_active && (a.layer === 'ganita' || a.layer === 'bodha'))
  .map(({ asset_id, layer, depends_on, estimated_seconds }) => ({ asset_id, layer, depends_on, estimated_seconds }))

describe('Bodha D9 source order', () => {
  it('runs after the structural writer replaces vargottama_per_varga even when Bodha is listed first', () => {
    const ids = registry.map(r => r.asset_id).reverse()
    const waves = computeWaves(ids, registry, 'asset_set', ids.join(','))
    const wave = (id: string) => waves.findIndex(w => w.includes(id))
    expect(wave(producer)).toBeGreaterThanOrEqual(0)
    expect(wave(consumer)).toBeGreaterThan(wave(producer))
  })

  it('includes the D9 signals in a structural retry and keeps both prior dependencies', () => {
    expect(computeDownstreamClosure([producer], registry).has(consumer)).toBe(true)
    expect(registry.find(r => r.asset_id === consumer)?.depends_on)
      .toEqual(expect.arrayContaining(['ga_vargas', 'ga_positions', producer]))
  })
})
