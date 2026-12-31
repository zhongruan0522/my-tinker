// Utility functions for ErrorBoundary component

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.toString()
  }
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return String(error)
}
