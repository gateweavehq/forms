CREATE TABLE `response_save` (
	`response_id` text NOT NULL,
	`question_id` text NOT NULL,
	`item_id` text DEFAULT '' NOT NULL,
	`save_id` text NOT NULL,
	`pending` integer NOT NULL,
	PRIMARY KEY(`response_id`, `question_id`, `item_id`, `save_id`),
	FOREIGN KEY (`response_id`) REFERENCES `response`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TRIGGER `response_save_clear_on_completion`
	AFTER UPDATE OF `completed_at` ON `response`
	WHEN NEW.`completed_at` IS NOT NULL
BEGIN
	DELETE FROM `response_save` WHERE `response_id` = NEW.`id`;
END;
--> statement-breakpoint
INSERT INTO `response_save` (`response_id`, `question_id`, `item_id`, `save_id`, `pending`)
	SELECT `answer`.`response_id`, `answer`.`question_id`, `answer`.`item_id`, `answer`.`save_id`, 0
	FROM `answer` JOIN `response` ON `response`.`id` = `answer`.`response_id`
	WHERE `answer`.`save_id` IS NOT NULL AND `response`.`completed_at` IS NULL;
