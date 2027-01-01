-- A job without a row reads as late, so a new or upgraded deployment would answer 503 until its
-- first cron. Each job without one counts as run now; a row that is there stays as it is.
INSERT OR IGNORE INTO `cron_run` (`job`, `ran_at`, `ok`) VALUES
	('demo-retention', unixepoch() * 1000, 1),
	('ended-sessions', unixepoch() * 1000, 1);
