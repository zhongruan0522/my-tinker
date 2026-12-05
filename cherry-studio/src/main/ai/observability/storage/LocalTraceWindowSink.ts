import { application } from '@application'
import type { SpanEntity } from '@shared/data/types/trace'

import type { ObservabilitySink } from '../sinks/ObservabilitySink'

class LocalTraceWindowSink implements ObservabilitySink {
  readonly id = 'localTraceWindow'

  registerTraceMeta(traceId: string, meta: { topicId: string; modelName?: string }): void {
    application.get('TraceStorageService').setTopicId(traceId, meta.topicId)
  }

  writeSpanEntity(span: SpanEntity): void {
    application.get('TraceStorageService').saveEntity(span)
  }
}

export const localTraceWindowSink = new LocalTraceWindowSink()
