CREATE TABLE `cron_run` (
	`job` text PRIMARY KEY NOT NULL,
	`ran_at` integer NOT NULL,
	`ok` integer NOT NULL
);
