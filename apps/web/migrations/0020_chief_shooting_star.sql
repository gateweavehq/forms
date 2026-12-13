CREATE TABLE `machine_key` (
	`id` text PRIMARY KEY NOT NULL,
	`form_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`digest` text NOT NULL,
	`seal` text NOT NULL,
	`prefix` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`form_id`) REFERENCES `form`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_key_digest_idx` ON `machine_key` (`digest`);