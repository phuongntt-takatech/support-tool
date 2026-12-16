const FORBIDDEN_KEY_CHARS = /[.#$\[\]/\u0000-\u001f\u007f]/g
const MAX_KEY_BYTES = 768

export function encodeKey(value) {
  if (typeof value !== 'string') throw new TypeError(`Key source must be a string, got ${typeof value}`)
  return value.replace(FORBIDDEN_KEY_CHARS, '_')
}

export function assertUniqueKeys(names, label) {
  const owners = new Map()
  for (const name of names) {
    const key = encodeKey(name)
    if (!key) throw new Error(`Empty ${label} name cannot be used as a Firebase key.`)
    if (Buffer.byteLength(key) > MAX_KEY_BYTES) {
      throw new Error(`${label} key exceeds ${MAX_KEY_BYTES} bytes: "${name.slice(0, 40)}..."`)
    }
    if (owners.has(key)) {
      const owner = owners.get(key)
      throw new Error(owner === name
        ? `Duplicate ${label}: "${name}"`
        : `${label} key collision: "${owner}" and "${name}" both encode to "${key}"`)
    }
    owners.set(key, name)
  }
  return owners
}
