CREATE TABLE `social_oauth_token` (
	`connection_id` text PRIMARY KEY,
	`access_token_encrypted` text NOT NULL,
	`expires_at` integer,
	`scopes` text DEFAULT '[]' NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `fk_social_oauth_token_connection_id_social_connection_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `social_connection`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_social_connection` (
	`id` text PRIMARY KEY,
	`organization_id` text NOT NULL,
	`channel` text NOT NULL,
	`provider` text DEFAULT 'treg' NOT NULL,
	`external_secret_id` integer,
	`external_tool_name` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`pending_state` text,
	`account_id` text,
	`account_name` text,
	`account_meta` text DEFAULT '{}' NOT NULL,
	`connected_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `fk_social_connection_organization_id_organization_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `fk_social_connection_connected_by_id_user_id_fk` FOREIGN KEY (`connected_by_id`) REFERENCES `user`(`id`) ON DELETE RESTRICT,
	CONSTRAINT "social_connection_channel_valid" CHECK("channel" IN ('instagram', 'tiktok', 'youtube', 'linkedin', 'x')),
	CONSTRAINT "social_connection_provider_valid" CHECK("provider" IN ('treg', 'native')),
	CONSTRAINT "social_connection_status_valid" CHECK("status" IN ('pending', 'needs_resource', 'connected', 'error'))
);
--> statement-breakpoint
INSERT INTO `__new_social_connection`(`id`, `organization_id`, `channel`, `provider`, `external_secret_id`, `external_tool_name`, `status`, `pending_state`, `account_id`, `account_name`, `account_meta`, `connected_by_id`, `created_at`, `updated_at`) SELECT `id`, `organization_id`, `channel`, `provider`, `external_secret_id`, `external_tool_name`, `status`, `pending_state`, `account_id`, `account_name`, `account_meta`, `connected_by_id`, `created_at`, `updated_at` FROM `social_connection`;--> statement-breakpoint
DROP TABLE `social_connection`;--> statement-breakpoint
ALTER TABLE `__new_social_connection` RENAME TO `social_connection`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `social_connection_org_channel_idx` ON `social_connection` (`organization_id`,`channel`);--> statement-breakpoint
CREATE INDEX `social_connection_status_idx` ON `social_connection` (`status`);