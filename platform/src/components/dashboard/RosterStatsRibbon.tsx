interface RosterStatsRibbonProps {
  total: number
  count: number
  preparingCount: number
  preparing: boolean
  onToggle: () => void
}

export function RosterStatsRibbon({ total, count, preparingCount, preparing, onToggle }: RosterStatsRibbonProps) {
  return (
    <div data-roster-stats>
      <p data-roster-count role="status" aria-atomic="true" tabIndex={-1}>
        {count !== total && `${count} of `}{total} {total === 1 ? 'chart' : 'charts'}
        {count === 0 && <span className="sr-only">. No charts match the current filters.</span>}
      </p>
      {preparingCount > 0 ? (
        <button type="button" aria-pressed={preparing} onClick={onToggle}>
          Preparing now · {preparingCount}
        </button>
      ) : <span>Preparing now · 0</span>}
    </div>
  )
}
