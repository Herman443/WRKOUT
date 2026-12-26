ALTER TABLE "wrkout"."goals" ALTER COLUMN "event_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "wrkout"."plans" ALTER COLUMN "end_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "wrkout"."goals" ADD COLUMN "activity" text;