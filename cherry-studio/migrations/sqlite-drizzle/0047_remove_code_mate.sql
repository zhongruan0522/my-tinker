-- Preferences of Code Mate.
DELETE FROM `preference` WHERE `scope` = 'default' AND `key` IN ('feature.code_cli.agent_order', 'feature.code_cli.configs', 'feature.code_cli.workspace', 'feature.openclaw.gateway_port', 'feature.openclaw.selected_model_id', 'agent.skills.external_export.enabled');--> statement-breakpoint
-- Sidebar shortcuts to the Code Mate app, its coding tools and its local agents.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'object' OR NOT COALESCE(((json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'app' AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.id') = 'code_tools') OR (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'shortcut' AND (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.target.locator.providerId') IN ('core.code-cli', 'core.local-agent') OR (json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.target.locator.providerId') = 'core.app' AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.target.locator.resourceId') = 'code_tools')))), 0)) WHERE `scope` = 'default' AND `key` = 'ui.sidebar_shortcut' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
-- Sidebar favorites of the Code Mate app and of OpenClaw.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'object' OR NOT COALESCE((json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.type') = 'app' AND json_extract(CASE WHEN `entry`.`type` = 'object' THEN `entry`.`value` END, '$.id') IN ('code_tools', 'openclaw')), 0)) WHERE `scope` = 'default' AND `key` = 'ui.sidebar.favorites' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
-- Launchpad order entries of the Code Mate app and of OpenClaw.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'text' OR `entry`.`value` NOT IN ('code_tools', 'openclaw')) WHERE `scope` = 'default' AND `key` = 'ui.launchpad.app_order' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
-- Default models that are models of the Claude Code provider.
UPDATE `preference` SET `value` = NULL WHERE `scope` = 'default' AND `key` IN ('chat.default_model_id', 'feature.quick_assistant.model_id', 'feature.translate.model_id') AND json_extract(`value`, '$') IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
-- Fallback models and the compression model that are models of the Claude Code provider.
UPDATE `preference` SET `value` = (SELECT json_group_array(`entry`.`value`) FROM json_each(`preference`.`value`) AS `entry` WHERE `entry`.`type` <> 'text' OR `entry`.`value` NOT IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code')) WHERE `scope` = 'default' AND `key` = 'chat.retry.fallback_model_ids' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
UPDATE `preference` SET `value` = NULL WHERE `scope` = 'default' AND `key` = 'chat.context_settings.compress.model_id' AND json_extract(`value`, '$') IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
-- Pins of the models of the Claude Code provider.
DELETE FROM `pin` WHERE `entity_type` = 'model' AND `entity_id` IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
-- Assistants and messages whose model is a model of the Claude Code provider.
UPDATE `assistant` SET `model_id` = NULL WHERE `model_id` IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
UPDATE `message` SET `model_id` = NULL WHERE `model_id` IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
-- Knowledge bases whose embedding model or rerank model is a model of the Claude Code provider.
UPDATE `knowledge_base` SET `embedding_model_id` = NULL, `dimensions` = NULL WHERE `embedding_model_id` IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
UPDATE `knowledge_base` SET `rerank_model_id` = NULL WHERE `rerank_model_id` IN (SELECT `id` FROM `user_model` WHERE `provider_id` = 'claude-code');--> statement-breakpoint
-- The logo reference, the models and the provider row of the Claude Code provider.
DELETE FROM `provider_logo_file_ref` WHERE `source_id` = 'claude-code';--> statement-breakpoint
DELETE FROM `user_model` WHERE `provider_id` = 'claude-code';--> statement-breakpoint
DELETE FROM `user_provider` WHERE `provider_id` = 'claude-code';--> statement-breakpoint
-- Usage records of the Claude Code provider and of external CLI sign-ins.
DELETE FROM `ai_usage_record` WHERE `auth_method` = 'external-cli' OR `provider_id` = 'claude-code';--> statement-breakpoint
-- Skills of the coding CLIs.
DELETE FROM `agent_global_skill` WHERE `namespace` LIKE 'code-cli:%';--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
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
	CONSTRAINT "ai_usage_record_source_type_check" CHECK("__new_ai_usage_record"."source_type" IN ('assistant')),
	CONSTRAINT "ai_usage_record_modality_check" CHECK("__new_ai_usage_record"."modality" IN ('language', 'embedding', 'image', 'rerank')),
	CONSTRAINT "ai_usage_record_attribution_check" CHECK("__new_ai_usage_record"."api_key_attribution" IN ('explicit', 'matched', 'auth', 'unknown')),
	CONSTRAINT "ai_usage_record_auth_method_check" CHECK("__new_ai_usage_record"."auth_method" IN ('oauth', 'iam-aws', 'api-key-aws', 'iam-gcp', 'iam-azure')),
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
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `ai_usage_record_request_id_idx` ON `ai_usage_record` (`request_id`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_created_at_idx` ON `ai_usage_record` (`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_message_created_idx` ON `ai_usage_record` (`message_kind`,`message_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_provider_created_idx` ON `ai_usage_record` (`provider_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_model_created_idx` ON `ai_usage_record` (`model_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_api_key_created_idx` ON `ai_usage_record` (`api_key_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_usage_record_source_created_idx` ON `ai_usage_record` (`source_type`,`source_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `agent_global_skill` DROP COLUMN `mirror_enabled`;