import { CacheService } from '@data/CacheService'
import { DataApiService } from '@data/DataApiService'
import { DbService } from '@data/db/DbService'
import { PreferenceService } from '@data/PreferenceService'
import { AiService } from '@main/ai/AiService'
import { TtsInferenceService } from '@main/ai/localModel'
import { AsrInferenceService } from '@main/ai/localModel'
import { EmbeddingInferenceService } from '@main/ai/localModel'
import { LocalModelService } from '@main/ai/localModel'
import { OcrInferenceService } from '@main/ai/localModel'
import { McpAppViewService } from '@main/ai/mcp/McpAppViewService'
import { McpCatalogService } from '@main/ai/mcp/McpCatalogService'
import { McpPackageService } from '@main/ai/mcp/McpPackageService'
import { McpRuntimeService } from '@main/ai/mcp/McpRuntimeService'
import { NodeTraceService, TraceStorageService } from '@main/ai/observability'
import { ClaudeCodeProcessManager } from '@main/ai/runtime/claudeCode/ClaudeCodeProcessManager'
import { SkillSubscriptionService } from '@main/ai/skills/SkillSubscriptionService'
import { AiStreamManager } from '@main/ai/streamManager'
import { VoiceSessionService } from '@main/ai/voice/VoiceSessionService'
import { RuntimeActivityService } from '@main/core/application/RuntimeActivityService'
import { JobManager } from '@main/core/job/JobManager'
import type { ServiceConstructor } from '@main/core/lifecycle'
import { PowerService } from '@main/core/power/PowerService'
import { SchedulerService } from '@main/core/scheduler/SchedulerService'
import { UtilityProcessManager } from '@main/core/utilityProcess/UtilityProcessManager'
import { WindowManager } from '@main/core/window/WindowManager'
import { ApiGatewayService } from '@main/features/apiGateway/ApiGatewayService'
import { BrowserSessionService } from '@main/features/browser'
import { FileProcessingService, TesseractRuntimeService } from '@main/features/fileProcessing'
import { KnowledgeService, KnowledgeVectorStoreService } from '@main/features/knowledge'
import { MiniAppRuntimeService } from '@main/features/miniApp/runtime/MiniAppRuntimeService'
import { IpcApiService } from '@main/ipc/IpcApiService'
import { AnalyticsService } from '@main/services/AnalyticsService'
import { AppMenuService } from '@main/services/AppMenuService'
import { AppService } from '@main/services/AppService'
import { AppUpdaterService } from '@main/services/AppUpdaterService'
import { ArtifactBackfillService } from '@main/services/ArtifactBackfillService'
import { AutoBackupService } from '@main/services/AutoBackupService'
import { AutomationReplService } from '@main/services/automation'
import { BinaryManager } from '@main/services/binaryManager'
import { CherryCloudNotificationService } from '@main/services/cherryCloud/CherryCloudNotificationService'
import { CherryCloudService } from '@main/services/cherryCloud/CherryCloudService'
import { CherryInModelSyncService } from '@main/services/CherryInModelSyncService'
import { CitationPreviewService } from '@main/services/CitationPreviewService'
import { CodeBuddyWebUiService } from '@main/services/CodeBuddyWebUiService'
import { CodeCliService, LocalAgentInstallService } from '@main/services/codeCli'
import { CommandService } from '@main/services/CommandService'
import { ConversationNavigationService } from '@main/services/ConversationNavigationService'
import { ConversationNotificationService } from '@main/services/ConversationNotificationService'
import { DeepSeekHarnessService } from '@main/services/deepSeekHarness'
import { DoctorService } from '@main/services/diagnostics'
import { ErrorReportingService } from '@main/services/errorReporting'
import {
  DirectoryTreeManager,
  FileManager,
  FileIntakeService,
  FileEditService,
  FileObservationService
} from '@main/services/file'
import { HermesDashboardService } from '@main/services/HermesDashboardService'
import { LocalAgentAuthService } from '@main/services/LocalAgentAuthService'
import { LocalAgentWebUiService } from '@main/services/LocalAgentWebUiService'
import { LogRetentionService } from '@main/services/LogRetentionService'
import { MainNetworkDevtoolsService } from '@main/services/mainNetworkDevtools'
import { MainWindowService } from '@main/services/MainWindowService'
import { MediaProtocolService } from '@main/services/mediaProtocol'
import { NetworkService } from '@main/services/network'
import { NotificationService } from '@main/services/NotificationService'
import { OAuthRuntimeService } from '@main/services/oauth/runtime/OAuthRuntimeService'
import { OfficialAnnouncementService } from '@main/services/OfficialAnnouncementService'
import { OpenClawService } from '@main/services/OpenClawService'
import { OvmsManager } from '@main/services/OvmsManager'
import { PdfTranslationService } from '@main/services/PdfTranslationService'
import { ProtocolService } from '@main/services/protocol/ProtocolService'
import { ProviderRegistryUpdaterService } from '@main/services/ProviderRegistryUpdaterService'
import { ProxyService } from '@main/services/proxy/ProxyService'
import { PythonService } from '@main/services/PythonService'
import { QuickAssistantService } from '@main/services/QuickAssistantService'
import { RemoteAccessService } from '@main/services/remoteAccess'
import { RuntimeQuitConfirmationService } from '@main/services/RuntimeQuitConfirmationService'
import { ScreenshotOverlayService } from '@main/services/screenshot'
import { ScreenshotChatService } from '@main/services/ScreenshotChatService'
import { SelectionService } from '@main/services/selection/SelectionService'
import { ShortcutService } from '@main/services/ShortcutService'
import { StorageMonitorService } from '@main/services/StorageMonitorService'
import { SubWindowService } from '@main/services/SubWindowService'
import { ThemeService } from '@main/services/ThemeService'
import { TrashService } from '@main/services/trash'
import { TrayService } from '@main/services/TrayService'
import { UsageBudgetNotificationService } from '@main/services/UsageBudgetNotificationService'
import { WebSearchService } from '@main/services/webSearch'
import { WebviewService } from '@main/services/webview'

