ALTER TABLE `feedback_connector` ADD `grant_reference` text;--> statement-breakpoint
ALTER TABLE `feedback_connector` ADD `approved_origin` text;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `state` text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `claim_id` text;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `lease_until` integer;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `next_attempt_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `result_code` text;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `grant_reference` text;--> statement-breakpoint
ALTER TABLE `feedback_outbox` ADD `approved_origin` text;--> statement-breakpoint
ALTER TABLE `feedback_preview` ADD `connector_generation` text;--> statement-breakpoint
ALTER TABLE `feedback_preview` ADD `grant_reference` text;--> statement-breakpoint
ALTER TABLE `feedback_preview` ADD `approved_origin` text;
