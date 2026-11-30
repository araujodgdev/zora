CREATE TABLE `feature_flag` (
	`key` text PRIMARY KEY,
	`state` text DEFAULT 'off' NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_by_id` text,
	CONSTRAINT `fk_feature_flag_updated_by_id_user_id_fk` FOREIGN KEY (`updated_by_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT "feature_flag_state_valid" CHECK("state" IN ('off', 'admins', 'on'))
);
