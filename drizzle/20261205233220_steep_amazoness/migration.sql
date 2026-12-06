CREATE TABLE `push_token` (
	`token` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`platform` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `fk_push_token_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "push_token_platform_valid" CHECK("platform" IN ('ios', 'android'))
);
--> statement-breakpoint
CREATE INDEX `push_token_user_idx` ON `push_token` (`user_id`);