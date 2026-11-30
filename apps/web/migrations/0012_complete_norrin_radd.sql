CREATE TABLE `detached_capability` (
	`form_id` text NOT NULL,
	`definition_hash` text NOT NULL,
	`generation` integer NOT NULL,
	`seal` text NOT NULL,
	PRIMARY KEY(`form_id`, `definition_hash`, `generation`)
);
