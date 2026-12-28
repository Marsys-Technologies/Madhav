// Preset locations (per brief §4 options list)
export const PRESET_LOCATIONS = [
  { id: 'bhubaneswar', label: 'Bhubaneswar', lat: 20.27, lon: 85.84 },
  { id: 'new_delhi',   label: 'New Delhi',   lat: 28.61, lon: 77.21 },
  { id: 'mumbai',      label: 'Mumbai',      lat: 19.08, lon: 72.88 },
  { id: 'bangalore',   label: 'Bangalore',   lat: 12.97, lon: 77.59 },
  { id: 'chennai',     label: 'Chennai',     lat: 13.08, lon: 80.27 },
  { id: 'kolkata',     label: 'Kolkata',     lat: 22.57, lon: 88.36 },
] as const

export type LocationId = (typeof PRESET_LOCATIONS)[number]['id'] | 'custom'

export interface SelectedLocation {
  id: LocationId
  label: string
  lat: number
  lon: number
}

/** Derive selected location from URL params */
export function resolveLocation(searchParams: URLSearchParams): SelectedLocation {
  const locId = searchParams.get('loc') as LocationId | null
  if (locId && locId !== 'custom') {
    const preset = PRESET_LOCATIONS.find((p) => p.id === locId)
    if (preset) return preset
  }
  if (locId === 'custom' || !locId) {
    const lat = parseFloat(searchParams.get('lat') ?? '')
    const lon = parseFloat(searchParams.get('lon') ?? '')
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { id: 'custom', label: 'Custom', lat, lon }
    }
  }
  // Default: Bhubaneswar
  return PRESET_LOCATIONS[0]
}

export function feedLocation(slug: string) {
  const id = slug.trim().toLowerCase().replace(/ +/g, '_')
  return PRESET_LOCATIONS.find(preset => preset.id === id)
}
