ALTER TABLE `form` ADD `entry_mode` text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE `form` ADD `entry_seal` text;--> statement-breakpoint
ALTER TABLE `form` ADD `entry_generation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `form` ADD `entry_expires_at` integer;