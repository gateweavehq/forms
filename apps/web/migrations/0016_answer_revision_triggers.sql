-- Advance the revision for answer writes from either Worker version during rollout.
CREATE TRIGGER `response_answer_revision_on_insert`
	AFTER INSERT ON `answer`
BEGIN
	UPDATE `response` SET `answer_revision` = `answer_revision` + 1
		WHERE `id` = NEW.`response_id` AND `completed_at` IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `response_answer_revision_on_update`
	AFTER UPDATE ON `answer`
BEGIN
	UPDATE `response` SET `answer_revision` = `answer_revision` + 1
		WHERE `id` = NEW.`response_id` AND `completed_at` IS NULL;
END;
