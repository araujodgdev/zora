CREATE TABLE `workspace_social_credential` (
	`organization_id` text NOT NULL,
	`provider` text NOT NULL,
	`api_key_encrypted` text NOT NULL,
	`key_hint` text NOT NULL,
	`updated_by_id` text,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	CONSTRAINT `workspace_social_credential_pk` PRIMARY KEY(`organization_id`, `provider`),
	CONSTRAINT `fk_workspace_social_credential_organization_id_organization_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workspace_social_credential_updated_by_id_user_id_fk` FOREIGN KEY (`updated_by_id`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
