-- Full-text index of agent session messages.
DROP TABLE IF EXISTS `agent_session_message_fts`;--> statement-breakpoint
-- Artifacts owned by an agent session rather than a topic.
DELETE FROM `artifact` WHERE `topic_id` IS NULL;--> statement-breakpoint
-- Usage records of agent session messages, agents and local CLI runtimes.
DELETE FROM `ai_usage_record` WHERE `message_kind` NOT IN ('chat') OR `source_type` NOT IN ('assistant', 'mini-app') OR `provider_id` LIKE 'local-agent:%';--> statement-breakpoint
-- Prompt bindings whose target is an agent.
DELETE FROM `prompt_binding` WHERE `target_type` NOT IN ('assistant');--> statement-breakpoint
-- File references, jobs and schedules of scheduled tasks.
DELETE FROM `job_file_ref` WHERE `source_id` IN (SELECT `id` FROM `job` WHERE `type` = 'agent.task');--> statement-breakpoint
DELETE FROM `job` WHERE `type` = 'agent.task';--> statement-breakpoint
DELETE FROM `job_schedule` WHERE `type` = 'agent.task';--> statement-breakpoint
-- Pins and tag assignments of agents, agent sessions and agent workspaces, and the tags left without a tagged entity.
DELETE FROM `pin` WHERE `entity_type` IN ('agent', 'session', 'workspace');--> statement-breakpoint
DELETE FROM `tag` WHERE EXISTS (SELECT 1 FROM `entity_tag` WHERE `entity_tag`.`tag_id` = `tag`.`id` AND `entity_tag`.`entity_type` IN ('agent', 'session', 'workspace')) AND NOT EXISTS (SELECT 1 FROM `entity_tag` WHERE `entity_tag`.`tag_id` = `tag`.`id` AND `entity_tag`.`entity_type` NOT IN ('agent', 'session', 'workspace'));--> statement-breakpoint
DELETE FROM `entity_tag` WHERE `entity_type` IN ('agent', 'session', 'workspace');--> statement-breakpoint
-- Groups of agents, agent sessions and agent workspaces, and the group links of assistants and knowledge bases to them.
UPDATE `assistant` SET `group_id` = NULL WHERE `group_id` IN (SELECT `id` FROM `group` WHERE `entity_type` IN ('agent', 'session', 'workspace'));--> statement-breakpoint
UPDATE `knowledge_base` SET `group_id` = NULL WHERE `group_id` IN (SELECT `id` FROM `group` WHERE `entity_type` IN ('agent', 'session', 'workspace'));--> statement-breakpoint
DELETE FROM `group` WHERE `entity_type` IN ('agent', 'session', 'workspace');--> statement-breakpoint
-- Notifications about scheduled task runs and agent conversations.
DELETE FROM `notification_record` WHERE json_valid(`target`) AND (json_extract(`target`, '$.kind') = 'scheduled-task' OR (json_extract(`target`, '$.kind') = 'conversation' AND json_extract(`target`, '$.conversationType') = 'agent'));--> statement-breakpoint
-- Application state of conversation imports, agent runtime migrations, agent workspace artifact backfills, agent and scheduled task notifications, and the agent and scheduled task seeders.
DELETE FROM `app_state` WHERE `key` LIKE 'agent-import:%' OR `key` LIKE 'conversation-import:%' OR `key` LIKE 'agent-runtime-migration:%' OR `key` LIKE 'artifact:past-outputs:relocated:%' OR `key` LIKE 'notification:consumed:task-result:["scheduled-task",%' OR `key` LIKE 'notification:consumed:task-result:["agent",%' OR `key` IN ('seed:retiredAgentRuntime', 'seed:agentSessionContext', 'seed:agentSessionMessageTree', 'seed:cherryAssistant', 'seed:cherryAssistantInstructionsUpgrade', 'seed:cherrySupport', 'seed:scheduled-tasks-shortcut');--> statement-breakpoint
-- The reply language preference under its current key, unless it already exists.
UPDATE `preference` SET `key` = 'assistant.language' WHERE `scope` = 'default' AND `key` = 'agent.language' AND NOT EXISTS (SELECT 1 FROM `preference` AS `existing` WHERE `existing`.`scope` = 'default' AND `existing`.`key` = 'assistant.language');--> statement-breakpoint
-- Preferences of agents, agent sessions, agent workspaces, computer use and the agent workspace shortcut.
DELETE FROM `preference` WHERE `scope` = 'default' AND `key` IN ('agent.commit_attribution.enabled', 'agent.details.sections', 'agent.icon_type', 'agent.input.suggestions.enabled', 'agent.input.toolbar.pinned_tools', 'agent.language', 'agent.session.display_mode', 'agent.session.position', 'agent.session.sort', 'app.computer_use.agent_control.enabled', 'app.computer_use.agent_control.global_input', 'app.computer_use.approved_apps', 'chat.input.steer_shortcut', 'feature.agent.file_pane.auto_save', 'feature.agent.file_pane.indent_guides', 'feature.agent.file_pane.scroll_past_end', 'feature.agent.file_pane.show_whitespace', 'feature.agent.file_pane.tab_indent', 'feature.agent.file_pane.tab_size', 'feature.agent.file_pane.tree_position', 'feature.agent.file_pane.word_wrap', 'shortcut.agent.workspace.open');--> statement-breakpoint
-- Sidebar shortcuts to the agents and scheduled tasks apps, to agents and to agent sessions.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'object' OR NOT COALESCE((json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'agent' OR (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'app' AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.id') IN ('agents', 'scheduled_tasks')) OR (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'shortcut' AND (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.target.locator.providerId') IN ('core.agent', 'core.agent-session') OR (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.target.locator.providerId') = 'core.app' AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.target.locator.resourceId') IN ('agents', 'scheduled_tasks'))))), 0)) WHERE `scope` = 'default' AND `key` = 'ui.sidebar_shortcut' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
-- Sidebar favorites of the agents and scheduled tasks apps and of agents.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'object' OR NOT COALESCE(json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'agent' OR (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'app' AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.id') IN ('agents', 'scheduled_tasks')), 0)) WHERE `scope` = 'default' AND `key` = 'ui.sidebar.favorites' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
-- Launchpad order entries of the agents and scheduled tasks apps.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'text' OR `entry`.`value` NOT IN ('agents', 'scheduled_tasks')) WHERE `scope` = 'default' AND `key` = 'ui.launchpad.app_order' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
-- Selection actions that ask an agent, and the agent binding of the remaining actions.
UPDATE `preference` SET `value` = (SELECT json_group_array(CASE WHEN `entry`.`type` = 'object' THEN json_remove(`entry`.`value`, '$.agentId', '$.agentWorkspace') ELSE `entry`.`value` END) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'object' OR NOT COALESCE((json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.isBuiltIn') AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.id') = 'ask-agent') OR json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.runner') = 'agent', 0)) WHERE `scope` = 'default' AND `key` = 'feature.selection.action_items' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
DROP TABLE `agent`;--> statement-breakpoint
DROP TABLE `agent_channel_session`;--> statement-breakpoint
DROP TABLE `agent_channel`;--> statement-breakpoint
DROP TABLE `agent_channel_task`;--> statement-breakpoint
DROP TABLE `agent_provider_binding`;--> statement-breakpoint
DROP TABLE `agent_provider`;--> statement-breakpoint
DROP TABLE `agent_runtime_backend`;--> statement-breakpoint
DROP TABLE `agent_session`;--> statement-breakpoint
DROP TABLE `agent_session_context`;--> statement-breakpoint
DROP TABLE `agent_session_message_part`;--> statement-breakpoint
DROP TABLE `agent_session_message`;--> statement-breakpoint
DROP TABLE `agent_session_tool_output`;--> statement-breakpoint
DROP TABLE `agent_skill`;--> statement-breakpoint
DROP TABLE `agent_workspace`;--> statement-breakpoint
DROP TABLE `agent_knowledge_base`;--> statement-breakpoint
DROP TABLE `agent_mcp_server`;--> statement-breakpoint
DROP TABLE `agent_avatar_file_ref`;--> statement-breakpoint
DROP TABLE `agent_session_message_file_ref`;--> statement-breakpoint
DROP TABLE `remote_command`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_artifact` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`file_entry_id` text NOT NULL,
	`title` text NOT NULL,
	`size` integer,
	`reported_at` integer NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `topic`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_artifact`("id", "topic_id", "file_entry_id", "title", "size", "reported_at") SELECT "id", "topic_id", "file_entry_id", "title", "size", "reported_at" FROM `artifact`;--> statement-breakpoint
DROP TABLE `artifact`;--> statement-breakpoint
ALTER TABLE `__new_artifact` RENAME TO `artifact`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `artifact_topic_idx` ON `artifact` (`topic_id`);--> statement-breakpoint
CREATE INDEX `artifact_file_entry_idx` ON `artifact` (`file_entry_id`);--> statement-breakpoint
CREATE TABLE `__new_ai_usage_record` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`record_kind` text NOT NULL,
	`request_count` integer NOT NULL,
	`message_kind` text,
	`message_id` text,
	`provider_id` text,
	`provider_name` text,
	`model_id` text,
	`model_name` text,
	`source_type` text,
	`source_id` text,
	`source_name` text,
	`source_icon` text,
	`modality` text NOT NULL,
	`api_key_id` text,
	`api_key_label` text,
	`api_key_masked` text,
	`api_key_attribution` text NOT NULL,
	`auth_method` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`total_tokens` integer,
	`reasoning_tokens` integer,
	`no_cache_tokens` integer,
	`cache_read_tokens` integer,
	`cache_write_tokens` integer,
	`image_count` integer,
	`cost` real,
	`cost_currency` text,
	`cost_source` text,
	`cost_breakdown` text,
	`pricing_snapshot` text,
	`time_first_token_ms` integer,
	`time_completion_ms` integer,
	`time_thinking_ms` integer,
	`created_at` integer NOT NULL,
	CONSTRAINT "ai_usage_record_record_kind_check" CHECK("__new_ai_usage_record"."record_kind" IN ('invocation', 'legacy-aggregate')),
	CONSTRAINT "ai_usage_record_message_kind_check" CHECK("__new_ai_usage_record"."message_kind" IN ('chat')),
	CONSTRAINT "ai_usage_record_source_type_check" CHECK("__new_ai_usage_record"."source_type" IN ('assistant', 'mini-app')),
	CONSTRAINT "ai_usage_record_modality_check" CHECK("__new_ai_usage_record"."modality" IN ('language', 'embedding', 'image', 'rerank')),
	CONSTRAINT "ai_usage_record_attribution_check" CHECK("__new_ai_usage_record"."api_key_attribution" IN ('explicit', 'matched', 'auth', 'unknown')),
	CONSTRAINT "ai_usage_record_auth_method_check" CHECK("__new_ai_usage_record"."auth_method" IN ('oauth', 'external-cli', 'iam-aws', 'api-key-aws', 'iam-gcp', 'iam-azure')),
	CONSTRAINT "ai_usage_record_cost_source_check" CHECK("__new_ai_usage_record"."cost_source" IN ('provider', 'computed')),
	CONSTRAINT "ai_usage_record_cost_currency_check" CHECK("__new_ai_usage_record"."cost_currency" IN ('USD', 'CNY')),
	CONSTRAINT "ai_usage_record_kind_identity_check" CHECK((
        "__new_ai_usage_record"."record_kind" = 'invocation'
        AND "__new_ai_usage_record"."request_count" = 1
        AND "__new_ai_usage_record"."provider_id" IS NOT NULL
        AND "__new_ai_usage_record"."model_id" IS NOT NULL
      ) OR (
        "__new_ai_usage_record"."record_kind" = 'legacy-aggregate'
        AND "__new_ai_usage_record"."request_count" >= 1
        AND "__new_ai_usage_record"."message_kind" IS NOT NULL
        AND "__new_ai_usage_record"."message_id" IS NOT NULL
      )),
	CONSTRAINT "ai_usage_record_message_identity_check" CHECK(("__new_ai_usage_record"."message_kind" IS NULL AND "__new_ai_usage_record"."message_id" IS NULL)
        OR ("__new_ai_usage_record"."message_kind" IS NOT NULL AND "__new_ai_usage_record"."message_id" IS NOT NULL)),
	CONSTRAINT "ai_usage_record_source_identity_check" CHECK((
        "__new_ai_usage_record"."source_type" IS NULL
        AND "__new_ai_usage_record"."source_id" IS NULL
        AND "__new_ai_usage_record"."source_name" IS NULL
        AND "__new_ai_usage_record"."source_icon" IS NULL
      ) OR (
        "__new_ai_usage_record"."source_type" IS NOT NULL
        AND "__new_ai_usage_record"."source_id" IS NOT NULL
      )),
	CONSTRAINT "ai_usage_record_api_key_identity_check" CHECK((
        "__new_ai_usage_record"."api_key_attribution" IN ('explicit', 'matched')
        AND "__new_ai_usage_record"."api_key_id" IS NOT NULL
        AND "__new_ai_usage_record"."auth_method" IS NULL
      ) OR (
        "__new_ai_usage_record"."api_key_attribution" = 'auth'
        AND "__new_ai_usage_record"."api_key_id" IS NULL
        AND "__new_ai_usage_record"."api_key_label" IS NULL
        AND "__new_ai_usage_record"."api_key_masked" IS NULL
        AND "__new_ai_usage_record"."auth_method" IS NOT NULL
      ) OR (
        "__new_ai_usage_record"."api_key_attribution" = 'unknown'
        AND "__new_ai_usage_record"."api_key_id" IS NULL
        AND "__new_ai_usage_record"."api_key_label" IS NULL
        AND "__new_ai_usage_record"."api_key_masked" IS NULL
        AND "__new_ai_usage_record"."auth_method" IS NULL
      )),
	CONSTRAINT "ai_usage_record_cost_tuple_check" CHECK((
        "__new_ai_usage_record"."cost" IS NULL
        AND "__new_ai_usage_record"."cost_currency" IS NULL
        AND "__new_ai_usage_record"."cost_source" IS NULL
        AND "__new_ai_usage_record"."cost_breakdown" IS NULL
      ) OR (
        "__new_ai_usage_record"."cost" IS NOT NULL
        AND "__new_ai_usage_record"."cost_currency" IS NOT NULL
        AND "__new_ai_usage_record"."cost_source" IS NOT NULL
      )),
	CONSTRAINT "ai_usage_record_image_count_check" CHECK((
        "__new_ai_usage_record"."modality" = 'image'
        AND "__new_ai_usage_record"."image_count" IS NOT NULL
        AND "__new_ai_usage_record"."image_count" >= 0
      ) OR (
        "__new_ai_usage_record"."modality" <> 'image'
        AND "__new_ai_usage_record"."image_count" IS NULL
      )),
	CONSTRAINT "ai_usage_record_nonnegative_check" CHECK(
        ("__new_ai_usage_record"."input_tokens" IS NULL OR "__new_ai_usage_record"."input_tokens" >= 0)
        AND ("__new_ai_usage_record"."output_tokens" IS NULL OR "__new_ai_usage_record"."output_tokens" >= 0)
        AND ("__new_ai_usage_record"."total_tokens" IS NULL OR "__new_ai_usage_record"."total_tokens" >= 0)
        AND ("__new_ai_usage_record"."reasoning_tokens" IS NULL OR "__new_ai_usage_record"."reasoning_tokens" >= 0)
        AND ("__new_ai_usage_record"."no_cache_tokens" IS NULL OR "__new_ai_usage_record"."no_cache_tokens" >= 0)
        AND ("__new_ai_usage_record"."cache_read_tokens" IS NULL OR "__new_ai_usage_record"."cache_read_tokens" >= 0)
        AND ("__new_ai_usage_record"."cache_write_tokens" IS NULL OR "__new_ai_usage_record"."cache_write_tokens" >= 0)
        AND ("__new_ai_usage_record"."cost" IS NULL OR "__new_ai_usage_record"."cost" >= 0)
        AND ("__new_ai_usage_record"."time_first_token_ms" IS NULL OR "__new_ai_usage_record"."time_first_token_ms" >= 0)
        AND ("__new_ai_usage_record"."time_completion_ms" IS NULL OR "__new_ai_usage_record"."time_completion_ms" >= 0)
        AND ("__new_ai_usage_record"."time_thinking_ms" IS NULL OR "__new_ai_usage_record"."time_thinking_ms" >= 0)
      ),
	CONSTRAINT "ai_usage_record_integer_check" CHECK(
        typeof("__new_ai_usage_record"."request_count") = 'integer'
        AND ("__new_ai_usage_record"."input_tokens" IS NULL OR typeof("__new_ai_usage_record"."input_tokens") = 'integer')
        AND ("__new_ai_usage_record"."output_tokens" IS NULL OR typeof("__new_ai_usage_record"."output_tokens") = 'integer')
        AND ("__new_ai_usage_record"."total_tokens" IS NULL OR typeof("__new_ai_usage_record"."total_tokens") = 'integer')
        AND ("__new_ai_usage_record"."reasoning_tokens" IS NULL OR typeof("__new_ai_usage_record"."reasoning_tokens") = 'integer')
        AND ("__new_ai_usage_record"."no_cache_tokens" IS NULL OR typeof("__new_ai_usage_record"."no_cache_tokens") = 'integer')
        AND ("__new_ai_usage_record"."cache_read_tokens" IS NULL OR typeof("__new_ai_usage_record"."cache_read_tokens") = 'integer')
        AND ("__new_ai_usage_record"."cache_write_tokens" IS NULL OR typeof("__new_ai_usage_record"."cache_write_tokens") = 'integer')
        AND ("__new_ai_usage_record"."image_count" IS NULL OR typeof("__new_ai_usage_record"."image_count") = 'integer')
        AND ("__new_ai_usage_record"."time_first_token_ms" IS NULL OR typeof("__new_ai_usage_record"."time_first_token_ms") = 'integer')
        AND ("__new_ai_usage_record"."time_completion_ms" IS NULL OR typeof("__new_ai_usage_record"."time_completion_ms") = 'integer')
        AND ("__new_ai_usage_record"."time_thinking_ms" IS NULL OR typeof("__new_ai_usage_record"."time_thinking_ms") = 'integer')
        AND typeof("__new_ai_usage_record"."created_at") = 'integer'
      ),
	CONSTRAINT "ai_usage_record_finite_cost_check" CHECK("__new_ai_usage_record"."cost" IS NULL OR "__new_ai_usage_record"."cost" <= 1.7976931348623157e308)
);
--> statement-breakpoint
INSERT INTO `__new_ai_usage_record`("id", "request_id", "record_kind", "request_count", "message_kind", "message_id", "provider_id", "provider_name", "model_id", "model_name", "source_type", "source_id", "source_name", "source_icon", "modality", "api_key_id", "api_key_label", "api_key_masked", "api_key_attribution", "auth_method", "input_tokens", "output_tokens", "total_tokens", "reasoning_tokens", "no_cache_tokens", "cache_read_tokens", "cache_write_tokens", "image_count", "cost", "cost_currency", "cost_source", "cost_breakdown", "pricing_snapshot", "time_first_token_ms", "time_completion_ms", "time_thinking_ms", "created_at") SELECT "id", "request_id", "record_kind", "request_count", "message_kind", "message_id", "provider_id", "provider_name", "model_id", "model_name", "source_type", "source_id", "source_name", "source_icon", "modality", "api_key_id", "api_key_label", "api_key_masked", "api_key_attribution", "auth_method", "input_tokens", "output_tokens", "total_tokens", "reasoning_tokens", "no_cache_tokens", "cache_read_tokens", "cache_write_tokens", "image_count", "cost", "cost_currency", "cost_source", "cost_breakdown", "pricing_snapshot", "time_first_token_ms", "time_completion_ms", "time_thinking_ms", "created_at" FROM `ai_usage_record`;--> statement-breakpoint
DROP TABLE `ai_usage_record`;--> statement-breakpoint
ALTER TABLE `__new_ai_usage_record` RENAME TO `ai_usage_record`;--> statement-breakpoint
CREATE UNIQUE INDEX `ai_usage_record_request_id_idx` ON `ai_usage_record` (`request_id`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_created_at_idx` ON `ai_usage_record` (`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_message_created_idx` ON `ai_usage_record` (`message_kind`,`message_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_provider_created_idx` ON `ai_usage_record` (`provider_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_model_created_idx` ON `ai_usage_record` (`model_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_api_key_created_idx` ON `ai_usage_record` (`api_key_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_source_created_idx` ON `ai_usage_record` (`source_type`,`source_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `__new_prompt_binding` (
	`prompt_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`order_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`prompt_id`, `target_type`, `target_id`),
	FOREIGN KEY (`prompt_id`) REFERENCES `prompt`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "prompt_binding_target_type_check" CHECK("__new_prompt_binding"."target_type" IN ('assistant'))
);
--> statement-breakpoint
INSERT INTO `__new_prompt_binding`("prompt_id", "target_type", "target_id", "order_key", "created_at", "updated_at") SELECT "prompt_id", "target_type", "target_id", "order_key", "created_at", "updated_at" FROM `prompt_binding`;--> statement-breakpoint
DROP TABLE `prompt_binding`;--> statement-breakpoint
ALTER TABLE `__new_prompt_binding` RENAME TO `prompt_binding`;--> statement-breakpoint
CREATE INDEX `prompt_binding_target_idx` ON `prompt_binding` (`target_type`,`target_id`,`prompt_id`);--> statement-breakpoint
CREATE INDEX `prompt_binding_target_order_key_idx` ON `prompt_binding` (`target_type`,`target_id`,`order_key`);--> statement-breakpoint
ALTER TABLE `api_gateway_paired_device` DROP COLUMN `agent_grant_id`;