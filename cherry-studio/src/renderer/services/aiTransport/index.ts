// Public API of the renderer-side AI-streaming runtime. Consumers import from
// this barrel; the directory's other files are internal.
export { getStreamBlockedMessage } from './getStreamBlockedMessage'
export { messageProjectionService } from './MessageProjectionService'
export { streamDispatchService } from './StreamDispatchService'
export { type ToolResultSnapshot, toolResultService } from './ToolResultService'
