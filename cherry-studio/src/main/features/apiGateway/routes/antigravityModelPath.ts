const separator = '/models/'

/** Convert Antigravity's custom-model path back to the gateway's `providerId:apiModelId` address. */
export function normalizeAntigravityModelPath(model: string): string {
  const separatorIndex = model.indexOf(separator)
  if (separatorIndex <= 0) return model

  const providerId = model.slice(0, separatorIndex)
  const apiModelId = model.slice(separatorIndex + separator.length)
  if (!apiModelId || providerId.includes(':')) return model
  return `${providerId}:${apiModelId}`
}
