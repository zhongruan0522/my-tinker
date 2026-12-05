import type { EmbeddingModelUsage, LanguageModelUsage, ModelMessage } from 'ai'
import * as z from 'zod'

import type { RuntimeAccountResult } from '@cherrystudio/agent-runtime'
import { imageParamsSchema } from '@cherrystudio/provider-registry'
import {
  LocalAgentAccountSchema,
  LocalAgentConfigurationSchema,
  LocalAgentInstallResultSchema,
  LocalAgentModelCatalogSchema,
  LocalAgentUninstallResultSchema,
  LocalAgentUninstallComponentSchema,
  LocalAgentCheckResultSchema,
  type LocalAgentDetection
} from '@shared/ai/localAgent'
import type { ProjectionNotification, MessageProjectionView, ProjectionTarget } from '@shared/ai/messageProjection'
import { ProfileStartersSchema } from '@shared/ai/profileStarters'
import type {
  AiStreamAttachResponse,
  AiStreamOpenResponse,
  AiToolApprovalRespondRequest,
  AiToolApprovalRespondResponse,
  AiToolResultRequest,
  AiToolResultResponse,
  StreamChunkPayload,
  StreamDonePayload,
  StreamErrorPayload
} from '@shared/ai/transport'
import { CreateTopicSchema } from '@shared/data/api/schemas/topics'
import { CleanupPolicySchema, type FileEntry, FileEntrySchema } from '@shared/data/types/file'
import type { CherryMessagePart } from '@shared/data/types/message'
import {
  ImageGenerationModeSchema,
  ModelSchema,
  ServiceTierSelectionSchema,
  UniqueModelIdSchema
} from '@shared/data/types/model'
import { TopicSchema } from '@shared/data/types/topic'
import { ReasoningEffortOptionSchema } from '@shared/types/aiSdk'
import { AbsoluteFilePathSchema } from '@shared/types/file'
import {
  LOCAL_AGENT_WEB_UI_IDS,
  type ManagedToolStatusState,
  type CodeBuddyWebUiStatus
} from '@shared/types/managedTool'

import { defineRoute } from '../define'
const localAgentRequestConfigSchema = LocalAgentConfigurationSchema

/**
 * AI IPC schemas — `AiService`'s non-streaming model operations (text/embedding/image
 * generation, model probe, model listing) plus the `AiStreamManager` streaming-chat
 * link (open/attach/detach/abort requests + chunk/done/error events). Each route
 * delegates to a stateful service method in main.
 *
 * Routes are namespaced `ai.<subdomain>[.<resource>].<verb>` — the subtree groups by
 * domain, not by owning service: `text` / `embedding` / `image` (one-shot calls by
 * output modality), `provider.model` (catalog + probe), `stream` (chat link and its
 * events), `tool` (deferred results, approvals), and `topic` (auto-naming events).
 *
 * Inputs mirror the **wire shape** the renderer actually sends, i.e. the
 * clone-safe subset of the in-process request types: the in-process-only
 * `AbortSignal`, `callOverrides` (an AI SDK `ToolSet`, not structured-clone-safe),
 * and main-internal `contextOwner` are deliberately absent. Outputs reuse the canonical entity schemas
 * (`FileEntrySchema`, `ModelSchema`) where they exist and `z.custom<T>()` for opaque
 * AI SDK / transport types (usage, stream responses) — the router never parses
 * `output`, and these are built by trusted main, so a field mirror buys nothing.
 */

const projectionTargetSchema = z.strictObject({
  kind: z.literal('topic'),
  topicId: z.string().min(1)
}) satisfies z.ZodType<ProjectionTarget>

/** Clone-safe subset of `AiTransportOptions` (no signal). */
const aiTransportOptionsSchema = z.object({
  headers: z.record(z.string(), z.string().optional()).optional(),
  timeout: z.number().optional(),
  maxRetries: z.number().optional()
})

