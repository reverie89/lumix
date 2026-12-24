CREATE TABLE `stream_option` (
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	CONSTRAINT `stream_option_pk` PRIMARY KEY(`provider`, `kind`, `value`)
);
