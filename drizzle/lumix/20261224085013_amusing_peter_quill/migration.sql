CREATE TABLE `stream_availability_label` (
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`label` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `stream_availability_label_pk` PRIMARY KEY(`provider`, `external_id`, `label`)
);
--> statement-breakpoint
INSERT OR IGNORE INTO `stream_availability_label` (`provider`, `external_id`, `label`, `updated_at`)
SELECT `provider`, `external_id`, `value`, `updated_at`
FROM `stream_availability`, json_each(`stream_availability`.`labels`)
WHERE json_valid(`stream_availability`.`labels`) = 1
	AND json_type(`stream_availability`.`labels`) = 'array'
	AND `json_each`.`type` = 'text';
--> statement-breakpoint
ALTER TABLE `stream_availability` DROP COLUMN `labels`;