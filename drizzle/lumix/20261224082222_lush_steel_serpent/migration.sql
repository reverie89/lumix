CREATE TABLE `stream_availability` (
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`labels` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `stream_availability_pk` PRIMARY KEY(`provider`, `external_id`)
);