/** Clone-safe subset of `AiRequest` — the transport fields every modality shares. */
const aiRequestShape = {
  assistantId: z.string().optional(),
  // Strict `providerId::modelId` validation (separator at a real position, both
  // parts well-formed) — a malformed id is rejected here instead of throwing later
  // in `parseUniqueModelId`. The brand `z.custom<UniqueModelId>` alone only checked
  // string-ness, letting a bad id penetrate to the routing code.
  uniqueModelId: UniqueModelIdSchema.optional(),
  requestOptions: aiTransportOptionsSchema.optional()
}

/** Clone-safe subset of `AiChatRequest`; `conversation` is assigned by the handler. */
const aiChatRequestShape = {
  ...aiRequestShape,
  mcpToolIds: z.array(z.string()).optional()
}

const aiImagePayloadSchema = z.strictObject({
  ...aiRequestShape,
  prompt: z.string(),
  /**
   * The image-generation mode (which tab). A request property — NOT a param — so
   * main can derive per-model transport routing (`vendorTransport` → descriptor)
   * from the registry itself. Defaults to `generate` when absent.
   */
  mode: ImageGenerationModeSchema.optional(),
  /**
   * The canonical param bag, validated + coerced at the IPC boundary by the
   * catalog value schema — the router's `safeParse` yields a typed `ParamValues`
   * (non-catalog keys stripped). Per-model option/range constraints already ran
   * in the renderer's `buildParamsSchema`; this is the value-type gate.
   */
  paramValues: imageParamsSchema,
  /**
   * Per-attempt request timeout (ms) for the provider submit call. Omitted
   * means the transport default; bounded by the image job's 30-minute budget.
   */
  requestTimeoutMs: z
    .number()
    .int()
    .min(10_000)
    .max(30 * 60_000)
    .optional(),
  /** Attached images / mask are encoded file bytes (data URLs), not form params. */
  inputImages: z.array(z.string()).optional(),
  mask: z.string().optional(),
  // Required: the calling business feature decides the cleanup intent for the
  // generated OUTPUT entries — main never defaults it.
  // It does not reach the job path's input / mask copies: those are transport
  // scratch owned by the job, pinned to `delete_when_unreferenced`.
  cleanupPolicy: CleanupPolicySchema
})

// Keep the public output named so declaration emit does not expose FileEntry's private path brand.
const aiImageOutputSchema: z.ZodType<{ files: FileEntry[] }> = z.object({ files: z.array(FileEntrySchema) })

const aiStreamRegenerateShape = {
  trigger: z.literal('regenerate-message'),
  parentAnchorId: z.string().min(1),
  userMessageParts: z.never().optional(),
  targetMode: z.never().optional(),
  reasoningEffort: ReasoningEffortOptionSchema.optional(),
  serviceTier: ServiceTierSelectionSchema.optional(),
  fastMode: z.boolean().optional()
}

const mentionedModelIdsSchema = z
  .array(UniqueModelIdSchema)
  .refine((modelIds) => new Set(modelIds).size === modelIds.length, {
    message: 'mentionedModelIds must not contain duplicate model ids'
  })
  .optional()

