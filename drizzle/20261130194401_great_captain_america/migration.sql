CREATE TABLE `feature_flag_user` (
	`flag_key` text NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_by_id` text,
	CONSTRAINT `feature_flag_user_pk` PRIMARY KEY(`flag_key`, `user_id`),
	CONSTRAINT `fk_feature_flag_user_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_feature_flag_user_updated_by_id_user_id_fk` FOREIGN KEY (`updated_by_id`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `feature_flag_user_user_idx` ON `feature_flag_user` (`user_id`);