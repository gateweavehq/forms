CREATE TABLE `feedback_connector` (
	`id` text PRIMARY KEY NOT NULL,
	`form_id` text NOT NULL,
	`destination` text NOT NULL,
	`audience` text NOT NULL,
	`generation` text NOT NULL,
	`measure_question_id` text NOT NULL,
	`measure_kind` text NOT NULL,
	`note_question_id` text,
	`context_json` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_connector_form_idx` ON `feedback_connector` (`form_id`);--> statement-breakpoint
CREATE TABLE `feedback_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`response_id` text NOT NULL,
	`connector_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	`sent_at` integer NOT NULL,
	`payload_json` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_outbox_response_idx` ON `feedback_outbox` (`response_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_outbox_delivery_idx` ON `feedback_outbox` (`delivery_id`);--> statement-breakpoint
CREATE TABLE `feedback_preview` (
	`id` text PRIMARY KEY NOT NULL,
	`response_id` text NOT NULL,
	`connector_id` text NOT NULL,
	`connector_version` integer NOT NULL,
	`definition_hash` text NOT NULL,
	`answer_revision` integer NOT NULL,
	`include_note` integer NOT NULL,
	`projection_json` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `feedback_preview_response_idx` ON `feedback_preview` (`response_id`);