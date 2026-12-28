/** Stored MSR vocabulary shared by the primitive endpoint and the registry. */
export const SIGNAL_VALENCES = ['benefic', 'malefic', 'mixed', 'neutral'] as const

export function isSignalValence(value: unknown): value is typeof SIGNAL_VALENCES[number] {
  return SIGNAL_VALENCES.some(item => item === value)
}
