CREATE TABLE "supplement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"spec" jsonb NOT NULL,
	"name_key" text NOT NULL,
	"source" text NOT NULL,
	"stopped_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplement_id_person_id_key" UNIQUE("id","person_id"),
	CONSTRAINT "supplement_spec_check" CHECK (jsonb_typeof("supplement"."spec") = 'object'),
	CONSTRAINT "supplement_source_check" CHECK ("supplement"."source" IN ('dietitian', 'otherProfessional', 'self'))
);
--> statement-breakpoint
CREATE TABLE "supplement_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"supplement_id" uuid NOT NULL,
	"taken_on" date NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplement_log_supplement_day_key" UNIQUE("supplement_id","taken_on"),
	CONSTRAINT "supplement_log_status_check" CHECK ("supplement_log"."status" IN ('taken', 'skipped')),
	CONSTRAINT "supplement_log_source_check" CHECK ("supplement_log"."source" IN ('app', 'claude'))
);
--> statement-breakpoint
ALTER TABLE "supplement" ADD CONSTRAINT "supplement_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplement_log" ADD CONSTRAINT "supplement_log_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplement_log" ADD CONSTRAINT "supplement_log_supplement_person_fkey" FOREIGN KEY ("supplement_id","person_id") REFERENCES "public"."supplement"("id","person_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplement_person_active_name_key" ON "supplement" USING btree ("person_id","name_key") WHERE "supplement"."stopped_on" IS NULL;