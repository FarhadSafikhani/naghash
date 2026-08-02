type BlockingOverlayProps = {
  open: boolean
  /** Shown under the spinner when provided. */
  message?: string
}

/** Full-viewport blur mask + centered loader. Reuse for any blocking wait. */
export function BlockingOverlay({ open, message }: BlockingOverlayProps) {
  if (!open) return null

  return (
    <div className="blocking-overlay" role="alertdialog" aria-modal="true" aria-busy="true" aria-live="polite">
      <div className="blocking-overlay-panel">
        <div className="blocking-overlay-spinner" aria-hidden="true" />
        {message ? <p className="blocking-overlay-message">{message}</p> : null}
      </div>
    </div>
  )
}