/**
 * Centralized service registry.
 * Add services here for both runtime registration and type-safe resolution.
 *
 * Services managed by the lifecycle system should NOT export singleton instances.
 * Main process code accesses services via `application.get('ServiceName')`.
 * The service CLASS is exported for type references (e.g., @DependsOn, ServiceRegistry).
 *
 * @example
 * // Adding a new service:
 * import { NewService } from './path/NewService'
 *
 * export const services = {
 *   ...existingServices,
 *   NewService,  // ← Just add one line, types are auto-derived
 * } as const
 */

/**
 * Service registry object.
 * Key = service name for application.get('xxx')
 * Value = service class constructor
 */
export const services = {
  AutomationReplService,
  RemoteAccessService,
  MainNetworkDevtoolsService,
  WindowManager,
  UtilityProcessManager,
  DbService,
  ArtifactBackfillService,
  CacheService,
  DataApiService,
  IpcApiService,
  SubWindowService,
  PreferenceService,
  ErrorReportingService,
  TesseractRuntimeService,
  AnalyticsService,
  AppMenuService,
  AppService,
  SkillSubscriptionService,
  CodeCliService,
  CommandService,
  ConversationNavigationService,
  CitationPreviewService,
  CherryCloudService,
  CherryCloudNotificationService,
  DeepSeekHarnessService,
  HermesDashboardService,
  CodeBuddyWebUiService,
  LocalAgentWebUiService,
  LocalAgentInstallService,
  LocalAgentAuthService,
  FileManager,
  FileEditService,
  FileIntakeService,
  DirectoryTreeManager,
  FileObservationService,
  FileProcessingService,
  PowerService,
  RuntimeActivityService,
  RuntimeQuitConfirmationService,
  SelectionService,
  ShortcutService,
  ThemeService,
  TraceStorageService,
  NodeTraceService,
  OvmsManager,
  ProtocolService,
  MediaProtocolService,
  ScreenshotOverlayService,
  ScreenshotChatService,
  ProxyService,
  NetworkService,
  StorageMonitorService,
  DoctorService,
  LogRetentionService,
  PythonService,
  TrayService,
  WebSearchService,
  WebviewService,
  BrowserSessionService,
  OAuthRuntimeService,
  MainWindowService,
  NotificationService,
  ConversationNotificationService,
  UsageBudgetNotificationService,
  OfficialAnnouncementService,
  QuickAssistantService,
  McpPackageService,
  McpRuntimeService,
  McpCatalogService,
  McpAppViewService,
  BinaryManager,
  OpenClawService,
  PdfTranslationService,
  ClaudeCodeProcessManager,
  AiService,
  VoiceSessionService,
  AiStreamManager,
  AsrInferenceService,
  TtsInferenceService,
  EmbeddingInferenceService,
  OcrInferenceService,
  LocalModelService,
  KnowledgeService,
  KnowledgeVectorStoreService,
  MiniAppRuntimeService,
  ApiGatewayService,
  AppUpdaterService,
  AutoBackupService,
  ProviderRegistryUpdaterService,
  CherryInModelSyncService,
  SchedulerService,
  JobManager,
  TrashService
} as const

/** Auto-derived service name to instance type mapping */
export type ServiceRegistry = {
  [K in keyof typeof services]: InstanceType<(typeof services)[K]>
}

/** Service list for Application.registerAll() */
export const serviceList = Object.values(services) as ServiceConstructor[]
