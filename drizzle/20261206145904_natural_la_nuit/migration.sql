CREATE TABLE `content_approval` (
	`content_item_id` text PRIMARY KEY,
	`organization_id` text NOT NULL,
	`status` text NOT NULL,
	`reviewer_id` text,
	`requested_by_id` text,
	`requested_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`decided_by_id` text,
	`decided_at` integer,
	CONSTRAINT `fk_content_approval_content_item_id_content_item_id_fk` FOREIGN KEY (`content_item_id`) REFERENCES `content_item`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_content_approval_organization_id_organization_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_content_approval_reviewer_id_user_id_fk` FOREIGN KEY (`reviewer_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_content_approval_requested_by_id_user_id_fk` FOREIGN KEY (`requested_by_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_content_approval_decided_by_id_user_id_fk` FOREIGN KEY (`decided_by_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT "content_approval_status_valid" CHECK("status" IN ('pending', 'approved', 'changes_requested'))
);
--> statement-breakpoint
CREATE TABLE `content_comment` (
	`id` text PRIMARY KEY,
	`organization_id` text NOT NULL,
	`content_item_id` text NOT NULL,
	`author_id` text,
	`kind` text DEFAULT 'comment' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `fk_content_comment_organization_id_organization_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_content_comment_content_item_id_content_item_id_fk` FOREIGN KEY (`content_item_id`) REFERENCES `content_item`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_content_comment_author_id_user_id_fk` FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT "content_comment_kind_valid" CHECK("kind" IN ('comment', 'approval_requested', 'approved', 'changes_requested', 'approval_canceled'))
);
--> statement-breakpoint
CREATE TABLE `publish_notice` (
	`content_item_id` text NOT NULL,
	`scheduled_at` integer NOT NULL,
	`kind` text NOT NULL,
	`sent_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `publish_notice_pk` PRIMARY KEY(`content_item_id`, `scheduled_at`, `kind`),
	CONSTRAINT `fk_publish_notice_content_item_id_content_item_id_fk` FOREIGN KEY (`content_item_id`) REFERENCES `content_item`(`id`) ON DELETE CASCADE,
	CONSTRAINT "publish_notice_kind_valid" CHECK("kind" IN ('manual_reminder', 'awaiting_approval'))
);
--> statement-breakpoint
CREATE INDEX `content_approval_organization_idx` ON `content_approval` (`organization_id`);--> statement-breakpoint
CREATE INDEX `content_approval_reviewer_idx` ON `content_approval` (`reviewer_id`);--> statement-breakpoint
CREATE INDEX `content_comment_item_idx` ON `content_comment` (`content_item_id`,`created_at`);