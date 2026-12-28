import { describe, expect, it } from 'vitest'
import { DEFAULT_FLAGS, FEATURE_FLAGS } from '@/lib/config/feature_flags'

describe('retired chat flags', () => {
  it('keeps both retired switches out of defaults and typed rollout keys', () => {
    for (const key of ['CHAT_V2_ENABLED', 'CONSUME_UI_V2_ENABLED']) {
      expect(DEFAULT_FLAGS).not.toHaveProperty(key)
      expect(Object.values(FEATURE_FLAGS)).not.toContain(key)
    }
  })
})