export const aiRequestSchemas = {
  // ── Chat topic message projection (AiStreamManager) ──
  'ai.projection.attach': defineRoute({
    input: z.strictObject({ target: projectionTargetSchema, subscriptionId: z.uuid() }),
    output: z.custom<MessageProjectionView | null>()
  }),
  'ai.projection.detach': defineRoute({
    input: z.strictObject({ target: projectionTargetSchema, subscriptionId: z.uuid() }),
    output: z.void()
  }),

  // ── One-shot model calls, grouped by output modality (AiService) ──
  'ai.text.generate': defineRoute({
    input: z.strictObject({
      // Optional request identity pairs this one-shot call with `ai.text.abort`.
      // Callers that do not need cancellation keep the existing wire shape.
      requestId: z.string().min(1).optional(),
      // With a requestId: also push each text delta to the caller as `ai.text.delta` while generating.
      streamDeltas: z.boolean().optional(),
      ...aiChatRequestShape,
      utilityTask: z.boolean().optional(),
      disableTools: z.boolean().optional(),
      reasoningEffort: ReasoningEffortOptionSchema.optional(),
      serviceTier: ServiceTierSelectionSchema.optional(),
      system: z.string().optional(),
      prompt: z.string().optional(),
      messages: z.array(z.custom<ModelMessage>()).optional()
    }),
    output: z.object({ text: z.string(), usage: z.custom<LanguageModelUsage>().optional() })
  }),
  'ai.profile_starters.generate': defineRoute({
    input: z.strictObject({
      ownerId: z.string().min(1),
      identityHash: z.string().min(1).max(64),
      system: z.string(),
      prompt: z.string()
    }),
    output: ProfileStartersSchema.nullable()
  }),
  'ai.text.abort': defineRoute({
    input: z.strictObject({ requestId: z.string().min(1) }),
    output: z.void()
  }),
  'ai.embedding.embed_many': defineRoute({
    input: z.strictObject({ ...aiRequestShape, values: z.array(z.string()) }),
    output: z.object({ embeddings: z.array(z.array(z.number())), usage: z.custom<EmbeddingModelUsage>().optional() })
  }),
  'ai.image.generate': defineRoute({
    // requestId pairs the request with `ai.image.abort` (the abort registry lives in AiService).
    input: z.strictObject({ requestId: z.string().min(1), payload: aiImagePayloadSchema }),
    output: aiImageOutputSchema
  }),
  'ai.image.abort': defineRoute({
    // Was a one-way `ipcOn`; per the migration guide a one-off becomes a `void` request.
    input: z.strictObject({ requestId: z.string().min(1) }),
    output: z.void()
  }),

  // ── Provider model catalog & reachability probe (AiService) ──
  'ai.provider.model.list': defineRoute({
    input: z.strictObject({
      providerId: z.string().optional(),
      assistantId: z.string().optional(),
      throwOnError: z.boolean().optional()
    }),
    // A listing, not a bare array: a provider whose "models" are its own files
    // (ComfyUI) holds some back, and the caller has to be able to say which.
    output: z.object({
      models: z.array(ModelSchema.partial()),
      skippedModels: z.array(z.string()).optional()
    })
  }),
  'ai.provider.model.check': defineRoute({
    input: z.strictObject({
      ...aiRequestShape,
      apiKeyOverride: z.string().optional(),
      timeout: z.number().optional()
    }),
    output: z.object({ latency: z.number() })
  }),

  // ── Streaming chat (AiStreamManager) ──
  // Requests are R→M; the produced chunk/done/error events ride the AiEventSchemas block below.
  'ai.topic.estimate_context': defineRoute({
    input: z.strictObject({
      topicId: z.string().min(1),
      anchorId: z.string().min(1),
      modelId: UniqueModelIdSchema,
      fillsAnchor: z.boolean()
    }),
    output: z.number().int().nonnegative().nullable()
  }),

  'ai.stream.open': defineRoute({
    // Variant union mirrors AiStreamOpenRequest. `userMessageParts` is opaque pass-through
    // (main persists it), so its items are `z.custom<CherryMessagePart>()`.
    input: z.intersection(
      z.object({
        topicId: z.string().min(1),
        mentionedModelIds: mentionedModelIdsSchema
      }),
      z.union([
        z.object({
          trigger: z.literal('submit-message'),
          parentAnchorId: z.string().optional(),
          userMessageParts: z.array(z.custom<CherryMessagePart>()),
          targetMode: z.enum(['active-path', 'reserved-branch']).optional(),
          retryMessageId: z.never().optional(),
          appendToLiveGroupMessageId: z.never().optional(),
          reasoningEffort: ReasoningEffortOptionSchema.optional(),
          serviceTier: ServiceTierSelectionSchema.optional(),
          fastMode: z.boolean().optional(),
          followUp: z.boolean().optional(),
          resendUnsentMessageId: z.uuid().optional()
        }),
        z.object({
          ...aiStreamRegenerateShape,
          retryMessageId: z.string().min(1),
          appendToLiveGroupMessageId: z.never().optional()
        }),
        z.object({
          ...aiStreamRegenerateShape,
          retryMessageId: z.never().optional(),
          appendToLiveGroupMessageId: z.string().min(1)
        }),
        z.object({
          ...aiStreamRegenerateShape,
          retryMessageId: z.never().optional(),
          appendToLiveGroupMessageId: z.never().optional()
        })
      ])
    ),
    output: z.custom<AiStreamOpenResponse>()
  }),
  'ai.stream.attach': defineRoute({
    input: z.strictObject({ topicId: z.string().min(1) }),
    output: z.custom<AiStreamAttachResponse>()
  }),
  'ai.stream.detach': defineRoute({
    input: z.strictObject({ topicId: z.string().min(1) }),
    output: z.void()
  }),
  'ai.stream.abort': defineRoute({
    input: z.strictObject({ topicId: z.string().min(1) }),
    output: z.void()
  }),

  // ── Tool calls: deferred results + approval decisions. Spans two owners
  // (AiStreamManager holds the live output, AiService applies the decision) —
  // the subtree groups by domain, not by service.
  'ai.tool.get_result': defineRoute({
    input: z.intersection(
      z.object({
        topicId: z.string().min(1),
        messageId: z.string().min(1),
        toolCallId: z.string().min(1),
        partId: z.string().min(1).optional()
      }),
      z.discriminatedUnion('purpose', [
        z.object({ purpose: z.literal('preview') }),
        z.object({ purpose: z.literal('text-range'), cursor: z.number().int().nonnegative().optional() }),
        z.object({ purpose: z.literal('full') })
      ])
    ) satisfies z.ZodType<AiToolResultRequest>,
    output: z.custom<AiToolResultResponse>()
  }),
  'ai.tool.respond_approval': defineRoute({
    // Mirrors AiToolApprovalRespondRequest (z.ZodType pins exact-shape drift here, not in a test).
    // strictObject for parity with the model-op routes — reject unknown keys rather than strip them.
    input: z.strictObject({
      approvalId: z.string().min(1),
      approved: z.boolean(),
      reason: z.string().optional(),
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      topicId: z.string().optional(),
      anchorId: z.string().optional()
    }) satisfies z.ZodType<AiToolApprovalRespondRequest>,
    output: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), approved: z.literal(false).optional() }),
      z.object({ ok: z.literal(false), reason: z.enum(['undelivered', 'rejected']) })
    ]) satisfies z.ZodType<AiToolApprovalRespondResponse>
  }),

  'ai.local_agents.detect': defineRoute({ input: z.object({}), output: z.custom<LocalAgentDetection[]>() }),
  'ai.local_agents.web_start': defineRoute({
    input: localAgentRequestConfigSchema,
    output: z.custom<ManagedToolStatusState>()
  }),
  'ai.local_agents.web_stop': defineRoute({
    input: z.object({ presetId: z.enum(LOCAL_AGENT_WEB_UI_IDS) }),
    output: z.void()
  }),
  'ai.codebuddy_web.status': defineRoute({ input: z.void(), output: z.custom<CodeBuddyWebUiStatus>() }),
  'ai.codebuddy_web.start': defineRoute({
    input: localAgentRequestConfigSchema,
    output: z.custom<CodeBuddyWebUiStatus>()
  }),
  'ai.codebuddy_web.stop': defineRoute({ input: z.void(), output: z.void() }),
  'ai.local_agents.uninstall_components': defineRoute({
    input: z.object({ presetId: z.string().min(1), expectedPath: z.string().min(1) }),
    output: z.array(LocalAgentUninstallComponentSchema)
  }),
  'ai.local_agents.uninstall': defineRoute({
    input: z.object({
      presetId: z.string().min(1),
      expectedPath: z.string().min(1),
      expectedComponents: z.array(LocalAgentUninstallComponentSchema).min(1)
    }),
    output: LocalAgentUninstallResultSchema
  }),
  'ai.local_agents.version': defineRoute({
    input: z.object({ presetId: z.string().min(1), latest: z.boolean() }),
    output: z.object({ current: z.string().optional(), latest: z.string().optional(), canUpgrade: z.boolean() })
  }),
  'ai.local_agents.install': defineRoute({
    input: z.object({
      presetId: z.string().min(1),
      targetVersion: z.string().optional(),
      systemOnly: z.boolean().optional()
    }),
    output: LocalAgentInstallResultSchema
  }),
  'ai.local_agents.read_account': defineRoute({
    input: localAgentRequestConfigSchema,
    output: z.discriminatedUnion('status', [
      z.object({
        status: z.literal('signed-in'),
        account: z
          .object({
            id: z.string().optional(),
            email: z.string().optional(),
            displayName: z.string().optional(),
            workspace: z.object({ id: z.string().optional(), name: z.string().optional() }).optional()
          })
          .optional()
      }),
      z.object({ status: z.enum(['signed-out', 'unknown', 'unsupported']) })
    ]) satisfies z.ZodType<RuntimeAccountResult>
  }),
  'ai.local_agents.authenticate': defineRoute({
    input: z.strictObject({
      requestId: z.uuid(),
      config: LocalAgentConfigurationSchema,
      methodId: z.string().min(1),
      secret: z.string().min(1).optional(),
      provider: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
        .optional()
    }),
    output: LocalAgentAccountSchema.optional()
  }),
  'ai.local_agents.cancel_auth': defineRoute({ input: z.strictObject({ requestId: z.uuid() }), output: z.void() }),
  'ai.local_agents.respond_auth_consent': defineRoute({
    input: z.strictObject({ requestId: z.uuid(), promptId: z.uuid(), decision: z.enum(['accept', 'decline']) }),
    output: z.void()
  }),
  'ai.local_agents.models': defineRoute({ input: localAgentRequestConfigSchema, output: LocalAgentModelCatalogSchema }),
  'ai.local_agents.open_terminal': defineRoute({
    input: localAgentRequestConfigSchema.extend({
      login: z
        .union([z.boolean(), z.strictObject({ provider: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/) })])
        .optional(),
      directory: AbsoluteFilePathSchema.optional(),
      terminal: z.string().optional()
    }),
    output: z.object({ success: z.boolean(), message: z.string().optional() })
  }),
  'ai.local_agents.check': defineRoute({
    input: localAgentRequestConfigSchema,
    output: LocalAgentCheckResultSchema
  }),

  'ai.temporary_topic.create': defineRoute({ input: CreateTopicSchema, output: TopicSchema }),
  'ai.temporary_topic.delete': defineRoute({ input: z.strictObject({ id: z.string().min(1) }), output: z.void() }),
  'ai.temporary_topic.persist': defineRoute({ input: z.strictObject({ id: z.string().min(1) }), output: z.void() })
}

