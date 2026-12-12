CREATE TABLE "body_measurement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"measured_on" date NOT NULL,
	"weight_g" integer,
	"body_fat_permille" smallint,
	"waist_mm" smallint,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "body_measurement_person_day_key" UNIQUE("person_id","measured_on"),
	CONSTRAINT "body_measurement_weight_check" CHECK ("body_measurement"."weight_g" BETWEEN 30000 AND 250000 AND "body_measurement"."weight_g" % 100 = 0),
	CONSTRAINT "body_measurement_body_fat_check" CHECK ("body_measurement"."body_fat_permille" BETWEEN 30 AND 600),
	CONSTRAINT "body_measurement_waist_check" CHECK ("body_measurement"."waist_mm" BETWEEN 400 AND 2000 AND "body_measurement"."waist_mm" % 5 = 0),
	CONSTRAINT "body_measurement_source_check" CHECK ("body_measurement"."source" IN ('app', 'claude')),
	CONSTRAINT "body_measurement_value_check" CHECK (num_nonnulls("body_measurement"."weight_g", "body_measurement"."body_fat_permille", "body_measurement"."waist_mm") >= 1)
);
--> statement-breakpoint
CREATE TABLE "estimate_profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"sex" text NOT NULL,
	"birth_year" smallint NOT NULL,
	"height_mm" smallint NOT NULL,
	"daily_activity" text NOT NULL,
	"training_days_per_week" smallint NOT NULL,
	"training_day" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review" jsonb,
	"goal" text,
	"sport_context" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimate_profile_person_id_key" UNIQUE("person_id"),
	CONSTRAINT "estimate_profile_sex_check" CHECK ("estimate_profile"."sex" IN ('female', 'male')),
	CONSTRAINT "estimate_profile_birth_year_check" CHECK ("estimate_profile"."birth_year" BETWEEN 1900 AND 2100),
	CONSTRAINT "estimate_profile_height_check" CHECK ("estimate_profile"."height_mm" BETWEEN 1200 AND 2300 AND "estimate_profile"."height_mm" % 5 = 0),
	CONSTRAINT "estimate_profile_daily_activity_check" CHECK ("estimate_profile"."daily_activity" IN ('seated', 'mixed', 'onFeet')),
	CONSTRAINT "estimate_profile_training_days_check" CHECK ("estimate_profile"."training_days_per_week" BETWEEN 0 AND 7),
	CONSTRAINT "estimate_profile_training_day_check" CHECK (CASE WHEN jsonb_typeof("estimate_profile"."training_day") = 'array' THEN jsonb_array_length("estimate_profile"."training_day") <= 3 AND ("estimate_profile"."training_days_per_week" = 0) = (jsonb_array_length("estimate_profile"."training_day") = 0) ELSE false END),
	CONSTRAINT "estimate_profile_review_check" CHECK (jsonb_typeof("estimate_profile"."review") = 'object'),
	CONSTRAINT "estimate_profile_goal_check" CHECK ("estimate_profile"."goal" IN ('muscleGain', 'recomposition', 'performance', 'maintenance')),
	CONSTRAINT "estimate_profile_sport_context_check" CHECK (char_length("estimate_profile"."sport_context") BETWEEN 1 AND 60)
);
--> statement-breakpoint
ALTER TABLE "body_measurement" ADD CONSTRAINT "body_measurement_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_profile" ADD CONSTRAINT "estimate_profile_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;