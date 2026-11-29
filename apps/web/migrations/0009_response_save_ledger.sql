CREATE TABLE `response_save` (
	`response_id` text NOT NULL,
	`question_id` text NOT NULL,
	`item_id` text DEFAULT '' NOT NULL,
	`save_id` text NOT NULL,
	`pending` integer NOT NULL,
	PRIMARY KEY(`response_id`, `question_id`, `item_id`, `save_id`),
	FOREIGN KEY (`response_id`) REFERENCES `response`(`id`) ON UPDATE no action ON DELETE cascade
);

INSERT INTO `response_save` (`response_id`, `question_id`, `item_id`, `save_id`, `pending`)
	SELECT `response_id`, `question_id`, `item_id`, `save_id`, 0 FROM `answer` WHERE `save_id` IS NOT NULL;
