CREATE TABLE "recipe" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"name_key" text NOT NULL,
	"origin" text DEFAULT 'own' NOT NULL,
	"bank_id" text,
	"rev" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipe_origin_check" CHECK ("recipe"."origin" IN ('own', 'bank', 'claude')),
	CONSTRAINT "recipe_bank_id_check" CHECK ("recipe"."bank_id" IS NULL OR "recipe"."origin" = 'bank')
);
--> statement-breakpoint
ALTER TABLE "recipe" ADD CONSTRAINT "recipe_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recipe_household_name_key" ON "recipe" USING btree ("household_id","name_key") WHERE "recipe"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "recipe_household_bank_key" ON "recipe" USING btree ("household_id","bank_id") WHERE "recipe"."archived_at" IS NULL;