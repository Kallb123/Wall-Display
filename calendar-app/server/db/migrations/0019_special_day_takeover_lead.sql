ALTER TABLE `special_day_scenes` ADD `takeover_lead` text DEFAULT 'day' NOT NULL;--> statement-breakpoint
ALTER TABLE `special_day_scenes` ADD `takeover_lead_days` integer;--> statement-breakpoint
ALTER TABLE `special_days` ADD `takeover_lead` text;--> statement-breakpoint
ALTER TABLE `special_days` ADD `takeover_lead_days` integer;