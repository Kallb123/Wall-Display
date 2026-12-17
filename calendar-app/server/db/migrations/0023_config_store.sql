CREATE TABLE `config_copy` (
	`id` integer PRIMARY KEY NOT NULL,
	`source_file` text NOT NULL,
	`base_dir` text NOT NULL,
	`section_hashes` text NOT NULL,
	`secrets_hash` text,
	`copied_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "config_copy_one_row" CHECK("config_copy"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `config_secrets` (
	`name` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `config_sections` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
