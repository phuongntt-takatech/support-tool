export function recordKey(collectionKey, zip) {
  return `${collectionKey}/${zip}`
}

export function partitionPlans(plans, draft, { retryFailed = false } = {}) {
  const done = new Set(draft.records.map(record => recordKey(record.collectionKey, record.zip)))
  const failed = new Map(draft.failures.map(failure => [recordKey(failure.collectionKey, failure.zip), failure]))
  const planned = new Set()
  const toRun = []
  const keptFailures = []
  let resumed = 0
  let retried = 0

  for (const plan of plans) {
    const key = recordKey(plan.collectionKey, plan.zipName)
    planned.add(key)
    if (done.has(key)) {
      resumed++
      continue
    }
    if (failed.has(key)) {
      if (!retryFailed) {
        keptFailures.push(failed.get(key))
        continue
      }
      retried++
    }
    toRun.push(plan)
  }

  const unrelatedFailures = draft.failures.filter(failure => !planned.has(recordKey(failure.collectionKey, failure.zip)))
  return { toRun, resumed, retried, failures: [...unrelatedFailures, ...keptFailures] }
}

export function describeConfig({ languages, models, schemaVersion, promptVersion }) {
  return { languages: [...languages], primaryModel: models[0], schemaVersion, promptVersion }
}

export function configDifferences(previous, current) {
  if (!previous) return []
  const differences = []
  if (previous.primaryModel !== current.primaryModel) {
    differences.push(`model ${previous.primaryModel} -> ${current.primaryModel}`)
  }
  const added = current.languages.filter(language => !previous.languages.includes(language))
  const removed = previous.languages.filter(language => !current.languages.includes(language))
  if (added.length || removed.length) {
    differences.push(`languages${added.length ? ` +${added.join(',')}` : ''}${removed.length ? ` -${removed.join(',')}` : ''}`)
  }
  if (previous.schemaVersion !== current.schemaVersion) {
    differences.push(`schema version ${previous.schemaVersion} -> ${current.schemaVersion}`)
  }
  if (previous.promptVersion !== current.promptVersion) {
    differences.push(`prompt version ${previous.promptVersion} -> ${current.promptVersion}`)
  }
  return differences
}

export function createDraftSaver({ write, intervalMs = 5000, now = Date.now }) {
  let queue = Promise.resolve()
  let lastSave = now()

  function enqueue() {
    lastSave = now()
    queue = queue.catch(() => {}).then(write)
    return queue
  }

  return {
    touch() {
      if (now() - lastSave >= intervalMs) enqueue().catch(() => {})
    },
    flush() {
      return enqueue()
    },
  }
}
