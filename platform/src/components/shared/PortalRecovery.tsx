import Link from 'next/link'

interface RecoveryProps {
  title: string
  message: string
  retry?: () => void
  returnTo?: string
  returnLabel?: string
}

/** Never echo exception text, share tokens or provider details into the page. */
export function PortalRecovery({
  title, message, retry, returnTo = '/dashboard', returnLabel = 'Back to Birth Charts',
}: RecoveryProps) {
  return (
    <section className="flex min-h-[55svh] w-full items-center justify-center bg-[var(--folio-canvas)] p-4 text-[var(--folio-ink)]">
      <div className="w-full max-w-lg rounded-xl border border-[var(--folio-divider)] bg-[var(--folio-panel)] p-6 sm:p-9">
        <h1 className="font-serif text-3xl text-[var(--folio-action)]">{title}</h1>
        <p role="alert" className="my-4 leading-relaxed text-[var(--folio-muted)]">{message}</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {retry && (
            <button type="button" onClick={retry} className="min-h-11 rounded-lg bg-[var(--folio-action)] px-5 py-2 font-semibold text-black focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--folio-focus)]">
              Try again
            </button>
          )}
          <Link href={returnTo} className="inline-flex min-h-11 items-center text-[var(--folio-action)] underline underline-offset-4">{returnLabel}</Link>
        </div>
      </div>
    </section>
  )
}