/**
 * AI events (M→R, pure types — main is the TCB that builds them). High-frequency topic
 * streams: `AiStreamManager`'s per-(topic,window) `WebContentsListener` emits these via
 * directed `webContents.send` on the IpcApi event channel (class-B topic stream), keeping
 * its coalescing/liveness intact — it does not `broadcast`.
 */
export type AiEventSchemas = {
  'ai.local_agents.auth_prompt': { requestId: string; url?: string; code?: string }
  'ai.local_agents.auth_consent': { requestId: string; promptId: string; prompt?: { url: string; message: string } }
  'ai.projection.changed': { subscriptionId: string; update: ProjectionNotification }
  'ai.stream.chunk': StreamChunkPayload
  'ai.stream.done': StreamDonePayload
  'ai.stream.error': StreamErrorPayload
  // Directed `send` to the caller of a streamed one-shot `ai.text.generate`, keyed by its requestId.
  'ai.text.delta': { requestId: string; delta: string }
  // Auto-rename push (broadcast): a background job renamed a topic; any
  // window showing it should invalidate its cache.
  'ai.topic.auto_renamed': { topicId: string }
  // Auto-rename failure (broadcastToType Main): a background naming job's summarization call
  // failed (e.g. the naming model returned an auth error). Delivered to the main window only
  // — the job has no origin window — which surfaces it as a toast so the failure isn't silent.
  'ai.topic.naming_failed': { message: string }
}
