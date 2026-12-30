import { QuotaExhaustedError } from './gemini.js'

export async function processPlans({ plans, draft, runOne, limit, saver, stop, onFailure = () => {}, onStart = () => {}, onProgress = () => {} }) {
  const stats = { generated: 0, patched: 0, skipped: 0, failed: 0, pending: 0 }
  let done = 0
  const finish = (outcome, plan) => onProgress({ done: ++done, total: plans.length, outcome, plan })

  await Promise.allSettled(plans.map(plan => limit(async () => {
    if (stop.reason) {
      stats.pending++
      return
    }
    onStart(plan)
    try {
      const record = await runOne(plan)
      if (!record) {
        stats.skipped++
        finish('skipped', plan)
      } else {
        draft.records.push(record)
        const outcome = record.kind === 'generate' ? 'generated' : 'patched'
        stats[outcome]++
        finish(outcome, plan)
      }
    } catch (err) {
      if (err instanceof QuotaExhaustedError) {
        stop.reason ??= 'quota'
        stats.pending++
        return
      }
      const { collectionKey, collectionTitle, zipName } = err.templateContext || {}
      const failure = {
        collectionKey: collectionKey || '',
        collectionTitle: collectionTitle || '',
        zip: zipName || '',
        error: err.message,
      }
      draft.failures.push(failure)
      stats.failed++
      finish('failed', plan)
      onFailure(failure)
    }
    saver.touch()
  })))

  return stats
}
